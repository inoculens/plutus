'use strict';
// Lightning views: the Lightning section of an on-chain BTC account (its
// wallets, the on-chain / Lightning split, funds still locked by a force
// close) and the Channels section of a wallet. Amounts in Lightning read in
// sats; BTC totals show their msat digits faintly, only when present.

// One position per symbol out of several engine rows (on-chain + Lightning
// wallets of one BTC account): quantities, values and P&L add up, the
// average entry is the combined cost over the combined quantity.
function mergePositionRows(rows) {
  var bySym = dict();
  var order = [];
  (rows || []).forEach(function (r) {
    if (!r) return;
    var k = String(r.symbol || '').toUpperCase();
    var m = bySym[k];
    if (!m) {
      m = bySym[k] = {
        symbol: r.symbol, qtyHeld: 0, ownedQty: 0, custodyQty: 0, avgEntry: 0, livePrice: r.livePrice, marketValue: 0, unrealized: 0,
        realized: 0, totalPL: 0, income: 0, fees: 0, lots: [], cost: 0, mvNull: false, unNull: false
      };
      order.push(k);
    }
    var q = Number(r.qtyHeld) || 0;
    // Funds held for others are in the balance, never in the cost basis:
    // the average entry weighs only what is owned.
    var cq = Math.max(0, Number(r.custodyQty) || 0);
    var oq = (r.ownedQty !== undefined && r.ownedQty !== null) ? (Number(r.ownedQty) || 0) : q;
    m.qtyHeld += q;
    m.ownedQty += oq;
    m.custodyQty += cq;
    m.cost += (Number(r.avgEntry) || 0) * oq;
    if (m.livePrice === null || m.livePrice === undefined) m.livePrice = r.livePrice;
    if (r.marketValue === null) { if (q > 0) m.mvNull = true; } else m.marketValue += Number(r.marketValue) || 0;
    if (r.unrealized === null) { if (q > 0) m.unNull = true; } else m.unrealized += Number(r.unrealized) || 0;
    m.realized += Number(r.realized) || 0;
    m.income += Number(r.income) || 0;
    m.fees += Number(r.fees) || 0;
    if (Array.isArray(r.lots)) m.lots = m.lots.concat(r.lots);
  });
  return order.map(function (k) {
    var m = bySym[k];
    var out = {
      symbol: m.symbol, qtyHeld: m.qtyHeld, ownedQty: m.ownedQty, custodyQty: m.custodyQty, avgEntry: m.ownedQty > 0 ? m.cost / m.ownedQty : 0,
      livePrice: m.livePrice === undefined ? null : m.livePrice,
      marketValue: m.mvNull ? null : m.marketValue, unrealized: m.unNull ? null : m.unrealized,
      realized: m.realized, income: m.income, fees: m.fees, lots: m.lots
    };
    out.totalPL = out.unrealized === null ? out.realized : out.unrealized + out.realized;
    return out;
  });
}

// "0.12358023" + faint "678" (msat digits only when present) + " BTC".
function lnBtcAmountEl(raw) {
  var span = document.createElement('span');
  span.className = 'ln-btc';
  var txt = btcFixedText(raw);
  if (txt === null) { span.textContent = '—'; return span; }
  var dot = txt.indexOf('.');
  if (dot !== -1 && txt.length - dot - 1 === LIGHTNING_DECIMALS) {
    span.appendChild(document.createTextNode(txt.slice(0, txt.length - 3)));
    var ms = document.createElement('span');
    ms.className = 'ln-msat';
    ms.title = 'millisatoshis';
    ms.textContent = txt.slice(txt.length - 3);
    span.appendChild(ms);
  } else {
    span.appendChild(document.createTextNode(txt));
  }
  span.appendChild(document.createTextNode(' BTC'));
  return span;
}

function lnShortHash(h) {
  var s = String(h || '');
  return s.length > 16 ? s.slice(0, 8) + '…' + s.slice(-6) : s;
}

function lnChannelTitle(ch) {
  if (ch.peer) return ch.peer;
  var cur = lightningChannelCurrentIds(ch);
  if (cur.scid) return 'Channel ' + cur.scid;
  if (cur.fundingTxid) return 'Channel ' + lnShortHash(cur.fundingTxid);
  return 'Channel';
}

function lnChip(text, cls) {
  var c = document.createElement('span');
  c.className = 'ln-chip' + (cls ? ' ' + cls : '');
  c.textContent = text;
  return c;
}

function lnLine(cls, text) {
  var p = document.createElement('p');
  p.className = cls || 'debt-position-reported';
  p.textContent = text;
  return p;
}

function lnSectionShell(host, title, count) {
  var section = document.createElement('section');
  section.className = 'ln-section';
  var head = document.createElement('div');
  head.className = 'section-head ln-section-head';
  var h = document.createElement('h2');
  h.className = 'section-title';
  h.textContent = title;
  head.appendChild(h);
  if (count !== null && count !== undefined) {
    var c = document.createElement('span');
    c.className = 'debt-position-count';
    c.textContent = String(count);
    head.appendChild(c);
  }
  var actions = document.createElement('div');
  actions.className = 'section-actions';
  head.appendChild(actions);
  section.appendChild(head);
  host.appendChild(section);
  return { section: section, actions: actions };
}

// Lightning section of an on-chain BTC account: split line, locked funds,
// one card per wallet (tap opens it).
function buildLightningWalletsSection(st, acc, host, dtrades, onchainIds, wallets, pfByAccount) {
  var main = String(st.settings.mainCurrency || '').toUpperCase();
  var shownCount = wallets.filter(function (w) { return !lightningWalletIsQuiet(st, w.id); }).length;
  var shell = lnSectionShell(host, 'Lightning', shownCount || null);
  var section = shell.section;
  section.setAttribute('data-lightning-of', acc.id);
  if (typeof lightningSectionActions === 'function') lightningSectionActions(st, acc, shell.actions);
  var walletIds = wallets.map(function (w) { return w.id; });
  // One walk of the ledger serves every balance in this section.
  var walk = null;
  try { walk = exactQtyHeldMap(dtrades); } catch (eW) { walk = null; }
  var onTxt = exactQtyHeldStringFrom(walk, onchainIds, 'BTC');
  var lnTxt = exactQtyHeldStringFrom(walk, walletIds, 'BTC');
  var totSc = (exactScaledOf(onTxt || 0, LIGHTNING_DECIMALS) || 0n) + (exactScaledOf(lnTxt || 0, LIGHTNING_DECIMALS) || 0n);
  var split = document.createElement('p');
  split.className = 'ln-split';
  split.setAttribute('data-ln-split', '1');
  function part(label, el) {
    var w = document.createElement('span');
    w.className = 'ln-split-part';
    var l = document.createElement('span');
    l.className = 'ln-split-label';
    l.textContent = label;
    w.appendChild(l);
    w.appendChild(el);
    split.appendChild(w);
  }
  part('On-chain', lnBtcAmountEl(onTxt || 0));
  var lnEl = document.createElement('span');
  lnEl.textContent = fmtSats(lnTxt || 0);
  part('Lightning', lnEl);
  part('Total', lnBtcAmountEl(exactToStringFixed(totSc, LIGHTNING_DECIMALS)));
  section.appendChild(split);
  // Funds a force close sent on-chain that are still time-locked.
  lightningLockedCloses(st, onchainIds).forEach(function (l) {
    var dest = accountById(st, l.destId);
    var p = lnLine('ln-locked', 'Pending · ' + fmtSats(exactNumOrStr(l.amount, LIGHTNING_DECIMALS)) +
      ' from the force-closed channel ' + lnChannelTitle(l.channel) + ' unlock on ' + fmtDateDmy(l.availableAt) +
      (dest && dest.id !== acc.id ? ' (into ' + dest.name + ')' : ''));
    p.setAttribute('data-ln-locked', l.channel.id);
    section.appendChild(p);
  });
  // Quiet shares (this account only backs a channel opened from another
  // account) show as one line each, not as wallet cards.
  var quiet = wallets.filter(function (w) { return lightningWalletIsQuiet(st, w.id); });
  quiet.forEach(function (w) {
    var p = lnLine('ln-backing', lnBackingText(st, w, dtrades));
    p.setAttribute('data-ln-backing', w.id);
    section.appendChild(p);
  });
  var list = document.createElement('div');
  list.className = 'debt-position-list ln-wallet-list';
  wallets.filter(function (w) { return quiet.indexOf(w) === -1; }).forEach(function (w) {
    var card = document.createElement('article');
    card.className = 'debt-position-card ln-wallet-card';
    card.setAttribute('data-ln-wallet', w.id);
    card.setAttribute('tabindex', '0');
    card.setAttribute('role', 'link');
    card.setAttribute('aria-label', 'Open ' + w.name);
    var top = document.createElement('div');
    top.className = 'debt-position-top';
    var name = document.createElement('strong');
    name.textContent = w.name;
    top.appendChild(name);
    var status = lightningWalletStatus(w, null, st);
    if (w.lightning.custodial) top.appendChild(lnChip('Custodial'));
    if (status === 'closed') top.appendChild(lnChip('Closed', 'is-closed'));
    if (status === 'archived') top.appendChild(lnChip('Archived', 'is-closed'));
    if (w.lightning.parentId !== acc.id) {
      var owner = accountById(st, w.lightning.parentId);
      if (owner) top.appendChild(lnChip(owner.name));
    }
    card.appendChild(top);
    var balTxt = exactQtyHeldStringFrom(walk, w.id, 'BTC');
    var amount = lnLine('debt-position-amount', fmtSats(balTxt || 0));
    var rowsW = pfByAccount && pfByAccount[w.id];
    var row = rowsW && typeof rowsW.get === 'function' ? rowsW.get('BTC') : null;
    if (row && row.marketValue !== null && Number(row.qtyHeld) > 0) amount.textContent += ' (≈ ' + fmtMoney(row.marketValue, main) + ')';
    card.appendChild(amount);
    var chs = lightningWalletChannels(st, w);
    var nOpen = 0, nClosing = 0, nClosed = 0;
    chs.forEach(function (e) {
      var s = lightningChannelStatus(e.channel);
      if (s === 'open') nOpen++; else if (s === 'closing') nClosing++; else nClosed++;
    });
    var bits = [];
    if (nOpen) bits.push(nOpen + (nOpen === 1 ? ' channel open' : ' channels open'));
    if (nClosing) bits.push(nClosing + ' closing');
    if (nClosed) bits.push(nClosed + ' closed');
    card.appendChild(lnLine(null, bits.length ? bits.join(' · ') : (w.lightning.custodial ? 'No channels — the provider runs them' : 'No channels yet')));
    function go() { navTo(w.id); }
    card.addEventListener('click', function (e) {
      if (e && e.target && e.target.closest && e.target.closest('button, a')) return;
      go();
    });
    card.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
    list.appendChild(card);
  });
  section.appendChild(list);
  return section;
}

// "300,000 sats backing Spending's channel with ACINQ".
function lnBackingText(st, w, dtrades) {
  var bal = exactQtyHeldString(dtrades, w.id, 'BTC');
  var bits = [];
  lightningWalletChannels(st, w).forEach(function (e) {
    if (e.channel.close && lightningChannelStatus(e.channel) === 'closed') return;
    var owner = accountById(st, e.host.lightning.parentId);
    bits.push((owner ? owner.name + '’s' : 'a') + ' channel with ' + lnChannelTitle(e.channel));
  });
  return fmtSats(bal || 0) + ' backing ' + (bits.length ? bits.join(', ') : 'a closed channel') + '.';
}

// Channels section of a wallet: one card per channel it owns a share of
// (its own and those shared with other accounts' wallets), grouped by node
// when there are several, open before closed, newest first.
function buildLightningChannelsSection(st, wallet, host, dtrades) {
  var entries = lightningWalletChannels(st, wallet).slice().sort(function (x, y) {
    var nx = lightningNodeOf(x.channel), ny = lightningNodeOf(y.channel);
    if (nx !== ny) return nx === '' ? 1 : ny === '' ? -1 : (nx < ny ? -1 : 1);
    var a = x.channel, b = y.channel;
    var sa = a.close ? 1 : 0, sb = b.close ? 1 : 0;
    if (sa !== sb) return sa - sb;
    return a.openedAt < b.openedAt ? 1 : a.openedAt > b.openedAt ? -1 : 0;
  });
  var shell = lnSectionShell(host, 'Channels', entries.length);
  var section = shell.section;
  section.setAttribute('data-ln-channels', wallet.id);
  if (typeof lightningChannelSectionActions === 'function') lightningChannelSectionActions(st, wallet, shell.actions);
  var status = lightningWalletStatus(wallet, null, st);
  var noteBits = [];
  if (wallet.lightning.custodial) noteBits.push('Custodial: the provider runs the channels.');
  if (status === 'archived') noteBits.push('Archived ' + fmtDateDmy(wallet.lightning.archivedAt) + '.');
  else if (status === 'closed') noteBits.push('All channels are closed: nothing can be recorded after ' + fmtDateDmy(lightningWalletEndDate(wallet, st)) + ' until a new channel opens.');
  if (noteBits.length) section.appendChild(lnLine('ln-wallet-note', noteBits.join(' ')));
  var list = document.createElement('div');
  list.className = 'debt-position-list ln-channel-list';
  if (!entries.length) {
    list.appendChild(lnLine('muted debt-empty', wallet.lightning.custodial
      ? 'Custodial wallets have no channels of their own: record deposits, payments and withdrawals as records.'
      : 'No channels yet.'));
  }
  var nodes = dict();
  entries.forEach(function (e) { nodes[lightningNodeOf(e.channel)] = true; });
  var grouped = Object.keys(nodes).length > 1;
  var lastNode = null;
  entries.forEach(function (e) {
    var ch = e.channel;
    var node = lightningNodeOf(ch);
    if (grouped && node !== lastNode) {
      var h = lnLine('ln-node-head', node || 'No node name');
      h.setAttribute('data-ln-node', node);
      list.appendChild(h);
      lastNode = node;
    }
    list.appendChild(lnChannelCard(st, wallet, e.host, ch, grouped));
  });
  section.appendChild(list);
  return section;
}

function lnSatsOf(msat) {
  return fmtSats(exactNumOrStr(msat, LIGHTNING_DECIMALS));
}

// One channel card in `wallet`'s view (`hostWallet` holds the entry).
function lnChannelCard(st, wallet, hostWallet, ch, grouped) {
  var card = document.createElement('article');
  card.className = 'debt-position-card ln-channel-card';
  card.setAttribute('data-ln-channel', ch.id);
  var top = document.createElement('div');
  top.className = 'debt-position-top';
  var name = document.createElement('strong');
  name.textContent = lnChannelTitle(ch);
  top.appendChild(name);
  var status = lightningChannelStatus(ch);
  top.appendChild(status === 'open' ? lnChip('Open', 'is-open')
    : status === 'closing' ? lnChip('Closing', 'is-closing') : lnChip('Closed', 'is-closed'));
  var shares = lightningChannelShares(st, hostWallet.id, ch);
  var shared = shares.length > 1;
  if (shared) top.appendChild(lnChip('Shared'));
  if (!grouped && lightningNodeOf(ch)) top.appendChild(lnChip(lightningNodeOf(ch)));
  if (typeof lightningChannelActions === 'function') {
    var actions = document.createElement('div');
    actions.className = 'stake-reward-actions ln-channel-actions';
    lightningChannelActions(st, wallet, ch, actions);
    if (actions.childNodes.length) top.appendChild(actions);
  }
  card.appendChild(top);
  var cap = lightningChannelCapacity(st, hostWallet, ch);
  var capTxt = 'Capacity ' + lnSatsOf(cap);
  if (lnPresent(ch.peerAmount) && ch.funder !== 'peer') capTxt += ' · peer put in ' + fmtSats(ch.peerAmount);
  card.appendChild(lnLine('debt-position-amount', capTxt));
  if (shared) {
    var mine = null;
    var withList = [], backList = [];
    shares.forEach(function (x) {
      if (x.walletId === wallet.id) { mine = x; return; }
      var w = accountById(st, x.walletId);
      var owner = w && w.lightning ? accountById(st, w.lightning.parentId) : null;
      (x.quiet ? backList : withList).push((owner ? owner.name : (w ? w.name : '?')) + ' ' + lnSatsOf(x.contributed));
    });
    var shTxt = 'This account’s share ' + lnSatsOf(mine ? mine.contributed : 0n);
    if (withList.length) shTxt += ' · with ' + withList.join(', ');
    if (backList.length) shTxt += ' · backed by ' + backList.join(', ');
    var sh = lnLine('ln-share', shTxt);
    sh.setAttribute('data-ln-share', wallet.id);
    card.appendChild(sh);
  }
  var funder = ch.funder === 'self' ? (shared ? 'funded by ' + shares.length + ' accounts' : 'funded by you') : ch.funder === 'peer' ? 'funded by the peer' : 'funded by both';
  card.appendChild(lnLine(null, 'Opened ' + fmtDateDmy(ch.openedAt) + ' · ' + funder));
  var cur = lightningChannelCurrentIds(ch);
  var idBits = [];
  if (cur.fundingTxid) idBits.push('Funding ' + lnShortHash(cur.fundingTxid) + (lnPresent(cur.fundingVout) ? ':' + cur.fundingVout : ''));
  if (cur.scid) idBits.push('ID ' + cur.scid);
  if (idBits.length) {
    var ids = lnLine('ln-ids', idBits.join(' · '));
    ids.title = [cur.fundingTxid ? cur.fundingTxid + (lnPresent(cur.fundingVout) ? ':' + cur.fundingVout : '') : '', cur.scid || ''].filter(Boolean).join('\n');
    card.appendChild(ids);
  }
  var splices = Array.isArray(ch.splices) ? ch.splices : [];
  if (splices.length) {
    var nIn = splices.filter(function (x) { return x.direction === 'in'; }).length;
    card.appendChild(lnLine(null, splices.length + (splices.length === 1 ? ' splice' : ' splices') +
      ' (' + nIn + ' in, ' + (splices.length - nIn) + ' out) · last ' + fmtDateDmy(splices[splices.length - 1].at)));
  }
  if (ch.close) {
    var f = lightningChannelFlows(st, shared ? wallet : null, ch);
    var how = ch.close.kind === 'force' ? 'force-closed' : 'closed cooperatively';
    var by = ch.close.by === 'self' ? 'by you' : 'by the peer';
    var txt = 'Closed ' + fmtDateDmy(ch.close.at) + ' · ' + how + ' ' + by;
    if (f.closeLeft > 0n || f.closeArrived > 0n) {
      var cost = f.closeLeft - f.closeArrived;
      txt += ' · ' + lnSatsOf(f.closeArrived) + (status === 'closing' ? ' coming back' : ' came back') + (shared ? ' to this account' : '') +
        (cost > 0n ? ', cost ' + lnSatsOf(cost) : cost < 0n ? ', gained ' + lnSatsOf(-cost) : '');
    }
    card.appendChild(lnLine(null, txt));
    if (status === 'closing') card.appendChild(lnLine('ln-locked', 'Funds unlock on ' + fmtDateDmy(ch.close.availableAt)));
  }
  if (ch.note) card.appendChild(lnLine('debt-position-notes', ch.note));
  return card;
}
