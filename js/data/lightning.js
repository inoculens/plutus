'use strict';
// Lightning wallets and channels.
//
// A Lightning wallet is an ordinary BTC account (prices, cost basis, totals
// and net worth treat it like any other) that carries `lightning`:
//   { parentId, channels: [...], custodial?: true, archivedAt?: 'YYYY-MM-DD' }
// `parentId` names the on-chain BTC account it belongs to: the wallet shows
// inside that account and folds into its figures instead of having a home
// card of its own. Amounts in it run on the msat grid (js/data/quantities.js)
// and are shown in sats.
//
// One wallet holds any number of channels; payments never belong to a
// channel (multi-path payments, rebalancing and splicing make that
// unknowable). A channel entry keeps identity and lifecycle only:
//   { id, funder: 'self'|'peer'|'dual', openedAt, peer?, node?, fundingTxid?,
//     fundingVout?, scid?, peerAmount?, note?,
//     splices?: [{ id, at, direction: 'in'|'out', fundingTxid?, fundingVout?, scid? }],
//     close?: { at, kind: 'coop'|'force', by: 'self'|'peer', availableAt?, txid? } }
// Money moves are ordinary records (transfers, expenses, income) linked to
// the channel with `record.channel = { walletId, channelId, action, spliceId? }`.
// A channel is identified by its funding outpoint (txid + output index) and
// its short channel id (block x tx x output); after a splice it gets new
// ones, and every id it ever had stays taken.
// A custodial / channel-less wallet (`custodial: true`) is created without a
// channel and funded with plain transfers; it never closes on its own.
//
// Shared channels: Plutus accounts are bookkeeping, not physical wallets, so
// one physical channel can be funded by several accounts. The channel entry
// lives in one wallet (its host); every other wallet that owns a share takes
// part through the records linked to the channel (`record.channel.walletId`
// names the wallet the record moves). Each funding account's share lands in
// that account's own wallet, so its cost basis, P&L and spendable balance
// stay with it. `node` is an optional free-text label naming the physical
// node a channel runs on (defaults and grouping only).
//
// Routing income and rebalancing fees earned / paid by a node are ordinary
// income / expense records in the wallets that own it, tied together by
// `record.lnGroup = { id, kind: 'routing'|'rebalance', node, from?, to? }`.

var LN_PEER_MAX = 120;
var LN_NOTE_MAX = 280;
var LN_NODE_MAX = 80;
var LN_MAX_LINES = 20;
var LN_GROUP_KINDS = ['routing', 'rebalance'];
var LN_MAX_CHANNELS = 500;
var LN_MAX_SPLICES = 200;
var LN_FUNDERS = ['self', 'peer', 'dual'];
var LN_CLOSE_KINDS = ['coop', 'force'];
var LN_CLOSERS = ['self', 'peer'];
// Record links: what a record does for its channel.
//   open / splice-in: a transfer into the wallet
//   splice-out: a transfer out of the wallet, or an expense (paid out)
//   close: a transfer out of the wallet, or an expense when nothing came back
//   close-surplus: income where a close returned more than the channel held
//   fee: an expense in the wallet (liquidity / LSP fee, amounts held back)
var LN_ACTIONS = ['open', 'splice-in', 'splice-out', 'close', 'close-surplus', 'fee'];

function isLightningTxid(v) {
  return typeof v === 'string' && /^[0-9a-fA-F]{64}$/.test(v.trim());
}
// Short channel id: block x transaction index x output ("834567x1234x1").
function isLightningScid(v) {
  if (typeof v !== 'string') return false;
  var m = /^(\d{1,8})x(\d{1,6})x(\d{1,5})$/.exec(v.trim());
  return !!m && Number(m[1]) <= 16777215 && Number(m[2]) <= 16777215 && Number(m[3]) <= 65535;
}
function isLightningVout(v) {
  return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 0 && v <= 65535;
}
function lnPresent(v) {
  return v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '');
}
function lnOptText(v, max) {
  return !lnPresent(v) || (typeof v === 'string' && v.trim().length <= max);
}
// A funding outpoint is the txid, plus the output index when known.
function lnIdsValid(o) {
  if (lnPresent(o.fundingTxid) && !isLightningTxid(o.fundingTxid)) return false;
  if (lnPresent(o.fundingVout) && !isLightningVout(o.fundingVout)) return false;
  if (lnPresent(o.fundingVout) && !lnPresent(o.fundingTxid)) return false;
  if (lnPresent(o.scid) && !isLightningScid(o.scid)) return false;
  return true;
}

function isValidLightningSplice(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return false;
  if (typeof s.id !== 'string' || s.id.trim() === '' || s.id.length > 128) return false;
  if (!isValidDateStr(s.at)) return false;
  if (s.direction !== 'in' && s.direction !== 'out') return false;
  return lnIdsValid(s);
}

function isValidLightningClose(c, openedAt) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return false;
  if (!isValidDateStr(c.at) || c.at < openedAt) return false;
  if (LN_CLOSE_KINDS.indexOf(c.kind) === -1) return false;
  if (LN_CLOSERS.indexOf(c.by) === -1) return false;
  if (lnPresent(c.availableAt) && (!isValidDateStr(c.availableAt) || c.availableAt < c.at)) return false;
  if (lnPresent(c.availableAt) && c.kind !== 'force') return false;
  if (lnPresent(c.txid) && !isLightningTxid(c.txid)) return false;
  return true;
}

function isValidLightningChannel(ch) {
  if (!ch || typeof ch !== 'object' || Array.isArray(ch)) return false;
  if (typeof ch.id !== 'string' || ch.id.trim() === '' || ch.id.length > 128) return false;
  if (LN_FUNDERS.indexOf(ch.funder) === -1) return false;
  if (!isValidDateStr(ch.openedAt)) return false;
  if (!lnOptText(ch.peer, LN_PEER_MAX) || !lnOptText(ch.note, LN_NOTE_MAX) || !lnOptText(ch.node, LN_NODE_MAX)) return false;
  if (!lnIdsValid(ch)) return false;
  // Every channel is identifiable: a funding txid or a short channel id.
  if (!lnPresent(ch.fundingTxid) && !lnPresent(ch.scid)) return false;
  if (lnPresent(ch.peerAmount)) {
    var pa = Number(ch.peerAmount);
    if ((typeof ch.peerAmount !== 'number' && typeof ch.peerAmount !== 'string') || !isFinite(pa) || pa < 0 || qtyOffGrid(ch.peerAmount, 'BTC')) return false;
  }
  if (ch.splices !== undefined && ch.splices !== null) {
    if (!Array.isArray(ch.splices) || ch.splices.length > LN_MAX_SPLICES) return false;
    var prev = ch.openedAt;
    var sids = dict();
    for (var i = 0; i < ch.splices.length; i++) {
      var s = ch.splices[i];
      if (!isValidLightningSplice(s) || sids[s.id] || s.at < prev) return false;
      sids[s.id] = true;
      prev = s.at;
    }
  }
  if (ch.close !== undefined && ch.close !== null) {
    if (!isValidLightningClose(ch.close, ch.openedAt)) return false;
    var last = lightningChannelLastEventAt(ch);
    if (ch.close.at < last) return false;
  }
  // The same id twice inside one channel (an open and its own splice).
  if (lightningIdClash(lightningChannelIds(ch))) return false;
  return true;
}

// Date of the last open/splice event (the close may not precede it).
function lightningChannelLastEventAt(ch) {
  var at = ch.openedAt;
  (Array.isArray(ch.splices) ? ch.splices : []).forEach(function (s) { if (s && s.at > at) at = s.at; });
  return at;
}

// Every identity a channel ever had: ['op:<txid>:<vout>', 'tx:<txid>', 'scid:<id>'].
// A txid without its output index matches any output of that txid, so a
// batch open (one tx, several channels) needs the output index on each.
function lightningChannelIds(ch) {
  var out = [];
  function add(o) {
    if (!o) return;
    if (lnPresent(o.fundingTxid)) {
      var tx = String(o.fundingTxid).trim().toLowerCase();
      out.push(lnPresent(o.fundingVout) ? 'op:' + tx + ':' + o.fundingVout : 'tx:' + tx);
    }
    if (lnPresent(o.scid)) out.push('scid:' + String(o.scid).trim());
  }
  if (!ch) return out;
  add(ch);
  (Array.isArray(ch.splices) ? ch.splices : []).forEach(add);
  return out;
}

// True when two ids in the list name the same channel: an equal id, or a
// bare txid next to an outpoint of that txid.
function lightningIdsOverlap(a, b) {
  if (a === b) return true;
  function txOf(k) { return k.indexOf('op:') === 0 ? k.slice(3, 67) : (k.indexOf('tx:') === 0 ? k.slice(3) : null); }
  var ta = txOf(a), tb = txOf(b);
  if (ta === null || tb === null || ta !== tb) return false;
  return a.indexOf('tx:') === 0 || b.indexOf('tx:') === 0;
}
function lightningIdClash(ids) {
  for (var i = 0; i < ids.length; i++) {
    for (var j = i + 1; j < ids.length; j++) if (lightningIdsOverlap(ids[i], ids[j])) return true;
  }
  return false;
}

// The `lightning` block of an account, validated against the account list:
// BTC only, the parent is another existing on-chain BTC account, never part
// of an account group, channels well-formed with unique ids.
function isValidLightningBlock(a, accounts) {
  if (!a || !a.lightning || typeof a.lightning !== 'object' || Array.isArray(a.lightning)) return false;
  var l = a.lightning;
  if (String(a.ticker || '').trim().toUpperCase() !== 'BTC') return false;
  if (a.kind !== undefined && a.kind !== null && String(a.kind).trim().toLowerCase() !== 'crypto') return false;
  if (typeof l.parentId !== 'string' || l.parentId === '' || l.parentId === a.id) return false;
  var parent = null;
  (accounts || []).forEach(function (x) { if (x && x.id === l.parentId) parent = x; });
  if (!parent) return false;
  if (parent.lightning) return false; // wallets never nest
  if (String(parent.ticker || '').trim().toUpperCase() !== 'BTC') return false;
  if (parent.kind !== undefined && parent.kind !== null && String(parent.kind).trim().toLowerCase() !== 'crypto') return false;
  if (lnPresent(a.groupId)) return false;
  if (l.custodial !== undefined && l.custodial !== true) return false;
  if (lnPresent(l.archivedAt) && !isValidDateStr(l.archivedAt)) return false;
  if (l.channels !== undefined && l.channels !== null) {
    if (!Array.isArray(l.channels) || l.channels.length > LN_MAX_CHANNELS) return false;
    var seen = dict();
    var ids = [];
    for (var i = 0; i < l.channels.length; i++) {
      var ch = l.channels[i];
      if (!isValidLightningChannel(ch) || seen[ch.id]) return false;
      seen[ch.id] = true;
      ids = ids.concat(lightningChannelIds(ch));
    }
    if (lightningIdClash(ids)) return false;
  }
  return true;
}

function normalizeLightningIds(o, out) {
  if (lnPresent(o.fundingTxid)) out.fundingTxid = String(o.fundingTxid).trim().toLowerCase();
  if (lnPresent(o.fundingVout)) out.fundingVout = o.fundingVout;
  if (lnPresent(o.scid)) out.scid = String(o.scid).trim();
  return out;
}

function normalizeLightningChannel(ch) {
  var out = { id: ch.id, funder: ch.funder, openedAt: ch.openedAt };
  if (lnPresent(ch.peer)) out.peer = String(ch.peer).trim();
  if (lnPresent(ch.node)) out.node = String(ch.node).trim();
  normalizeLightningIds(ch, out);
  if (lnPresent(ch.peerAmount) && Number(ch.peerAmount) > 0) out.peerAmount = ch.peerAmount;
  if (lnPresent(ch.note)) out.note = String(ch.note).trim();
  if (Array.isArray(ch.splices) && ch.splices.length) {
    out.splices = ch.splices.map(function (s) {
      return normalizeLightningIds(s, { id: s.id, at: s.at, direction: s.direction });
    });
  }
  if (ch.close) {
    var c = { at: ch.close.at, kind: ch.close.kind, by: ch.close.by };
    if (lnPresent(ch.close.availableAt)) c.availableAt = ch.close.availableAt;
    if (lnPresent(ch.close.txid)) c.txid = String(ch.close.txid).trim().toLowerCase();
    out.close = c;
  }
  return out;
}

function normalizeLightningBlock(l) {
  var out = { parentId: l.parentId, channels: [] };
  if (l.custodial === true) out.custodial = true;
  if (lnPresent(l.archivedAt)) out.archivedAt = l.archivedAt;
  if (Array.isArray(l.channels)) out.channels = l.channels.map(normalizeLightningChannel);
  return out;
}

// A record's channel link: { walletId, channelId, action, spliceId? }.
function isValidChannelLink(c) {
  if (c === undefined || c === null) return true;
  if (typeof c !== 'object' || Array.isArray(c)) return false;
  if (!isValidAccountId(c.walletId)) return false;
  if (typeof c.channelId !== 'string' || c.channelId.trim() === '' || c.channelId.length > 128) return false;
  if (LN_ACTIONS.indexOf(c.action) === -1) return false;
  var needsSplice = c.action === 'splice-in' || c.action === 'splice-out';
  if (needsSplice !== lnPresent(c.spliceId)) return false;
  if (lnPresent(c.spliceId) && (typeof c.spliceId !== 'string' || c.spliceId.length > 128)) return false;
  return true;
}

// A record's node-group tag (routing income / rebalancing fee shares):
// { id, kind, node, from?, to? }. Routing shares are income, rebalancing
// shares expenses; `node` may be empty (channels without a node label).
function isValidLnGroup(g, type) {
  if (g === undefined || g === null) return true;
  if (typeof g !== 'object' || Array.isArray(g)) return false;
  if (typeof g.id !== 'string' || g.id.trim() === '' || g.id.length > 128) return false;
  if (LN_GROUP_KINDS.indexOf(g.kind) === -1) return false;
  if (type !== undefined && type !== (g.kind === 'routing' ? 'income' : 'expense')) return false;
  if (g.node !== undefined && g.node !== null && (typeof g.node !== 'string' || g.node.trim().length > LN_NODE_MAX)) return false;
  if (lnPresent(g.from) && !isValidDateStr(g.from)) return false;
  if (lnPresent(g.to) && !isValidDateStr(g.to)) return false;
  if (lnPresent(g.from) && lnPresent(g.to) && g.from > g.to) return false;
  return true;
}

// --- Lookups (state-level, read-only) ---

function lightningWalletsOf(st, parentId) {
  if (!st || !parentId) return [];
  return (st.accounts || []).filter(function (a) {
    return !!a && a.lightning && a.lightning.parentId === parentId && isLightningAccount(a);
  });
}

// The on-chain parent of a Lightning wallet, or null.
function lightningParentOf(st, walletId) {
  var w = accountById(st, walletId);
  if (!w || !isLightningAccount(w)) return null;
  var p = accountById(st, w.lightning.parentId);
  return (p && !p.lightning) ? p : null;
}

function lightningChannels(wallet) {
  return (wallet && wallet.lightning && Array.isArray(wallet.lightning.channels)) ? wallet.lightning.channels : [];
}

function lightningChannelById(wallet, channelId) {
  var list = lightningChannels(wallet);
  for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === channelId) return list[i];
  return null;
}

// Every channel of every wallet: [{ wallet, channel }].
function lightningAllChannels(st) {
  var out = [];
  (st && st.accounts || []).forEach(function (a) {
    if (!isLightningAccount(a)) return;
    lightningChannels(a).forEach(function (ch) { out.push({ wallet: a, channel: ch }); });
  });
  return out;
}

// The channel (anywhere) already holding one of `ids`, or null. `exceptId`
// skips the channel being edited.
function lightningIdOwner(st, ids, exceptId) {
  var all = lightningAllChannels(st);
  for (var i = 0; i < all.length; i++) {
    var ch = all[i].channel;
    if (exceptId && ch.id === exceptId) continue;
    var have = lightningChannelIds(ch);
    for (var a = 0; a < ids.length; a++) {
      for (var b = 0; b < have.length; b++) if (lightningIdsOverlap(ids[a], have[b])) return all[i];
    }
  }
  return null;
}

// Status as of `asOf` (YYYY-MM-DD, default today): 'open', 'closing' (force
// close with funds still time-locked) or 'closed'.
function lightningChannelStatus(ch, asOf) {
  if (!ch || !ch.close) return 'open';
  var day = asOf || todayStr();
  if (ch.close.kind === 'force' && lnPresent(ch.close.availableAt) && ch.close.availableAt > day) return 'closing';
  return 'closed';
}

// Current identity (after the last splice that set one).
function lightningChannelCurrentIds(ch) {
  var cur = { fundingTxid: ch.fundingTxid, fundingVout: ch.fundingVout, scid: ch.scid };
  (Array.isArray(ch.splices) ? ch.splices : []).forEach(function (s) {
    if (lnPresent(s.fundingTxid)) { cur.fundingTxid = s.fundingTxid; cur.fundingVout = s.fundingVout; cur.scid = undefined; }
    if (lnPresent(s.scid)) cur.scid = s.scid;
  });
  return cur;
}

// Records linked to a channel (all wallets' channels share one id space).
function lightningChannelRecords(trades, channelId) {
  return (trades || []).filter(function (t) { return t && t.channel && t.channel.channelId === channelId; });
}

// Channels a wallet takes part in: its own (hosted) channels plus the
// channels hosted elsewhere that hold a share of it (records linked to them
// move this wallet). [{ host, channel, since }] — `since` is the first day
// the wallet takes part (the open for a host, its first linked record for
// a member).
function lightningWalletChannels(st, wallet) {
  if (!isLightningAccount(wallet)) return [];
  var out = lightningChannels(wallet).map(function (ch) { return { host: wallet, channel: ch, since: ch.openedAt }; });
  if (!st) return out;
  var own = dict();
  out.forEach(function (e) { own[e.channel.id] = true; });
  var since = dict();
  var order = [];
  (st.trades || []).forEach(function (t) {
    if (!t || !t.channel || t.channel.walletId !== wallet.id || own[t.channel.channelId]) return;
    var id = t.channel.channelId;
    if (since[id] === undefined) { since[id] = t.date; order.push(id); } else if (t.date < since[id]) since[id] = t.date;
  });
  if (!order.length) return out;
  var hosts = lightningChannelIndex(st);
  order.forEach(function (id) {
    var e = hosts[id];
    if (e) out.push({ host: e.wallet, channel: e.channel, since: since[id] });
  });
  return out;
}

// channelId -> { wallet (host), channel } for every channel.
function lightningChannelIndex(st) {
  var idx = dict();
  lightningAllChannels(st).forEach(function (e) { idx[e.channel.id] = e; });
  return idx;
}

// Wallets owning a share of a channel: its host first, then every other
// wallet a record of the channel moves (first appearance order).
function lightningChannelWalletIds(st, hostId, channelId) {
  var out = hostId ? [hostId] : [];
  var seen = dict();
  if (hostId) seen[hostId] = true;
  (st && st.trades || []).forEach(function (t) {
    if (!t || !t.channel || t.channel.channelId !== channelId) return;
    var w = t.channel.walletId;
    if (seen[w]) return;
    if (!isLightningAccount(accountById(st, w))) return;
    seen[w] = true;
    out.push(w);
  });
  return out;
}

// Wallet status: 'archived', 'closed' (channel wallet whose channels are all
// closed), or 'active'. Custodial wallets never close on their own. With
// `st`, channels shared with other wallets count too.
function lightningWalletStatus(wallet, asOf, st) {
  if (!isLightningAccount(wallet)) return null;
  if (lnPresent(wallet.lightning.archivedAt)) return 'archived';
  if (wallet.lightning.custodial) return 'active';
  var chs = lightningWalletChannels(st, wallet);
  if (!chs.length) return 'active';
  for (var i = 0; i < chs.length; i++) if (lightningChannelStatus(chs[i].channel, asOf) !== 'closed') return 'active';
  return 'closed';
}

// An archived wallet takes nothing new until it is restored: its page offers
// no add button (js/ui).
function isArchivedLightningWallet(account) {
  return lightningWalletStatus(account) === 'archived';
}

// The last day records may be dated in a wallet (closed/archived wallets
// accept nothing after it), or null when it is open.
function lightningWalletEndDate(wallet, st) {
  if (!isLightningAccount(wallet)) return null;
  if (lnPresent(wallet.lightning.archivedAt)) return wallet.lightning.archivedAt;
  if (wallet.lightning.custodial) return null;
  var chs = lightningWalletChannels(st, wallet);
  if (!chs.length) return null;
  var end = null;
  for (var i = 0; i < chs.length; i++) {
    var c = chs[i].channel;
    if (!c.close) return null;
    if (end === null || c.close.at > end) end = c.close.at;
  }
  return end;
}

// The first day records may be dated in a wallet: when it first took part
// in a channel, or null (custodial wallets and wallets without channels).
function lightningWalletStartDate(wallet, st) {
  if (wallet && wallet.lightning && wallet.lightning.custodial) return null;
  var start = null;
  lightningWalletChannels(st, wallet).forEach(function (e) { if (start === null || e.since < start) start = e.since; });
  return start;
}

// Distinct node labels of all channels ('' = channels without a label),
// most used first.
function lightningNodes(st) {
  var count = dict();
  var order = [];
  lightningAllChannels(st).forEach(function (e) {
    var n = lnPresent(e.channel.node) ? String(e.channel.node).trim() : '';
    if (count[n] === undefined) { count[n] = 0; order.push(n); }
    count[n]++;
  });
  return order.sort(function (a, b) { return count[b] - count[a]; });
}

function lightningNodeOf(ch) {
  return ch && lnPresent(ch.node) ? String(ch.node).trim() : '';
}

// Accounts whose figures fold into `acc` in its own view and its home card:
// its Lightning wallets (and nothing for a wallet itself).
function lightningFoldIds(st, acc) {
  if (!acc || acc.lightning) return [];
  return lightningWalletsOf(st, acc.id).map(function (w) { return w.id; });
}

// Home folding: accounts that never get a card of their own (group members
// fold into their main, Lightning wallets into their on-chain parent).
function isFoldedAway(st, id) {
  return !!groupMainOf(st, id) || !!lightningParentOf(st, id);
}

// Everything whose figures fold into `id` on home and in totals scoped to
// it: its group members, plus the Lightning wallets of it and of each member.
function foldMembers(st, id) {
  var out = groupMembers(st, id).slice();
  var owners = [accountById(st, id)].concat(out);
  owners.forEach(function (o) {
    if (o) lightningWalletsOf(st, o.id).forEach(function (w) { out.push(w); });
  });
  return out;
}
