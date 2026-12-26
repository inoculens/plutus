'use strict';
// Lightning channel record: a record type of on-chain BTC accounts ("Lightning
// channel") inside the record dialog, with four actions — Open, Splice,
// Close, Routing. The panel replaces the regular fields while the type is
// selected; saving runs the bookkeeping in js/data/lightning-channels.js.
// Editing a channel's record (or a channel card's buttons) reopens this
// panel on that event. Also: the Lightning section / Channels section
// buttons and the "Add Lightning wallet" menu entry.
//
// A channel can be funded by several accounts (one physical channel, the
// sats of several Plutus accounts): the open and splice-in take funding
// lines, a close splits what came back by share, and the Routing action
// records a node's routing income or rebalancing fees split by share. The
// line editors live in js/ui/lightning-lines.js.

var lnFormAction = 'open';
// Account the panel's account pickers were last defaulted for.
var lnDefaultsFor = null;
// Edit context: { action: 'open'|'splice'|'close', channelId, spliceId? },
// { action: 'node', groupId } or null.
var lnFormEdit = null;
// The panel was filled from a stored event to add a new one (lnEditToCopy).
var lnFormIsCopy = false;
// Channel the close rows were built for.
var lnCloseRowsFor = null;

function lightningChannelEligible(acc) {
  return !!(acc && !isLightningAccount(acc) && String(acc.ticker || '').toUpperCase() === 'BTC' &&
    (!acc.kind || acc.kind === 'crypto'));
}

function lnOpt(value, text) {
  var o = document.createElement('option');
  o.value = value;
  o.textContent = text;
  return o;
}

function lnField(id, label, hint, input) {
  return '<div class="ln-field" id="' + id + '-row"><label for="' + id + '">' + label +
    (hint ? infoPill(hint, id + '-hint') : '') + '</label>' + input + '</div>';
}

function lnInput(id, ph, mode) {
  return '<input id="' + id + '" autocomplete="off" spellcheck="false"' + (mode ? ' inputmode="' + mode + '"' : '') + ' placeholder="' + ph + '">';
}

function lnDateInput(id) {
  return '<input id="' + id + '" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="DD/MM/YYYY" maxlength="10">';
}

// A field holding a line editor: label, rows, then its buttons.
function lnLinesField(id, label, hint, buttons) {
  return '<div class="ln-field ln-lines-field" id="' + id + '-row"><span class="fld-label">' + label +
    (hint ? infoPill(hint, id + '-hint') : '') + '</span><div class="ln-lines" id="' + id + '"></div>' +
    (buttons ? '<div class="ln-lines-actions">' + buttons + '</div>' : '') + '</div>';
}

function lnSplitButton(key) {
  return '<button type="button" class="quiet ln-split-btn" data-ln-split="' + key + '" aria-pressed="false">Edit split</button>';
}

function buildChannelPanel() {
  if (document.getElementById('t-channel')) return;
  var form = document.getElementById('trade-form');
  if (!form) return;
  ['t-side', 't-account-row'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.classList.add('ch-keep');
  });
  var sideLabel = form.querySelector('label[for="t-side"]');
  if (sideLabel) sideLabel.classList.add('ch-keep');
  var dock = form.querySelector('.t-dock');
  if (dock) dock.classList.add('ch-keep');
  var p = document.createElement('div');
  p.id = 't-channel';
  p.className = 'ch-keep ln-panel';
  p.hidden = true;
  p.innerHTML =
    '<div class="ln-action-toggle" role="radiogroup" aria-label="Channel event">' +
    '<button type="button" role="radio" data-ln-action="open" aria-checked="true">Open</button>' +
    '<button type="button" role="radio" data-ln-action="splice" aria-checked="false">Splice</button>' +
    '<button type="button" role="radio" data-ln-action="close" aria-checked="false">Close</button>' +
    '<button type="button" role="radio" data-ln-action="node" aria-checked="false">Routing</button></div>' +
    '<p class="fld-hint ln-intro" id="ln-intro"></p>' +
    // Splice / close: which channel.
    lnField('ln-channel', 'Channel', 'The channel this event belongs to — open channels this account owns a share of.', '<select id="ln-channel"></select>') +
    // Open
    '<div data-ln-for="open">' +
    lnField('ln-funder', 'Who funded it', 'Me: sats leave on-chain accounts. Peer / LSP: they opened it to you (inbound liquidity) — nothing leaves on-chain. Both: a dual-funded channel.',
      '<select id="ln-funder"><option value="self">Me</option><option value="peer">Peer / LSP</option><option value="dual">Both (dual-funded)</option></select>') +
    lnField('ln-total', 'Channel amount (sats)', 'What went into the channel from your side, copied from the funding transaction. The accounts below fill themselves: the account you are on first, as much as it holds, then the next ones. Leave it empty to type each account’s part yourself.', lnInput('ln-total', 'e.g. 1000000', 'numeric')) +
    lnField('ln-chainfee', 'On-chain fee (sats)', 'The miner fee of the funding transaction (enter it on one channel of a batch open).', lnInput('ln-chainfee', 'e.g. 1500', 'numeric')) +
    lnField('ln-lnfee', 'Fees taken in Lightning (sats, optional)', 'Liquidity / LSP fees or amounts the channel held back, paid from the Lightning balance. Millisats allowed.', lnInput('ln-lnfee', 'e.g. 2500.5', 'decimal')) +
    lnField('ln-fee-mode', 'Fees paid by', 'Who pays the on-chain fee (and, for an open, the fees taken in Lightning). By default the account you are recording from pays all of it.', '<select id="ln-fee-mode"><option value="first">The account you are on</option><option value="share">Each account, by its part</option><option value="manual">Typed per account</option></select>') +
    lnLinesField('ln-lines', 'Funded from', 'Each Plutus account that put sats in, and how many. One physical channel can hold the sats of several accounts: each account’s part lands in its own Lightning wallet and only that account can spend it. Change any amount: the lines after it take the rest.',
      '<button type="button" class="ghost" id="ln-add-line">+ Add funding account</button>') +
    lnField('ln-wallet', 'Into Lightning wallet', 'The wallet the peer’s channel opens into.', '<select id="ln-wallet"></select>') +
    lnField('ln-wallet-name', 'New wallet name', '', lnInput('ln-wallet-name', 'e.g. Lightning, Phoenix, my node')) +
    lnField('ln-peeramt', 'Peer’s contribution (sats)', 'What the peer put in — information only, it is not yours.', lnInput('ln-peeramt', 'e.g. 2000000', 'decimal')) +
    lnField('ln-peer', 'Peer / LSP (optional)', '', lnInput('ln-peer', 'e.g. ACINQ, a node alias or pubkey')) +
    lnField('ln-node', 'Your node (optional)', 'A name for the node this channel runs on. Routing income is shared over the channels of one node.', lnInput('ln-node', 'e.g. Home node') + '<datalist id="ln-node-list"></datalist>') +
    '</div>' +
    // Splice
    '<div data-ln-for="splice">' +
    lnField('ln-dir', 'Direction', 'Splice in adds on-chain sats to the channel; splice out takes sats out without closing it.',
      '<select id="ln-dir"><option value="in">Splice in (add sats)</option><option value="out">Splice out (take sats out)</option></select>') +
    lnField('ln-sp-total', 'Amount added (sats)', 'What went into the channel, copied from the splice transaction. The accounts below fill themselves, the account you are on first. Leave it empty to type each part yourself.', lnInput('ln-sp-total', 'e.g. 500000', 'numeric')) +
    lnField('ln-sp-fee', 'On-chain fee (sats)', '', lnInput('ln-sp-fee', 'e.g. 700', 'numeric')) +
    lnField('ln-sp-fee-mode', 'Fees paid by', 'Who pays the on-chain fee (and, for an open, the fees taken in Lightning). By default the account you are recording from pays all of it.', '<select id="ln-sp-fee-mode"><option value="first">The account you are on</option><option value="share">Each account, by its part</option><option value="manual">Typed per account</option></select>') +
    lnLinesField('ln-sp-lines', 'Added from', 'Each account that added sats; its part lands in its own Lightning wallet.',
      '<button type="button" class="ghost" id="ln-sp-add-line">+ Add funding account</button>') +
    lnLinesField('ln-sp-out', 'Taken out of', 'Each wallet owning a share that the sats left, and where they went.',
      '<button type="button" class="ghost" id="ln-sp-add-out">+ Add wallet</button>') +
    lnField('ln-sp-payee', 'Paid to (optional)', '', lnInput('ln-sp-payee', 'e.g. an exchange, a person')) +
    '</div>' +
    // Close
    '<div data-ln-for="close">' +
    lnField('ln-cl-kind', 'How it closed', 'Force-closed funds stay time-locked for a while before you can spend them.',
      '<select id="ln-cl-kind"><option value="coop">Cooperative</option><option value="force">Force close</option></select>') +
    lnField('ln-cl-by', 'Closed by', '', '<select id="ln-cl-by"><option value="self">Me</option><option value="peer">The peer</option></select>') +
    lnField('ln-cl-avail', 'Funds available on', 'When the time lock ends (DD/MM/YYYY). Until then they show as pending.', lnDateInput('ln-cl-avail')) +
    lnField('ln-cl-leaves', 'Leaves Lightning (sats)', 'The channel’s balance on your side when it closed. Millisats allowed. Prefilled when this is the only open channel of the wallets that own it.', lnInput('ln-cl-leaves', 'e.g. 1398465.433', 'decimal')) +
    lnField('ln-cl-dest', 'Arrives in', '', '<select id="ln-cl-dest"></select>') +
    lnField('ln-cl-arrives', 'Arrives on-chain (sats)', 'What reached the on-chain address — whole sats. 0 when nothing came back.', lnInput('ln-cl-arrives', 'e.g. 1397800', 'numeric')) +
    lnField('ln-cl-cost', 'Close cost (sats)', 'Leaves Lightning − arrives on-chain: the closing fee, the trimmed millisats, anchors and anything in flight.', '<input id="ln-cl-cost" readonly tabindex="-1">') +
    lnLinesField('ln-cl-lines', 'Split by account', 'The channel holds the shares of several accounts: what each one’s wallet sent out, what came back to it and where. Split by share unless you edit it.', lnSplitButton('close')) +
    '</div>' +
    // Routing (node income / rebalancing fees)
    '<div data-ln-for="node">' +
    lnField('ln-nd-kind', 'What', 'Routing income: fees your node earned forwarding other people’s payments. Rebalancing fee: what moving liquidity between your channels cost.',
      '<select id="ln-nd-kind"><option value="routing">Routing income</option><option value="rebalance">Rebalancing fee</option></select>') +
    lnField('ln-nd-node', 'Node', 'Shared by the wallets owning a share of this node’s open channels on the date.', '<select id="ln-nd-node"></select>') +
    '<div class="ln-field ln-period" id="ln-nd-period-row"><span class="fld-label">Period (optional)</span><div class="ln-period-inputs">' +
    lnDateInput('ln-nd-from') + '<span aria-hidden="true">–</span>' + lnDateInput('ln-nd-to') + '</div></div>' +
    lnField('ln-nd-total', 'Total (sats)', 'Millisats allowed.', lnInput('ln-nd-total', 'e.g. 1234', 'decimal')) +
    lnLinesField('ln-nd-lines', 'Split by account', 'Each wallet’s share, by its part of the node on the date unless you edit it.', lnSplitButton('node')) +
    '</div>' +
    // Ids (open / splice: funding; close: closing tx)
    '<div data-ln-ids="1">' +
    lnField('ln-txid', 'Funding transaction id', 'With the output index it identifies the channel, so it is recognized when it closes. Required for an open unless you enter the channel id.', lnInput('ln-txid', '64 hex characters')) +
    lnField('ln-vout', 'Output index (optional)', 'Needed when one transaction opened several channels.', lnInput('ln-vout', 'e.g. 0', 'numeric')) +
    lnField('ln-scid', 'Channel id (optional)', 'The short channel id, block x transaction x output. It exists once the funding confirms — you can add it later.', lnInput('ln-scid', 'e.g. 834567x1234x1')) +
    '</div>' +
    lnField('ln-cl-txid', 'Closing transaction id (optional)', '', lnInput('ln-cl-txid', '64 hex characters')) +
    lnField('ln-date', 'Date', 'Format DD/MM/YYYY.', lnDateInput('ln-date')) +
    lnField('ln-note', 'Note (optional)', '', '<textarea id="ln-note" rows="2" autocomplete="off"></textarea>') +
    '<p class="ln-preview" id="ln-preview" role="status"></p>' +
    '<div class="ln-edit-actions" id="ln-edit-actions" hidden><button type="button" class="quiet danger" id="ln-delete-event">Delete this event</button></div>';
  if (dock) form.insertBefore(p, dock); else form.appendChild(p);
  var nodeIn = document.getElementById('ln-node');
  if (nodeIn) nodeIn.setAttribute('list', 'ln-node-list');
  ['ln-date', 'ln-cl-avail', 'ln-nd-from', 'ln-nd-to'].forEach(function (id) { var el = document.getElementById(id); if (el && typeof wireDateInput === 'function') wireDateInput(el); });
  Array.prototype.forEach.call(p.querySelectorAll('.ln-action-toggle button'), function (b) {
    b.addEventListener('click', function () {
      if (b.disabled) return;
      lnFormAction = b.getAttribute('data-ln-action');
      syncChannelPanel(true);
    });
  });
  ['ln-fee-mode', 'ln-sp-fee-mode'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('change', lnLinesChanged);
  });
  ['ln-funder', 'ln-wallet', 'ln-dir', 'ln-channel', 'ln-cl-kind', 'ln-nd-node', 'ln-nd-kind'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('change', function () { syncChannelPanel(id === 'ln-channel' || id === 'ln-dir' || id === 'ln-nd-node'); });
  });
  ['ln-date'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) { el.addEventListener('change', lnLinesChanged); el.addEventListener('input', lnLinesChanged); }
  });
  ['ln-total', 'ln-sp-total', 'ln-chainfee', 'ln-sp-fee', 'ln-cl-leaves', 'ln-cl-arrives', 'ln-lnfee', 'ln-peeramt', 'ln-nd-total'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('input', lnLinesChanged);
  });
  var addLine = document.getElementById('ln-add-line');
  if (addLine) addLine.addEventListener('click', function () {
    lnAddFundingRow('ln-lines', { accountId: lnNextAccount('ln-lines') }, { channelId: lnFormEdit ? lnFormEdit.channelId : null });
    lnLinesChanged();
  });
  var addSp = document.getElementById('ln-sp-add-line');
  if (addSp) addSp.addEventListener('click', function () {
    lnAddFundingRow('ln-sp-lines', { accountId: lnNextAccount('ln-sp-lines') }, { noLnFee: true, channelId: lnVal('ln-channel') });
    lnLinesChanged();
  });
  var addOut = document.getElementById('ln-sp-add-out');
  if (addOut) addOut.addEventListener('click', function () {
    var owners = lnChannelOwners(peekState(), lnVal('ln-channel'));
    var used = dict();
    lnRows('ln-sp-out').forEach(function (r) { used[lnRowVal(r, 'ln-line-wallet')] = true; });
    var next = owners.filter(function (id) { return !used[id]; })[0] || owners[0];
    var w = accountById(peekState(), next);
    lnAddOutRow('ln-sp-out', { walletId: next, accountId: w && w.lightning ? w.lightning.parentId : '' }, owners);
    lnLinesChanged();
  });
  Array.prototype.forEach.call(p.querySelectorAll('[data-ln-split]'), function (b) {
    b.addEventListener('click', function () {
      var k = b.getAttribute('data-ln-split');
      lnSplitManual[k] = !lnSplitManual[k];
      lnLinesChanged();
    });
  });
  var del = document.getElementById('ln-delete-event');
  if (del) del.addEventListener('click', lnDeleteEditedEvent);
}

function lnVal(id) { return String(uiVal(id, '') || '').trim(); }
function lnShow(id, on) { var el = document.getElementById(id); if (el) el.hidden = !on; }

// The account the record is made on (an on-chain account).
function lnFormAccount(st) {
  return accountById(st || peekState(), uiVal('t-account', ''));
}

// Channels the form account owns a share of (open ones; plus the edited
// one): [{ wallet (host), channel }].
function lnFormChannels(st, acc, includeId) {
  var out = [];
  if (!acc) return out;
  var seen = dict();
  lightningWalletsOf(st, acc.id).forEach(function (w) {
    lightningWalletChannels(st, w).forEach(function (e) {
      if (seen[e.channel.id]) return;
      if (!e.channel.close || e.channel.id === includeId) { seen[e.channel.id] = true; out.push({ wallet: e.host, channel: e.channel }); }
    });
  });
  return out;
}

function lnChannelOwners(st, channelId) {
  var found = channelId ? lightningFindChannel(st, channelId) : null;
  return found ? lightningChannelWalletIds(st, found.wallet.id, channelId) : [];
}

function lnOnchainAccounts(st) {
  return (st.accounts || []).filter(lightningChannelEligible);
}

function lnFillSelect(id, items, keep) {
  var el = document.getElementById(id);
  if (!el) return;
  var cur = keep ? el.value : '';
  el.innerHTML = '';
  items.forEach(function (it) { el.appendChild(lnOpt(it[0], it[1])); });
  if (cur && items.some(function (it) { return it[0] === cur; })) el.value = cur;
}

function lnNodeLabel(n) {
  return n === '' ? 'Channels without a node name' : n;
}

// Show the panel's fields for the current action / funder and refresh its
// pick lists. `prefill` refills the close amounts from the chosen channel.
function syncChannelPanel(prefill) {
  var panel = document.getElementById('t-channel');
  if (!panel || panel.hidden) return;
  var st = peekState();
  var acc = lnFormAccount(st);
  var editing = !!lnFormEdit;
  Array.prototype.forEach.call(panel.querySelectorAll('.ln-action-toggle button'), function (b) {
    var a = b.getAttribute('data-ln-action');
    b.setAttribute('aria-checked', a === lnFormAction ? 'true' : 'false');
    b.disabled = editing && a !== lnFormAction;
  });
  panel.setAttribute('data-action', lnFormAction);
  Array.prototype.forEach.call(panel.querySelectorAll('[data-ln-for]'), function (el) {
    el.hidden = el.getAttribute('data-ln-for') !== lnFormAction;
  });
  var onchain = lnOnchainAccounts(st).map(function (a) { return [a.id, a.name]; });
  var isOpen = lnFormAction === 'open';
  var isSplice = lnFormAction === 'splice';
  var isClose = lnFormAction === 'close';
  var isNode = lnFormAction === 'node';
  // Channel pick list (splice / close).
  var chs = lnFormChannels(st, acc, lnFormEdit ? lnFormEdit.channelId : null);
  lnShow('ln-channel-row', isSplice || isClose);
  // A duplicated event never falls onto another channel by default: when its
  // own channel is closed, the owner picks one.
  var pickFirst = lnFormIsCopy ? [['', chs.length ? 'Pick a channel' : 'No open channel']] : [];
  lnFillSelect('ln-channel', pickFirst.concat(chs.map(function (e) {
    return [e.channel.id, lnChannelTitle(e.channel) + ' · ' + e.wallet.name];
  })), true);
  var cs = document.getElementById('ln-channel');
  if (cs) {
    if (lnFormEdit && (isSplice || isClose)) { cs.value = lnFormEdit.channelId; cs.disabled = true; } else cs.disabled = false;
  }
  // The account pickers start on the record's own account (and follow it
  // when the account changes); an edit keeps what it loaded.
  var fresh = acc && !editing && lnDefaultsFor !== acc.id;
  if (fresh) {
    lnDefaultsFor = acc.id;
    lnSplitManual = { close: false, node: false };
    uiSetVal('ln-fee-mode', 'first');
    uiSetVal('ln-sp-fee-mode', 'first');
    ['ln-lines', 'ln-sp-lines', 'ln-sp-out', 'ln-cl-lines', 'ln-nd-lines'].forEach(function (id) { var c = document.getElementById(id); if (c) c.innerHTML = ''; });
    lnCloseRowsFor = null;
    uiSetVal('ln-cl-dest', acc.id);
    var last = lnLastNode(st);
    if (last && !lnVal('ln-node')) uiSetVal('ln-node', last);
  }
  // Open
  var funder = uiVal('ln-funder', 'self');
  var self = funder !== 'peer';
  if (isOpen && self && acc && !lnRows('ln-lines').length) lnAddFundingRow('ln-lines', { accountId: acc.id }, { channelId: null });
  lnShow('ln-lines-row', isOpen && self);
  lnShow('ln-total-row', isOpen && self);
  ['ln-fee-mode', 'ln-sp-fee-mode'].forEach(function (id) {
    var sel = document.getElementById(id);
    if (sel && sel.options[0] && acc) sel.options[0].textContent = acc.name + ' (the account you are on)';
  });
  var wallets = acc ? lightningWalletsOf(st, acc.id).filter(function (w) { return lightningWalletStatus(w) !== 'archived' && !w.lightning.custodial; }) : [];
  lnFillSelect('ln-wallet', wallets.map(function (w) { return [w.id, w.name]; }).concat([['__new', '+ New Lightning wallet']]), true);
  var wSel = document.getElementById('ln-wallet');
  if (wSel) wSel.disabled = !!(lnFormEdit && isOpen);
  lnShow('ln-wallet-row', isOpen && !self);
  lnShow('ln-wallet-name-row', isOpen && !self && uiVal('ln-wallet', '__new') === '__new' && !editing);
  lnShow('ln-chainfee-row', isOpen && self);
  lnShow('ln-peeramt-row', isOpen && funder !== 'self');
  var dl = document.getElementById('ln-node-list');
  if (dl) {
    dl.innerHTML = '';
    lightningNodes(st).filter(function (n) { return n; }).forEach(function (n) { dl.appendChild(lnOpt(n, n)); });
  }
  // Splice
  var dir = uiVal('ln-dir', 'in');
  var chId = lnVal('ln-channel');
  var owners = lnChannelOwners(st, chId);
  if (isSplice && prefill && !editing) {
    ['ln-sp-lines', 'ln-sp-out'].forEach(function (id) { var c = document.getElementById(id); if (c) c.innerHTML = ''; });
  }
  if (isSplice && dir === 'in' && acc && !lnRows('ln-sp-lines').length) {
    lnAddFundingRow('ln-sp-lines', { accountId: acc.id }, { noLnFee: true, channelId: chId });
  }
  if (isSplice && dir === 'out' && owners.length && !lnRows('ln-sp-out').length) {
    var mine = owners.filter(function (id) { var w = accountById(st, id); return w && acc && w.lightning.parentId === acc.id; })[0] || owners[0];
    var mw = accountById(st, mine);
    lnAddOutRow('ln-sp-out', { walletId: mine, accountId: mw && mw.lightning ? mw.lightning.parentId : '' }, owners);
  }
  lnShow('ln-sp-lines-row', isSplice && dir === 'in');
  lnShow('ln-sp-total-row', isSplice && dir === 'in');
  lnShow('ln-sp-out-row', isSplice && dir === 'out');
  var outside = lnRows('ln-sp-out').some(function (r) { return lnRowVal(r, 'ln-line-dest') === ''; });
  lnShow('ln-sp-payee-row', isSplice && dir === 'out' && outside);
  // Close
  lnFillSelect('ln-cl-dest', onchain, true);
  var shared = owners.length > 1;
  lnShow('ln-cl-dest-row', isClose && !shared);
  lnShow('ln-cl-lines-row', isClose && shared);
  lnShow('ln-cl-cost-row', isClose);
  if (isClose && shared && lnCloseRowsFor !== chId) {
    lnBuildCloseRows('ln-cl-lines', st, chId, null);
    lnCloseRowsFor = chId;
  }
  lnShow('ln-cl-avail-row', isClose && uiVal('ln-cl-kind', 'coop') === 'force');
  if (prefill && isClose && !lnFormEdit) lnPrefillClose(st);
  // Routing
  if (isNode) {
    var nodes = lightningNodes(st);
    var curNode = uiVal('ln-nd-node', '');
    if (lnFormEdit && lnFormEdit.node !== undefined && nodes.indexOf(lnFormEdit.node) === -1) nodes.push(lnFormEdit.node);
    lnFillSelect('ln-nd-node', nodes.map(function (n) { return [n === '' ? '__none' : n, lnNodeLabel(n)]; }), true);
    if (!curNode && lnFormEdit && lnFormEdit.node !== undefined) uiSetVal('ln-nd-node', lnFormEdit.node === '' ? '__none' : lnFormEdit.node);
    lnSyncNodeRows(st, prefill);
  }
  // Ids
  var ids = panel.querySelector('[data-ln-ids]');
  if (ids) ids.hidden = isClose || isNode;
  lnShow('ln-cl-txid-row', isClose);
  var txLabel = document.querySelector('label[for="ln-txid"]');
  if (txLabel && txLabel.firstChild) txLabel.firstChild.nodeValue = isSplice ? 'Splice transaction id (optional)' : 'Funding transaction id';
  var intro = document.getElementById('ln-intro');
  if (intro) {
    intro.textContent = isOpen
      ? 'Opening a channel moves sats from on-chain into Lightning. Several accounts can fund one channel: each part lands in that account’s own Lightning wallet.'
      : isSplice ? 'Resize an open channel without closing it.'
        : isClose ? 'The sats come back on-chain; whatever did not come back is the close cost.'
          : 'Routing income and rebalancing fees of a node, shared by the accounts owning its channels.';
  }
  var sub = document.getElementById('t-submit');
  if (sub && !tradeSubmitBusy) sub.textContent = editing ? 'Save changes' : (isOpen ? 'Open channel' : isSplice ? 'Save splice' : isClose ? 'Close channel' : 'Save');
  lnShow('ln-edit-actions', editing);
  lnLinesChanged();
}

// The node name of the most recently opened channel ('' when none).
function lnLastNode(st) {
  var best = null;
  lightningAllChannels(st).forEach(function (e) {
    if (lightningNodeOf(e.channel) && (!best || e.channel.openedAt >= best.openedAt)) best = e.channel;
  });
  return best ? lightningNodeOf(best) : '';
}

function lnSelectedNode() {
  var v = uiVal('ln-nd-node', '');
  return v === '__none' ? '' : v;
}

// Node rows: the wallets owning the node's channels open on the date (plus
// the wallets of the entry being edited).
function lnSyncNodeRows(st, rebuild) {
  var date = lnParseDate('ln-date');
  var day = date && date !== 'bad' ? date : todayStr();
  var ids = lightningNodeWalletIds(st, lnSelectedNode(), day);
  if (lnFormEdit && lnFormEdit.action === 'node') {
    lightningNodeGroupRecords(st.trades, lnFormEdit.groupId).forEach(function (t) { if (ids.indexOf(t.accountId) === -1) ids.push(t.accountId); });
  }
  var have = lnRows('ln-nd-lines').map(function (r) { return r.getAttribute('data-wallet'); });
  if (rebuild || have.join() !== ids.join()) lnBuildNodeRows('ln-nd-lines', st, ids, null);
  var empty = !ids.length;
  var c = document.getElementById('ln-nd-lines');
  if (c && empty) c.innerHTML = '<p class="fld-hint">No channel of this node was open on that date.</p>';
}

// Close defaults: when every wallet owning the channel has it as its only
// open channel, all their balances leave.
function lnPrefillClose(st) {
  var id = lnVal('ln-channel');
  var found = id ? lightningFindChannel(st, id) : null;
  if (!found) return;
  var owners = lightningChannelWalletIds(st, found.wallet.id, id);
  var total = 0n;
  var only = owners.every(function (wid) {
    var w = accountById(st, wid);
    var open = lightningWalletChannels(st, w).filter(function (e) { return !e.channel.close; });
    if (open.length !== 1) return false;
    var bal = lightningBalanceAt(st.trades, wid, null);
    if (bal > 0n) total += bal;
    return true;
  });
  uiSetVal('ln-cl-leaves', only ? btcToSatsText(exactNumOrStr(total, LIGHTNING_DECIMALS)) : '');
}

// The last automatic fill of funding lines: { total, sum, missing } (msat)
// or null when no amount was typed.
var lnFillCheck = null;

// Any typed value changed: refresh the computed splits, then the preview.
function lnLinesChanged() {
  var st = peekState();
  var date = lnParseDate('ln-date');
  var day = date && date !== 'bad' ? date : todayStr();
  try {
    lnFillCheck = null;
    var edit = lnFormEdit;
    if (lnFormAction === 'open') {
      lnFillCheck = lnAutoFill('ln-lines', { totalId: 'ln-total', feeId: 'ln-chainfee', modeId: 'ln-fee-mode', date: day, channelId: edit ? edit.channelId : null,
        skip: edit ? function (t) { return t.channel && t.channel.channelId === edit.channelId && (t.channel.action === 'open' || t.channel.action === 'fee'); } : null });
      lnSyncFeeSplit(lnFeeMode('ln-fee-mode'), 'ln-lines', [{ id: 'ln-chainfee', cls: 'ln-line-fee', unit: 1000n }, { id: 'ln-lnfee', cls: 'ln-line-lnfee' }]);
      lnShow('ln-fee-mode-row', uiVal('ln-funder', 'self') !== 'peer' && lnRows('ln-lines').length > 1);
    } else if (lnFormAction === 'splice') {
      var spIn = uiVal('ln-dir', 'in') === 'in';
      if (spIn) {
        lnFillCheck = lnAutoFill('ln-sp-lines', { totalId: 'ln-sp-total', feeId: 'ln-sp-fee', modeId: 'ln-sp-fee-mode', date: day, noLnFee: true, channelId: lnVal('ln-channel'),
          skip: edit && edit.spliceId ? function (t) { return t.channel && t.channel.spliceId === edit.spliceId; } : null });
      }
      lnSyncFeeSplit(lnFeeMode('ln-sp-fee-mode'), spIn ? 'ln-sp-lines' : 'ln-sp-out', [{ id: 'ln-sp-fee', cls: 'ln-line-fee', unit: 1000n }]);
      lnShow('ln-sp-fee-mode-row', lnRows(spIn ? 'ln-sp-lines' : 'ln-sp-out').length > 1);
      var outside = lnRows('ln-sp-out').some(function (r) { return lnRowVal(r, 'ln-line-dest') === ''; });
      lnShow('ln-sp-payee-row', !spIn && outside);
    } else if (lnFormAction === 'close') {
      if (lnRows('ln-cl-lines').length) lnSyncCloseSplit(st, 'ln-cl-lines', lnVal('ln-channel'), day);
    } else if (lnFormAction === 'node') {
      lnSyncNodeRows(st, false);
      lnSyncNodeSplit(st, 'ln-nd-lines', lnSelectedNode(), day);
    }
  } catch (e) { /* the preview stays quiet */ }
  lnPreview();
}

function lnSats(msat) { return fmtSats(exactNumOrStr(msat, LIGHTNING_DECIMALS)); }

// "1,001,500 sats leave on-chain, 1,000,000 sats arrive in Lightning.
// Spending 600,000 sats · Savings 401,500 sats": totals worked out, each
// account's part with the fee it pays.
function lnLinesSummary(containerId, fee) {
  var rows = lnRows(containerId);
  var amt = 0n;
  var parts = [];
  var st = peekState();
  var single = rows.length === 1;
  rows.forEach(function (r, i) {
    var a = lnSatsMsat(lnRowVal(r, 'ln-line-amt'), true) || 0n;
    var f = single ? fee : (lnSatsMsat(lnRowVal(r, 'ln-line-fee'), true) || 0n);
    amt += a;
    var acc = accountById(st, lnRowVal(r, 'ln-line-acc'));
    if (a > 0n || f > 0n) parts.push((acc ? acc.name : '?') + ' ' + lnSats(a + f));
  });
  var txt = lnSats(amt + fee) + ' leave on-chain, ' + lnSats(amt) + ' arrive in Lightning.';
  if (rows.length > 1 && parts.length) txt += ' Leaving: ' + parts.join(' · ') + '.';
  return txt;
}

function lnPreview() {
  var out = document.getElementById('ln-preview');
  if (!out) return;
  var txt = '';
  var st = peekState();
  try {
    if (lnFormAction === 'close') {
      var l = lnSatsMsat(lnVal('ln-cl-leaves'), true);
      var a = lnSatsMsat(lnVal('ln-cl-arrives'), true);
      if (l !== null && a !== null) {
        var cost = l - a;
        uiSetVal('ln-cl-cost', cost >= 0n ? btcToSatsText(exactNumOrStr(cost, LIGHTNING_DECIMALS)) : '');
        if (cost < 0n) txt = lnSats(-cost) + ' more came back than the channel held — booked as income.';
        else if (l > 0n && a === 0n) txt = 'Nothing came back: the ' + lnSats(l) + ' are booked as lost.';
      } else uiSetVal('ln-cl-cost', '');
    } else if (lnFillCheck && (lnFormAction === 'open' || (lnFormAction === 'splice' && uiVal('ln-dir', 'in') === 'in'))) {
      var fc = lnFillCheck;
      var isOpenF = lnFormAction === 'open';
      var feeAll = lnSatsMsat(lnVal(isOpenF ? 'ln-chainfee' : 'ln-sp-fee'), true) || 0n;
      var sum = lnLinesSummary(isOpenF ? 'ln-lines' : 'ln-sp-lines', feeAll);
      var head = fc.missing === 0n ? 'Matches the transaction. '
        : fc.missing > 0n ? lnSats(fc.missing) + ' still need an account — add one or change the amounts. '
          : 'The accounts add up to ' + lnSats(-fc.missing) + ' more than the amount. ';
      txt = head + sum;
    } else if (lnFormAction === 'open' && uiVal('ln-funder', 'self') !== 'peer') {
      var rows = lnReadFundingLines('ln-lines');
      if (rows.length === 1) {
        var am = lnSatsMsat(rows[0].amountSats, true);
        var fe = lnSatsMsat(lnVal('ln-chainfee'), true);
        if (am !== null && fe !== null && am > 0n) txt = lnSats(am + fe) + ' leave on-chain, ' + lnSats(am) + ' arrive in Lightning.';
      } else if (rows.length > 1) {
        var tot = 0n;
        var bits = [];
        rows.forEach(function (r) {
          var a2 = lnSatsMsat(r.amountSats, true) || 0n;
          var f2 = lnSatsMsat(r.feeSats, true) || 0n;
          tot += a2;
          var acc = accountById(st, r.accountId);
          if (a2 > 0n) bits.push((acc ? acc.name : '?') + ' ' + lnSats(a2 + f2));
        });
        if (tot > 0n) txt = 'Channel ' + lnSats(tot) + ' from your side. Leaving on-chain: ' + bits.join(' · ') + '.';
      }
    } else if (lnFormAction === 'splice') {
      var list = uiVal('ln-dir', 'in') === 'in' ? lnReadFundingLines('ln-sp-lines') : lnReadOutLines('ln-sp-out');
      var sa = 0n;
      list.forEach(function (r) { sa += lnSatsMsat(r.amountSats, true) || 0n; });
      var sf = lnSatsMsat(lnVal('ln-sp-fee'), true);
      if (sf !== null && sa > 0n) {
        txt = uiVal('ln-dir', 'in') === 'in'
          ? lnSats(sa + sf) + ' leave on-chain, ' + lnSats(sa) + ' arrive in Lightning.'
          : lnSats(sa + sf) + ' leave Lightning, ' + lnSats(sa) + ' arrive on-chain.';
      }
    }
  } catch (e) { txt = ''; }
  out.textContent = txt;
  out.hidden = !txt;
}

// Channel mode on / off in the record dialog.
function syncChannelMode(on) {
  buildChannelPanel();
  var form = document.getElementById('trade-form');
  var panel = document.getElementById('t-channel');
  if (!form || !panel) return;
  form.classList.toggle('is-channel', !!on);
  panel.hidden = !on;
  if (on) {
    if (!lnVal('ln-date')) uiSetVal('ln-date', todayDmy());
    syncChannelPanel(true);
  } else {
    var sub = document.getElementById('t-submit');
    if (sub && !tradeSubmitBusy && /channel|splice|^save$/i.test(sub.textContent)) sub.textContent = editingTradeId ? 'Save changes' : 'Add record';
  }
}

function lnResetPanel() {
  ['ln-total', 'ln-sp-total', 'ln-wallet-name', 'ln-chainfee', 'ln-peeramt', 'ln-lnfee', 'ln-peer', 'ln-node', 'ln-sp-payee', 'ln-sp-fee',
    'ln-cl-avail', 'ln-cl-leaves', 'ln-cl-arrives', 'ln-cl-cost', 'ln-txid', 'ln-vout', 'ln-scid', 'ln-cl-txid', 'ln-note',
    'ln-nd-from', 'ln-nd-to', 'ln-nd-total'].forEach(function (id) { uiSetVal(id, ''); });
  uiSetVal('ln-funder', 'self');
  uiSetVal('ln-dir', 'in');
  uiSetVal('ln-cl-kind', 'coop');
  uiSetVal('ln-cl-by', 'self');
  uiSetVal('ln-nd-kind', 'routing');
  uiSetVal('ln-fee-mode', 'first');
  uiSetVal('ln-sp-fee-mode', 'first');
  lnFillCheck = null;
  ['ln-wallet', 'ln-cl-dest', 'ln-channel', 'ln-nd-node'].forEach(function (id) { var el = document.getElementById(id); if (el) el.value = ''; });
  ['ln-lines', 'ln-sp-lines', 'ln-sp-out', 'ln-cl-lines', 'ln-nd-lines'].forEach(function (id) { var c = document.getElementById(id); if (c) c.innerHTML = ''; });
  ['ln-chainfee', 'ln-lnfee', 'ln-sp-fee', 'ln-cl-leaves', 'ln-cl-arrives', 'ln-nd-total'].forEach(function (id) { var el = document.getElementById(id); if (el) { el.readOnly = false; el.tabIndex = 0; } });
  uiSetVal('ln-date', todayDmy());
  lnSplitManual = { close: false, node: false };
  lnCloseRowsFor = null;
  lnFormEdit = null;
  lnFormIsCopy = false;
  lnFormAction = 'open';
  lnDefaultsFor = null;
  var side = document.getElementById('t-side');
  if (side) side.disabled = false;
}

// Open the record dialog on the channel type. opts: { action, channelId,
// walletId, node, edit: { action, channelId, spliceId } | { action: 'node', groupId, node },
// copyOf: record — with edit: the event's values start a new event }.
function openChannelForm(parentId, opts) {
  opts = opts || {};
  var target = openPrefillTrade(parentId, true, 'channel');
  if (!target) return;
  buildChannelPanel();
  lnResetPanel();
  lnFormAction = opts.action || (opts.edit && opts.edit.action) || 'open';
  lnFormEdit = opts.edit || null;
  var side = document.getElementById('t-side');
  if (side) { side.value = 'channel'; side.disabled = !!lnFormEdit; }
  syncTradeTypeUI();
  if (opts.walletId) {
    uiSetVal('ln-wallet', opts.walletId);
    var row = lnRows('ln-lines')[0];
    var w = accountById(peekState(), opts.walletId);
    if (row && w && w.lightning && w.lightning.parentId === parentId) {
      var sel = row.querySelector('.ln-line-wallet');
      if (sel) sel.value = opts.walletId;
      lnSyncFundingRow(peekState(), row, null);
    }
  }
  if (opts.channelId) uiSetVal('ln-channel', opts.channelId);
  if (opts.node !== undefined) uiSetVal('ln-nd-node', opts.node === '' ? '__none' : opts.node);
  if (lnFormEdit) lnFillEdit(lnFormEdit);
  syncChannelPanel(!lnFormEdit);
  if (opts.copyOf && lnFormEdit) { lnEditToCopy(opts.copyOf); return; }
  var title = document.getElementById('trade-dialog-title');
  if (title) {
    title.textContent = lnFormEdit
      ? (lnFormEdit.action === 'node' ? 'Edit routing entry' : 'Edit channel ' + (lnFormEdit.action === 'open' ? 'open' : lnFormEdit.action))
      : (lnFormAction === 'node' ? 'Routing income / fees' : 'Lightning channel');
  }
}

// Turns the edit just filled in into a new event (Duplicate on a record
// card): same values, saved as its own open, splice, close or routing entry.
// The ids stay as typed text: saving one a channel already has is refused.
function lnEditToCopy(t) {
  var acc = lnFormAccount(peekState());
  lnFormEdit = null;
  lnFormIsCopy = true;
  lnDefaultsFor = acc ? acc.id : null; // keep the filled rows
  if (lnFormAction === 'close') {
    // The rows belong to the channel that already closed; the totals stay.
    var c = document.getElementById('ln-cl-lines');
    if (c) c.innerHTML = '';
    lnCloseRowsFor = null;
    lnSplitManual.close = false;
    ['ln-cl-leaves', 'ln-cl-arrives'].forEach(function (id) { var el = document.getElementById(id); if (el) { el.readOnly = false; el.tabIndex = 0; } });
  }
  uiSetVal('ln-note', duplicateNote(t, lnVal('ln-note')));
  var side = document.getElementById('t-side');
  if (side) side.disabled = false;
  syncChannelPanel(false);
  var title = document.getElementById('trade-dialog-title');
  if (title) title.textContent = lnFormAction === 'node' ? 'Duplicate routing entry' : 'Duplicate channel ' + lnFormAction;
}

// Prefill the panel from the stored event being edited.
function lnFillEdit(edit) {
  var st = peekState();
  if (edit.action === 'node') { lnFillNodeEdit(st, edit); return; }
  var found = lightningFindChannel(st, edit.channelId);
  if (!found) return;
  var ch = found.channel;
  var host = found.wallet;
  var recs = lightningChannelRecords(st.trades, ch.id);
  function walletDelta(t) { return t ? (lightningTradeDeltas(t).get(t.channel.walletId) || 0n) : 0n; }
  function abs(m) { return m < 0n ? -m : m; }
  uiSetVal('ln-channel', ch.id);
  if (edit.action === 'open') {
    uiSetVal('ln-funder', ch.funder);
    uiSetVal('ln-wallet', host.id);
    uiSetVal('ln-date', fmtDateDmy(ch.openedAt));
    var opens = recs.filter(function (t) { return t.channel.action === 'open'; });
    var fees = recs.filter(function (t) { return t.channel.action === 'fee'; });
    var feeOf = dict();
    fees.forEach(function (t) { feeOf[t.channel.walletId] = (feeOf[t.channel.walletId] || 0n) + abs(walletDelta(t)); });
    var lines = opens.map(function (t) {
      return {
        accountId: t.accountId, walletId: t.channel.walletId, amount: abs(walletDelta(t)),
        fee: exactScaledOf(t.networkFee || 0, LIGHTNING_DECIMALS) || 0n, lnFee: feeOf[t.channel.walletId] || 0n
      };
    });
    var chainTot = lines.reduce(function (a, l) { return a + l.fee; }, 0n);
    var lnTot = ch.funder === 'peer' ? fees.reduce(function (a, t) { return a + abs(walletDelta(t)); }, 0n) : lines.reduce(function (a, l) { return a + l.lnFee; }, 0n);
    // Who paid the fees, as stored: the first line, by parts, or typed.
    uiSetVal('ln-fee-mode', lnStoredFeeMode(lines, [['fee', chainTot, 1000n], ['lnFee', lnTot, lnUnitFor(lnTot)]]));
    var c = document.getElementById('ln-lines');
    if (c) c.innerHTML = '';
    lines.forEach(function (l) {
      lnAddFundingRow('ln-lines', { typed: true, accountId: l.accountId, walletId: l.walletId, amountSats: lnMsatText(l.amount),
        feeSats: l.fee ? lnMsatText(l.fee) : '', lnFeeSats: l.lnFee ? lnMsatText(l.lnFee) : '' }, { channelId: ch.id });
    });
    uiSetVal('ln-chainfee', chainTot ? lnMsatText(chainTot) : '');
    uiSetVal('ln-lnfee', lnTot ? lnMsatText(lnTot) : '');
    var amtTot = lines.reduce(function (x, l) { return x + l.amount; }, 0n);
    uiSetVal('ln-total', amtTot ? lnMsatText(amtTot) : '');
    var noteRec = opens[0];
    uiSetVal('ln-note', noteRec ? (noteRec.note || '') : (ch.note || ''));
    if (lnPresent(ch.peerAmount)) uiSetVal('ln-peeramt', btcToSatsText(ch.peerAmount));
    uiSetVal('ln-peer', ch.peer || '');
    uiSetVal('ln-node', ch.node || '');
    uiSetVal('ln-txid', ch.fundingTxid || '');
    uiSetVal('ln-vout', lnPresent(ch.fundingVout) ? String(ch.fundingVout) : '');
    uiSetVal('ln-scid', ch.scid || '');
  } else if (edit.action === 'splice') {
    var sp = (ch.splices || []).filter(function (s) { return s.id === edit.spliceId; })[0];
    if (!sp) return;
    uiSetVal('ln-dir', sp.direction);
    uiSetVal('ln-date', fmtDateDmy(sp.at));
    var srecs = recs.filter(function (t) { return t.channel.spliceId === sp.id; });
    var owners = lightningChannelWalletIds(st, host.id, ch.id);
    var feeTot = 0n;
    var amts = [], feesL = [];
    ['ln-sp-lines', 'ln-sp-out'].forEach(function (id) { var cc = document.getElementById(id); if (cc) cc.innerHTML = ''; });
    srecs.forEach(function (r) {
      var fee = exactScaledOf(r.networkFee || 0, LIGHTNING_DECIMALS) || 0n;
      var moved = abs(walletDelta(r));
      var amt = moved - (sp.direction === 'out' ? fee : 0n);
      feeTot += fee;
      amts.push(amt);
      feesL.push(fee);
      if (sp.direction === 'in') {
        lnAddFundingRow('ln-sp-lines', { typed: true, accountId: r.accountId, walletId: r.channel.walletId, amountSats: lnMsatText(amt), feeSats: fee ? lnMsatText(fee) : '' }, { noLnFee: true, channelId: ch.id });
      } else {
        var o = transferOutputsOf(r)[0] || {};
        lnAddOutRow('ln-sp-out', { walletId: r.channel.walletId, accountId: o.toAccountId || '', amountSats: lnMsatText(amt), feeSats: fee ? lnMsatText(fee) : '' }, owners);
        if (!o.toAccountId) uiSetVal('ln-sp-payee', o.label || '');
      }
    });
    uiSetVal('ln-sp-fee-mode', lnStoredFeeMode(amts.map(function (a, i) { return { amount: a, fee: feesL[i] }; }), [['fee', feeTot, 1000n]]));
    uiSetVal('ln-sp-fee', feeTot ? lnMsatText(feeTot) : '');
    if (sp.direction === 'in') {
      var spTot = amts.reduce(function (x, a) { return x + a; }, 0n);
      uiSetVal('ln-sp-total', spTot ? lnMsatText(spTot) : '');
    }
    if (srecs[0]) uiSetVal('ln-note', srecs[0].note || '');
    uiSetVal('ln-txid', sp.fundingTxid || '');
    uiSetVal('ln-vout', lnPresent(sp.fundingVout) ? String(sp.fundingVout) : '');
    uiSetVal('ln-scid', sp.scid || '');
  } else if (edit.action === 'close' && ch.close) {
    uiSetVal('ln-cl-kind', ch.close.kind);
    uiSetVal('ln-cl-by', ch.close.by);
    uiSetVal('ln-cl-avail', ch.close.availableAt ? fmtDateDmy(ch.close.availableAt) : '');
    uiSetVal('ln-date', fmtDateDmy(ch.close.at));
    uiSetVal('ln-cl-txid', ch.close.txid || '');
    var flows = lightningChannelFlows(st, null, ch);
    uiSetVal('ln-cl-leaves', lnMsatText(flows.closeLeft));
    uiSetVal('ln-cl-arrives', lnMsatText(flows.closeArrived));
    var ownersC = lightningChannelWalletIds(st, host.id, ch.id);
    var values = dict();
    ownersC.forEach(function (wid) {
      var f = lightningChannelFlows(st, { id: wid }, ch);
      var dest = '';
      recs.forEach(function (t) {
        if (t.channel.walletId !== wid || (t.channel.action !== 'close' && t.channel.action !== 'close-surplus')) return;
        lightningTradeDeltas(t).forEach(function (v, accId) { if (accId !== wid && v > 0n) dest = accId; });
      });
      values[wid] = { leavesSats: f.closeLeft ? lnMsatText(f.closeLeft) : '', arrivesSats: f.closeArrived ? lnMsatText(f.closeArrived) : '', destId: dest };
      if (dest && ownersC.length === 1) uiSetVal('ln-cl-dest', dest);
    });
    if (ownersC.length > 1) {
      lnBuildCloseRows('ln-cl-lines', st, ch.id, values);
      lnCloseRowsFor = ch.id;
      lnSplitManual.close = true;
    }
    var cr = recs.filter(function (t) { return t.channel.action === 'close' && t.type === 'transfer'; })[0];
    if (cr) uiSetVal('ln-note', cr.note || '');
  }
}

// The fee mode stored lines show: 'first' when the first line paid every
// fee, 'share' when the fees follow the parts, else 'manual'.
// keys: [[lineKey, total, unit], ...]
function lnStoredFeeMode(lines, keys) {
  if (lines.length < 2) return 'first';
  var first = keys.every(function (k) { return lines.every(function (l, i) { return (l[k[0]] || 0n) === (i === 0 ? k[1] : 0n); }); });
  if (first) return 'first';
  var share = keys.every(function (k) {
    var parts = lightningSplit(k[1], lines.map(function (l) { return l.amount; }), k[2]);
    return lines.every(function (l, i) { return (l[k[0]] || 0n) === parts[i]; });
  });
  return share ? 'share' : 'manual';
}

function lnFillNodeEdit(st, edit) {
  var recs = lightningNodeGroupRecords(st.trades, edit.groupId);
  if (!recs.length) return;
  var g = recs[0].lnGroup;
  edit.node = g.node || '';
  uiSetVal('ln-nd-kind', g.kind);
  uiSetVal('ln-date', fmtDateDmy(recs[0].date));
  uiSetVal('ln-nd-from', g.from ? fmtDateDmy(g.from) : '');
  uiSetVal('ln-nd-to', g.to ? fmtDateDmy(g.to) : '');
  var lab = (g.kind === 'routing' ? 'Routing income' : 'Rebalancing fee') + (g.node ? ' · ' + g.node : '');
  uiSetVal('ln-note', recs[0].note && recs[0].note !== lab ? recs[0].note : '');
  var nodeSel = document.getElementById('ln-nd-node');
  if (nodeSel) {
    lnFillSelect('ln-nd-node', lightningNodes(st).concat(lightningNodes(st).indexOf(edit.node) === -1 ? [edit.node] : []).map(function (n) { return [n === '' ? '__none' : n, lnNodeLabel(n)]; }), false);
    uiSetVal('ln-nd-node', edit.node === '' ? '__none' : edit.node);
  }
  var values = dict();
  var total = 0n;
  recs.forEach(function (t) {
    var m = exactScaledOf(t.qty, LIGHTNING_DECIMALS) || 0n;
    total += m;
    values[t.accountId] = lnMsatText(m);
  });
  var ids = lightningNodeWalletIds(st, edit.node, recs[0].date);
  recs.forEach(function (t) { if (ids.indexOf(t.accountId) === -1) ids.push(t.accountId); });
  ids.forEach(function (id) { if (values[id] === undefined) values[id] = ''; });
  lnBuildNodeRows('ln-nd-lines', st, ids, values);
  uiSetVal('ln-nd-total', lnMsatText(total));
  lnSplitManual.node = true;
}

function lnParseDate(id) {
  var raw = lnVal(id);
  if (!raw) return '';
  return parseDateInput(raw) || 'bad';
}

function lnFeeSplitOf(selectId) {
  var m = lnFeeMode(selectId);
  return m === 'share' ? 'auto' : m;
}

// With the transaction's amount typed, the lines must add up to it.
function lnFillMismatch() {
  lnLinesChanged();
  var fc = lnFillCheck;
  if (!fc || fc.missing === 0n) return null;
  return fc.missing > 0n
    ? lnSats(fc.missing) + ' of the ' + lnSats(fc.total) + ' have no account yet: add an account or change the amounts.'
    : 'The accounts add up to ' + lnSats(fc.sum) + ', but the amount is ' + lnSats(fc.total) + '.';
}

// Save: runs the operation on a fresh copy and saves it, or shows the error.
function submitLightningChannel() {
  if (tradeSubmitBusy) return;
  tradeFormError(null);
  var st = loadState();
  var acc = lnFormAccount(st);
  if (!lightningChannelEligible(acc)) { tradeFormError('Lightning channels are recorded on an on-chain BTC account.'); return; }
  var date = lnParseDate('ln-date');
  if (!date || date === 'bad') { tradeFormError('Date must be a valid date in ' + normalizeDateFormat(activeDateFormat) + ' format.'); return; }
  var note = lnVal('ln-note');
  var res;
  var edit = lnFormEdit;
  if (lnFormAction === 'open') {
    var funder = uiVal('ln-funder', 'self');
    var walletPick = uiVal('ln-wallet', '__new');
    var inp = {
      parentId: acc.id, channelId: edit ? edit.channelId : undefined, funder: funder, date: date,
      onchainFeeSats: lnVal('ln-chainfee'), lnFeeSats: lnVal('ln-lnfee'), feeSplit: lnFeeSplitOf('ln-fee-mode'),
      peerAmountSats: lnVal('ln-peeramt'), peer: lnVal('ln-peer'), node: lnVal('ln-node'),
      fundingTxid: lnVal('ln-txid'), fundingVout: lnVal('ln-vout'), scid: lnVal('ln-scid'), note: note
    };
    if (funder === 'peer') {
      if (!edit && walletPick && walletPick !== '__new') inp.walletId = walletPick;
      inp.newWalletName = lnVal('ln-wallet-name');
    } else {
      var miss = lnFillMismatch();
      if (miss) { tradeFormError(miss); return; }
      inp.lines = lnReadFundingLines('ln-lines');
      if (inp.feeSplit !== 'manual') inp.lines.forEach(function (l) { delete l.feeSats; delete l.lnFeeSats; });
    }
    res = lightningOpenChannel(st, inp);
  } else if (lnFormAction === 'splice') {
    var dir = uiVal('ln-dir', 'in');
    if (dir === 'in') { var missSp = lnFillMismatch(); if (missSp) { tradeFormError(missSp); return; } }
    var spMode = lnFeeSplitOf('ln-sp-fee-mode');
    var sl = dir === 'in' ? lnReadFundingLines('ln-sp-lines') : lnReadOutLines('ln-sp-out');
    if (spMode !== 'manual') sl.forEach(function (l) { delete l.feeSats; });
    res = lightningSpliceChannel(st, {
      channelId: edit ? edit.channelId : lnVal('ln-channel'), spliceId: edit ? edit.spliceId : undefined,
      date: date, direction: dir, lines: sl, onchainFeeSats: lnVal('ln-sp-fee'), feeSplit: spMode,
      payee: lnVal('ln-sp-payee'), fundingTxid: lnVal('ln-txid'), fundingVout: lnVal('ln-vout'), scid: lnVal('ln-scid'), note: note
    });
  } else if (lnFormAction === 'close') {
    var avail = uiVal('ln-cl-kind', 'coop') === 'force' ? lnParseDate('ln-cl-avail') : '';
    if (avail === 'bad') { tradeFormError('“Funds available on” must be a valid date.'); return; }
    var cin = {
      channelId: edit ? edit.channelId : lnVal('ln-channel'), editing: !!edit, date: date,
      kind: uiVal('ln-cl-kind', 'coop'), by: uiVal('ln-cl-by', 'self'), availableAt: avail,
      txid: lnVal('ln-cl-txid'), note: note
    };
    if (lnRows('ln-cl-lines').length) {
      // Automatic split: recomputed on the save date, exactly as shown.
      if (!lnSplitManual.close) lnSyncCloseSplit(peekState(), 'ln-cl-lines', cin.channelId, date);
      cin.lines = lnReadCloseLines('ln-cl-lines');
    } else {
      cin.leavesSats = lnVal('ln-cl-leaves');
      cin.arrivesSats = lnVal('ln-cl-arrives');
      cin.destId = lnVal('ln-cl-dest');
    }
    res = lightningCloseChannel(st, cin);
  } else {
    var from = lnParseDate('ln-nd-from'), to = lnParseDate('ln-nd-to');
    if (from === 'bad' || to === 'bad') { tradeFormError('The period needs valid dates.'); return; }
    if (!lnSplitManual.node) lnSyncNodeSplit(peekState(), 'ln-nd-lines', lnSelectedNode(), date);
    var nodeLines = lnReadNodeLines('ln-nd-lines');
    if (!nodeLines.length) { tradeFormError('No channel of this node was open on that date.'); return; }
    res = lightningNodeRecord(st, {
      groupId: edit && edit.action === 'node' ? edit.groupId : undefined, kind: uiVal('ln-nd-kind', 'routing'),
      node: lnSelectedNode(), date: date, from: from, to: to, lines: nodeLines, note: note
    });
  }
  if (!res || res.error) { tradeFormError((res && res.error) || 'Could not save the channel record.'); return; }
  if (!saveStateGuarded(st)) { tradeFormError('Storage unavailable — nothing was saved.'); return; }
  // Reference exec prices (value of fees in fiat) freeze in the background.
  var mainU = String(st.settings.mainCurrency || 'EUR').toUpperCase();
  (res.records || []).forEach(function (r) {
    try { freezeExecLock(r.id, 'BTC', r.date, mainU, 'crypto'); } catch (e) { /* the legacy async path covers it */ }
  });
  lnFormEdit = null;
  var side = document.getElementById('t-side');
  if (side) side.disabled = false;
  closeDialog('trade-dialog');
  var gone = res.droppedWalletIds || [];
  if (gone.indexOf(accountDetailId()) !== -1) navTo(acc.id);
  refreshPrices();
  render();
}

function lnDeleteEditedEvent() {
  if (!lnFormEdit) return;
  var edit = lnFormEdit;
  if (edit.action === 'node') { lnConfirmDeleteNode(edit.groupId, function () { lnFormEdit = null; var s = document.getElementById('t-side'); if (s) s.disabled = false; closeDialog('trade-dialog'); }, tradeFormError); return; }
  var label = edit.action === 'open' ? 'this channel (its open records and fees, for every account in it)' : edit.action === 'close' ? 'this close (the channel reopens)' : 'this splice';
  confirmAction('Delete channel event', 'Delete ' + label + '? This cannot be undone.', 'Delete', true).then(function (ok) {
    if (!ok) return;
    var st = loadState();
    var res = lightningDeleteEvent(st, edit.channelId, edit.action === 'splice' ? 'splice' : edit.action, edit.spliceId);
    if (res.error) { tradeFormError(res.error); return; }
    if (!saveStateGuarded(st)) { tradeFormError('Storage unavailable — nothing was deleted.'); return; }
    lnFormEdit = null;
    var side = document.getElementById('t-side');
    if (side) side.disabled = false;
    closeDialog('trade-dialog');
    if ((res.droppedWalletIds || []).indexOf(accountDetailId()) !== -1) {
      var parent = accountById(st, uiVal('t-account', ''));
      if (parent) navTo(parent.id); else navHome();
    }
    render();
  });
}

function lnConfirmDeleteNode(groupId, done, fail) {
  confirmAction('Delete routing entry', 'Delete this entry (every account’s share of it)? This cannot be undone.', 'Delete', true).then(function (ok) {
    if (!ok) return;
    var st = loadState();
    var res = lightningDeleteNodeRecord(st, groupId);
    if (res.error) { fail(res.error); return; }
    if (!saveStateGuarded(st)) return;
    if (done) done();
    render();
  });
}

// Which channel event a linked record belongs to, for edit/delete routing.
function lnEventOfRecord(t) {
  if (!t || !t.channel) return null;
  var a = t.channel.action;
  if (a === 'open' || a === 'fee') return { action: 'open', channelId: t.channel.channelId };
  if (a === 'splice-in' || a === 'splice-out') return { action: 'splice', channelId: t.channel.channelId, spliceId: t.channel.spliceId };
  return { action: 'close', channelId: t.channel.channelId };
}

// The on-chain account to open the panel on for a record: its wallet's
// account (or the record's own account when it is on-chain).
function lnRecordParent(st, t, walletId) {
  var w = accountById(st, walletId);
  if (w && w.lightning) return w.lightning.parentId;
  return t.accountId;
}

// Record card Edit (or Duplicate: asCopy) on a channel record: the channel
// panel on that event.
function openChannelEditForRecord(t, asCopy) {
  var st = peekState();
  var ev = lnEventOfRecord(t);
  var found = ev ? lightningFindChannel(st, ev.channelId) : null;
  if (!found) return false;
  openChannelForm(lnRecordParent(st, t, t.channel.walletId), { edit: ev, copyOf: asCopy ? t : null });
  return true;
}

// Record card Edit / Duplicate / Delete on a routing share: the whole entry.
function openNodeEditForRecord(t, asCopy) {
  if (!t || !t.lnGroup) return false;
  var st = peekState();
  if (!lightningNodeGroupRecords(st.trades, t.lnGroup.id).length) return false;
  openChannelForm(lnRecordParent(st, t, t.accountId), { edit: { action: 'node', groupId: t.lnGroup.id }, copyOf: asCopy ? t : null });
  return true;
}

function deleteNodeRecord(t) {
  if (!t || !t.lnGroup) return false;
  lnConfirmDeleteNode(t.lnGroup.id, null, showBanner);
  return true;
}

// Record card Delete on a channel record: the whole event goes (its linked
// records and the channel change), never one leg alone.
function deleteChannelRecord(t) {
  var st = peekState();
  var ev = lnEventOfRecord(t);
  var found = ev ? lightningFindChannel(st, ev.channelId) : null;
  if (!found) return false;
  var label = ev.action === 'open' ? 'the channel open (the channel and its fees go too, for every account in it)' : ev.action === 'close' ? 'the channel close (the channel reopens)' : 'this splice';
  confirmAction('Delete channel event', 'This record belongs to a Lightning channel. Delete ' + label + '? This cannot be undone.', 'Delete', true).then(function (ok) {
    if (!ok) return;
    var s2 = loadState();
    var res = lightningDeleteEvent(s2, ev.channelId, ev.action, ev.spliceId);
    if (res.error) { showBanner(res.error); return; }
    if (!saveStateGuarded(s2)) return;
    if ((res.droppedWalletIds || []).indexOf(accountDetailId()) !== -1) navTo(lnRecordParent(st, t, t.channel.walletId));
    render();
  });
  return true;
}

// --- Section buttons (hooks called by js/ui/lightning-views.js) ---

function lnSmallButton(text, label, fn, cls) {
  var b = document.createElement('button');
  b.type = 'button';
  b.className = cls || 'ghost';
  b.textContent = text;
  b.setAttribute('aria-label', label);
  b.addEventListener('click', function (e) { if (e && e.stopPropagation) e.stopPropagation(); fn(); });
  return b;
}

function lightningSectionActions(st, acc, actions) {
  if (!lightningChannelEligible(acc)) return;
  actions.appendChild(lnSmallButton('+ Channel', 'Open a Lightning channel from ' + acc.name, function () { openChannelForm(acc.id, { action: 'open' }); }));
  var hasChannels = lightningWalletsOf(st, acc.id).some(function (w) { return !lightningWalletIsQuiet(st, w.id) && lightningWalletChannels(st, w).length > 0; });
  if (hasChannels) actions.appendChild(lnSmallButton('+ Routing', 'Record routing income or rebalancing fees for ' + acc.name, function () { openChannelForm(acc.id, { action: 'node' }); }));
  actions.appendChild(lnSmallButton('+ Wallet', 'Add a custodial Lightning wallet to ' + acc.name, function () { addLightningWallet(acc.id); }));
}

function lightningChannelSectionActions(st, wallet, actions) {
  var parent = lightningParentOf(st, wallet.id);
  if (!parent) return;
  var status = lightningWalletStatus(wallet, null, st);
  if (status !== 'archived' && !wallet.lightning.custodial) {
    actions.appendChild(lnSmallButton('+ Channel', 'Open a channel into ' + wallet.name, function () { openChannelForm(parent.id, { action: 'open', walletId: wallet.id }); }));
  }
  var empty = lightningBalanceAt(st.trades, wallet.id, null) === 0n && !lightningWalletChannels(st, wallet).some(function (e) { return !e.channel.close; });
  if (status === 'archived') {
    actions.appendChild(lnSmallButton('Restore', 'Restore ' + wallet.name, function () { lnArchive(wallet.id, null); }));
  } else if (empty && (wallet.lightning.custodial || status === 'closed')) {
    actions.appendChild(lnSmallButton('Archive', 'Archive ' + wallet.name, function () { lnArchive(wallet.id, todayStr()); }));
  }
}

function lnArchive(walletId, date) {
  var st = loadState();
  var res = lightningArchiveWallet(st, walletId, date);
  if (res.error) { showBanner(res.error); return; }
  if (!saveStateGuarded(st)) return;
  render();
}

function lightningChannelActions(st, wallet, ch, actions) {
  var parent = lightningParentOf(st, wallet.id);
  if (!parent) return;
  if (!ch.close) {
    actions.appendChild(lnSmallButton('Splice', 'Splice ' + lnChannelTitle(ch), function () { openChannelForm(parent.id, { action: 'splice', channelId: ch.id }); }, 'debt-position-update'));
    actions.appendChild(lnSmallButton('Close', 'Close ' + lnChannelTitle(ch), function () { openChannelForm(parent.id, { action: 'close', channelId: ch.id }); }, 'debt-position-update'));
    actions.appendChild(lnSmallButton('Edit', 'Edit the open of ' + lnChannelTitle(ch), function () { openChannelForm(parent.id, { edit: { action: 'open', channelId: ch.id } }); }, 'debt-position-update'));
  } else {
    actions.appendChild(lnSmallButton('Edit close', 'Edit the close of ' + lnChannelTitle(ch), function () { openChannelForm(parent.id, { edit: { action: 'close', channelId: ch.id } }); }, 'debt-position-update'));
  }
}

// "Add Lightning wallet": a custodial / channel-less wallet, opened at once
// (rename it from its menu).
function addLightningWallet(parentId) {
  var st = loadState();
  var made = lightningCreateWallet(st, parentId, 'Lightning', true);
  if (made.error) { showBanner(made.error); return; }
  if (!saveStateGuarded(st)) return;
  navTo(made.id);
  render();
}

// --- Sats inputs inside a Lightning wallet ---
// While the record dialog is on a Lightning wallet, its quantity inputs show
// and take sats, but every reader in the app still gets BTC: the inputs'
// `value` is wrapped (getter: sats text -> exact BTC text; setter: BTC ->
// sats text), so the form logic, previews and validation run unchanged.
var lnSatsOn = false;
var LN_SATS_INPUT_IDS = ['t-qty', 't-selfrecv', 't-networkfee', 't-custodyfee'];
var lnNativeValue = null;

// Exact decimal shifts, no float: '1234.567' sats <-> '0.00001234567' BTC.
// Anything that is not a plain number passes through untouched (the form's
// own validation reports it).
function lnSatsTextToBtcText(raw) {
  var s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (s === '') return s;
  // Plain decimals only ("1234.567", ".5", "21."). Anything else (signs,
  // exponents, separators) reads as not-a-number, never as BTC.
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s) || s.length > 60) return 'NaN';
  var sc = exactScaledOf(s, 22);
  if (sc === null) return 'NaN';
  return exactToStringTrim(sc, 30);
}
function lnBtcTextToSatsText(raw) {
  var s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (s === '') return s;
  var sc = exactScaledOf(s, 30);
  if (sc === null) return s;
  return exactToStringTrim(sc, 22);
}

function lnInstallSatsValue(el) {
  if (!el || el.__lnSats) return;
  if (!lnNativeValue) {
    try { lnNativeValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value'); } catch (e) { lnNativeValue = null; }
  }
  if (!lnNativeValue || !lnNativeValue.get || !lnNativeValue.set) return;
  var nat = lnNativeValue;
  try {
    Object.defineProperty(el, 'value', {
      configurable: true,
      get: function () { var v = nat.get.call(this); return lnSatsOn ? lnSatsTextToBtcText(v) : v; },
      set: function (v) { nat.set.call(this, lnSatsOn ? lnBtcTextToSatsText(v) : v); }
    });
    el.__lnSats = true;
  } catch (e) { /* the input keeps native behavior */ }
}

function lnInstallRowSats(row) {
  if (!row || !row.querySelectorAll) return;
  Array.prototype.forEach.call(row.querySelectorAll('.rec-qty, .rec-fee, .src-qty, .src-fee'), function (el) {
    lnInstallSatsValue(el);
    lnSatsPlaceholder(el);
  });
}

function lnSatsInputs() {
  var list = [];
  LN_SATS_INPUT_IDS.forEach(function (id) { var el = document.getElementById(id); if (el) list.push(el); });
  Array.prototype.forEach.call(document.querySelectorAll('#trade-form .rec-qty, #trade-form .rec-fee, #trade-form .src-qty, #trade-form .src-fee'), function (el) { list.push(el); });
  return list;
}

function lnSatsPlaceholder(el) {
  if (!el) return;
  if (!el.hasAttribute('data-ph-btc')) el.setAttribute('data-ph-btc', el.getAttribute('placeholder') || '');
  el.setAttribute('placeholder', lnSatsOn ? 'sats, e.g. 21000' : el.getAttribute('data-ph-btc'));
}

// The type-option texts and labels that read differently in a wallet.
var LN_TYPE_TEXT = {
  income: ['Income (reward / airdrop)', 'Receive payment (income)'],
  expense: ['Expense / fee', 'Send payment / fee (expense)'],
  transfer: ['Transfer (self move + gas)', 'Transfer (to another wallet, swap out)']
};
var LN_LABEL_SATS = { 't-qty-label': 1, 't-selfrecv-label': 1 };

// Called at the end of every record-form type sync: switches the sats
// layer on or off with the selected account and converts typed values so
// their meaning never changes (1000 sats stay 1000 sats, shown as BTC).
function lnSyncSatsMode() {
  LN_SATS_INPUT_IDS.forEach(function (id) { lnInstallSatsValue(document.getElementById(id)); });
  var acc = null;
  try { acc = accountById(peekState(), uiVal('t-account', '')); } catch (e) { acc = null; }
  var want = isLightningAccount(acc) && uiVal('t-side', 'buy') !== 'channel';
  if (want !== lnSatsOn) {
    var inputs = lnSatsInputs();
    var asBtc = inputs.map(function (el) { return el.value; }); // read in the old unit, as BTC
    lnSatsOn = want;
    inputs.forEach(function (el, i) { el.value = asBtc[i]; }); // write back in the new unit
  }
  lnSatsInputs().forEach(lnSatsPlaceholder);
  // Asset type lists only (a cash account's short list keeps its own texts).
  var side = document.getElementById('t-side');
  if (side && side.options && side.options.length >= 6) {
    Array.prototype.forEach.call(side.options, function (o) {
      var t = LN_TYPE_TEXT[o.value];
      if (t) o.textContent = t[lnSatsOn ? 1 : 0];
    });
  }
  Object.keys(LN_LABEL_SATS).forEach(function (id) {
    var lab = document.getElementById(id);
    if (!lab || !lab.firstChild || lab.firstChild.nodeType !== 3) return;
    // The type sync rewrites these labels every time, so only the sats
    // wording is added here (and dropped with the unit it replaces).
    var txt = lab.firstChild.nodeValue.replace(/ \(sats\)$/, '');
    lab.firstChild.nodeValue = lnSatsOn ? txt.replace(/\s*\(in [A-Z0-9._-]+\)/, '') + ' (sats)' : txt;
  });
  var nf = document.querySelector('label[for="t-networkfee"]');
  if (nf && nf.firstChild && nf.firstChild.nodeType === 3) {
    nf.firstChild.nodeValue = lnSatsOn ? 'Transfer fees (sats)' : 'Transfer fees (in same asset)';
  }
}
