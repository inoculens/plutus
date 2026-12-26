'use strict';
// Lightning channel bookkeeping: what Open / Splice / Close records do to the
// state, and the guardrails around them. Pure state functions (no DOM): each
// operation mutates the given state (a loadState() copy) and returns
// { error } or { walletId, channelId, records: [new record ids] }. On an
// error the caller simply does not save the copy.
//
// Amounts come in as sats text (msat allowed where Lightning-side) and are
// stored as BTC on the msat grid. Money moves are ordinary records:
//   Open (self / dual funded): a transfer from an on-chain BTC account into
//     the wallet: sent = contribution + on-chain fee, the fee is the
//     transfer's network fee, so cost basis moves with the coins.
//   Fees taken in Lightning at open (liquidity / LSP fees, amounts held
//     back): an expense in the wallet.
//   Splice in: a transfer from an on-chain account into the wallet.
//   Splice out: a transfer from the wallet to an on-chain account, or to an
//     outside recipient (a payment).
//   Close: a transfer from the wallet to an on-chain account. What left
//     Lightning minus what arrived on-chain is the close cost (closing fee,
//     the trimmed msat, anchors, in-flight payments): the network fee of
//     the transfer. Nothing arrived: an expense (lost). More arrived than
//     the channel held (a penalty claimed from a cheating peer): the surplus
//     is income in the destination account.

var LN_SEED_QTY = '1000000000';

function lnUnits(raw) {
  return (raw === undefined || raw === null) ? '' : String(raw).trim();
}

// Sats text -> msat BigInt (null for garbage). Empty is 0 when `optional`.
function lnSatsMsat(raw, optional) {
  var s = lnUnits(raw);
  if (s === '') return optional ? 0n : null;
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  if (satsOverPrecise(s)) return null;
  return exactScaledOf(s, 3);
}

function lnBtc(msat) {
  return exactNumOrStr(msat, LIGHTNING_DECIMALS);
}

function lnMain(st) {
  return String((st && st.settings && st.settings.mainCurrency) || 'EUR').toUpperCase();
}

function lnBaseRecord(st, type, accountId, date, note) {
  var main = lnMain(st);
  var r = {
    id: uid(),
    type: type,
    symbol: 'BTC',
    total: 0,
    currency: main,
    date: date,
    fee: 0,
    feeCurrency: main,
    note: note || '',
    fxLock: { pair: main + '/' + main, rate: 1, source: '1:1', interpolated: false },
    accountId: accountId,
    createdAt: new Date().toISOString()
  };
  return r;
}

function lnTransfer(st, fromId, toId, sentMsat, feeMsat, date, note, link, txid, label) {
  var r = lnBaseRecord(st, 'transfer', fromId, date, note);
  r.qty = lnBtc(sentMsat);
  r.networkFee = lnBtc(feeMsat);
  var out = { qty: lnBtc(sentMsat - feeMsat) };
  if (toId) out.toAccountId = toId;
  else out.label = String(label || 'Payment').slice(0, 80);
  r.outputs = [out];
  if (txid) r.txid = txid;
  r.channel = link;
  return r;
}

function lnExpense(st, accountId, msat, date, note, link) {
  var r = lnBaseRecord(st, 'expense', accountId, date, note);
  r.qty = lnBtc(msat);
  r.channel = link;
  return r;
}

function lnIncome(st, accountId, msat, date, note, link) {
  var r = lnBaseRecord(st, 'income', accountId, date, note);
  r.qty = lnBtc(msat);
  r.channel = link;
  return r;
}

// Splits `total` (msat BigInt) in proportion to `weights` (BigInts >= 0),
// in steps of `unit` msat (1000n: whole sats, for on-chain amounts; 1n:
// msat, for Lightning amounts). Each part is rounded down to the unit and
// whatever is left goes to the largest weight (the first of equal ones), so
// the parts always add up to the total exactly. All-zero weights split
// evenly. A total that is not a multiple of the unit leaves its sub-unit
// part with the largest weight too.
function lightningSplit(total, weights, unit) {
  var n = (weights || []).length;
  if (!n) return [];
  var u = unit && unit > 0n ? unit : 1n;
  var tot = total > 0n ? total : 0n;
  var w = weights.map(function (x) { return (typeof x === 'bigint' && x > 0n) ? x : 0n; });
  var sum = w.reduce(function (a, b) { return a + b; }, 0n);
  if (sum === 0n) { w = w.map(function () { return 1n; }); sum = BigInt(n); }
  var big = 0;
  for (var i = 1; i < n; i++) if (w[i] > w[big]) big = i;
  var parts = w.map(function (x) { return ((tot * x / sum) / u) * u; });
  var used = parts.reduce(function (a, b) { return a + b; }, 0n);
  parts[big] += tot - used;
  return parts;
}

// Exact BTC deltas of one record per account (msat BigInt), without the
// engines' clamping: every source is seeded with a huge balance first, so
// the walk shows what the record itself moves.
function lightningTradeDeltas(t, ownedOnly) {
  var out = new Map();
  if (!t || ledgerSym(t) !== 'BTC' || typeof t.accountId !== 'string' || t.accountId === '') return out;
  // Third-party custody moves the wallet balance by its principal (and a
  // handover by its owner-paid fee too). The principal is never the
  // owner's to spend: ownedOnly leaves it out (what can be sent).
  if (t.type === 'custody-in' || t.type === 'custody-out') {
    var cq = exactScaledOf(t.qty, LIGHTNING_DECIMALS);
    if (cq === null || cq <= 0n) return out;
    var cf = t.type === 'custody-out' ? exactScaledOf(t.networkFee || 0, LIGHTNING_DECIMALS) : 0n;
    if (cf === null || cf < 0n) cf = 0n;
    var cd = ownedOnly ? -cf : (t.type === 'custody-in' ? cq : -(cq + cf));
    if (cd !== 0n) out.set(t.accountId, cd);
    return out;
  }
  var srcIds = t.type === 'transfer' ? transferSourceIds(t) : [t.accountId];
  if (!srcIds.length) srcIds = [t.accountId];
  var seeds = srcIds.map(function (id) {
    return { type: 'buy', symbol: 'BTC', date: '0000-01-01', qty: LN_SEED_QTY, accountId: id };
  });
  var seedSc = exactScaledOf(LN_SEED_QTY, LIGHTNING_DECIMALS);
  var walk = exactQtyHeldMap(seeds.concat([t]));
  walk.db.forEach(function (sc, key) {
    var parts = String(key).split('\u0001');
    if (parts[1] !== 'BTC') return;
    var d = sc - (srcIds.indexOf(parts[0]) !== -1 ? seedSc : 0n);
    if (d !== 0n) out.set(parts[0], d);
  });
  return out;
}

function lnTouches(t, ids) {
  if (!t) return false;
  if (ids[t.accountId]) return true;
  if (t.type !== 'transfer') return false;
  var all = transferSourceIds(t).concat(transferDestIds(t));
  for (var i = 0; i < all.length; i++) if (ids[all[i]]) return true;
  return false;
}

// First point where one of `accountIds` would hold less than nothing (exact
// msat walk, date order, store order within a date), or null.
// { trade, accountId, available (msat), needed (msat) }
function lightningExactShortfall(trades, accountIds) {
  var ids = dict();
  (accountIds || []).forEach(function (id) { if (id) ids[id] = true; });
  var list = ledgerSortByDate((trades || []).filter(function (t) {
    return t && ledgerSym(t) === 'BTC' && lnTouches(t, ids);
  }));
  var bal = new Map();
  for (var i = 0; i < list.length; i++) {
    var deltas = lightningTradeDeltas(list[i]);
    var hit = null;
    deltas.forEach(function (d, acc) {
      if (hit || !ids[acc]) return;
      var have = bal.get(acc) || 0n;
      var next = have + d;
      if (next < 0n) hit = { trade: list[i], accountId: acc, available: have, needed: -d };
      bal.set(acc, next);
    });
    if (hit) return hit;
  }
  return null;
}

// What an account can still send on `date` without going below nothing on
// that day or on any later one (msat): its lowest balance from the end of
// `date` onward. `skip(t)` leaves records out (an event being edited).
function lightningAvailableAt(trades, accountId, date, skip) {
  var ids = dict();
  ids[accountId] = true;
  var list = ledgerSortByDate((trades || []).filter(function (t) {
    return t && ledgerSym(t) === 'BTC' && lnTouches(t, ids) && !(skip && skip(t));
  }));
  var bal = 0n;
  var low = null;
  for (var i = 0; i < list.length; i++) {
    var t = list[i];
    if (date && String(t.date || '') > date && low === null) low = bal;
    bal += lightningTradeDeltas(t, true).get(accountId) || 0n;
    if (low !== null && bal < low) low = bal;
  }
  if (low === null || bal < low) low = bal;
  return low > 0n ? low : 0n;
}

// Exact BTC held by an account at the end of `date` (inclusive), msat.
function lightningBalanceAt(trades, accountId, date) {
  var ids = dict();
  ids[accountId] = true;
  var total = 0n;
  (trades || []).forEach(function (t) {
    if (!t || ledgerSym(t) !== 'BTC' || !lnTouches(t, ids)) return;
    if (date && String(t.date || '') > date) return;
    var d = lightningTradeDeltas(t).get(accountId);
    if (d) total += d;
  });
  return total;
}

function lnAccName(st, id) {
  var a = accountById(st, id);
  return a ? String(a.name) : 'the account';
}

function lnShortfallError(st, hit) {
  if (!hit) return null;
  var isLn = isLightningAccount(accountById(st, hit.accountId));
  var amt = function (m) { return isLn ? fmtSats(lnBtc(m)) : fmtQty(lnBtc(m), 'BTC') + ' BTC'; };
  return 'Not enough in ' + lnAccName(st, hit.accountId) + ' on ' + fmtDateDmy(hit.trade.date) +
    ': needs ' + amt(hit.needed) + ', but only ' + amt(hit.available) + ' would be available.';
}

// Whole-state guardrails after an operation touching `accountIds`.
function lightningCheck(st, accountIds, newRecords) {
  var trades = st.trades || [];
  // On-chain BTC accounts only ever move whole satoshis.
  var recs = newRecords || [];
  for (var r = 0; r < recs.length; r++) {
    var bad = null;
    lightningTradeDeltas(recs[r]).forEach(function (d, acc) {
      if (bad) return;
      var a = accountById(st, acc);
      if (a && !isLightningAccount(a) && d % 1000n !== 0n) bad = a;
    });
    if (bad) return bad.name + ' is on-chain: it can only send or receive whole sats.';
  }
  var seenWallets = dict();
  for (var i = 0; i < (accountIds || []).length; i++) {
    var w = accountById(st, accountIds[i]);
    if (!w || !isLightningAccount(w) || seenWallets[w.id]) continue;
    seenWallets[w.id] = true;
    var chs = lightningChannels(w);
    for (var c = 0; c < chs.length; c++) {
      var other = lightningIdOwner(st, lightningChannelIds(chs[c]), chs[c].id);
      if (other) return 'That channel id is already used by a channel in ' + other.wallet.name + '.';
    }
    if (!isValidLightningBlock(w, st.accounts)) return 'These channel details do not fit together — check the dates and ids.';
    // Records in a channel wallet stay inside its lifetime.
    var start = lightningWalletStartDate(w, st);
    var end = lightningWalletEndDate(w, st);
    var one = dict();
    one[w.id] = true;
    for (var k = 0; k < trades.length; k++) {
      var t = trades[k];
      if (!t || !lnTouches(t, one)) continue;
      if (start && t.date < start) return w.name + ' has a record on ' + fmtDateDmy(t.date) + ', before its first channel opened.';
      if (end && t.date > end) {
        return w.name + ' has a record on ' + fmtDateDmy(t.date) + (isArchivedLightningWallet(w)
          ? ', after it was archived on ' + fmtDateDmy(end) + '. Restore the wallet to add newer records.'
          : ', after its last channel closed.');
      }
    }
  }
  var hit = lightningExactShortfall(trades, accountIds);
  // Older data the engines already clamp (an oversell recorded long ago)
  // must not block unrelated saves: only a shortfall this change brings in
  // counts.
  if (hit && lnBaselineTrades && lightningExactShortfall(lnBaselineTrades, accountIds)) return null;
  return lnShortfallError(st, hit);
}

// The trades as they were before the running operation (set by lnAtomic and
// lightningChangeError), for the pre-existing-shortfall rule above.
var lnBaselineTrades = null;

function lnValidDate(d) {
  return isValidDateStr(d) && !isFutureEverywhereDateStr(d);
}

function lnIdsFrom(input) {
  var o = {};
  var tx = lnUnits(input.fundingTxid).toLowerCase();
  if (tx) o.fundingTxid = tx;
  var vo = lnUnits(input.fundingVout);
  if (vo !== '') o.fundingVout = /^\d+$/.test(vo) ? Number(vo) : NaN;
  var sc = lnUnits(input.scid);
  if (sc) o.scid = sc;
  return o;
}

function lnIdsError(o, required) {
  if (o.fundingTxid !== undefined && !isLightningTxid(o.fundingTxid)) return 'A transaction id is 64 hexadecimal characters.';
  if (o.fundingVout !== undefined && !isLightningVout(o.fundingVout)) return 'The output index is a whole number (0, 1, 2…).';
  if (o.fundingVout !== undefined && o.fundingTxid === undefined) return 'An output index needs its funding transaction id.';
  if (o.scid !== undefined && !isLightningScid(o.scid)) return 'A channel id looks like 834567x1234x1 (block x transaction x output).';
  if (required && o.fundingTxid === undefined && o.scid === undefined) return 'Enter the funding transaction id or the channel id, so the channel can be recognized when it closes.';
  return null;
}

// Removes the matching linked records; returns the store index of the first
// one (where an edit puts its replacements, so same-day order is kept), or
// -1 when none matched.
function lnRemoveRecords(st, pred) {
  var pos = -1;
  var kept = [];
  (st.trades || []).forEach(function (t) {
    if (t && t.channel && pred(t.channel, t)) { if (pos === -1) pos = kept.length; return; }
    kept.push(t);
  });
  st.trades = kept;
  return pos;
}

function lnInsertRecords(st, made, pos) {
  if (pos < 0 || pos > st.trades.length) { made.forEach(function (r) { st.trades.push(r); }); return; }
  Array.prototype.splice.apply(st.trades, [pos, 0].concat(made));
}

function lnUniqueWalletName(st, parentId, wanted) {
  var base = String(wanted || '').trim() || 'Lightning';
  var names = dict();
  (st.accounts || []).forEach(function (a) { if (a) names[String(a.name).toLowerCase()] = true; });
  if (!names[base.toLowerCase()]) return base;
  for (var n = 2; n < 1000; n++) if (!names[(base + ' ' + n).toLowerCase()]) return base + ' ' + n;
  return base + ' ' + uid();
}

// Name for a wallet created without one: "Lightning", or "<account>
// Lightning" once a "Lightning" exists (each funding account gets its own).
function lnDefaultWalletName(st, parent) {
  var taken = (st.accounts || []).some(function (a) { return a && String(a.name).toLowerCase() === 'lightning'; });
  return taken && parent ? String(parent.name).slice(0, 60) + ' Lightning' : 'Lightning';
}

// A new Lightning wallet under `parentId`. Returns the account or { error }.
function lightningCreateWallet(st, parentId, name, custodial) {
  var parent = accountById(st, parentId);
  if (!parent || isLightningAccount(parent) || String(parent.ticker).toUpperCase() !== 'BTC' || (parent.kind && parent.kind !== 'crypto')) {
    return { error: 'Lightning wallets belong to an on-chain BTC account.' };
  }
  var nm = lnUniqueWalletName(st, parentId, String(name || '').trim() || (custodial ? 'Lightning' : lnDefaultWalletName(st, parent)));
  if (nm.length > 80) return { error: 'Keep the wallet name under 80 characters.' };
  var w = { id: uid(), name: nm, ticker: 'BTC', kind: 'crypto', createdAt: new Date().toISOString(), lightning: { parentId: parentId, channels: [] } };
  if (custodial) w.lightning.custodial = true;
  if (parent.color) w.color = parent.color;
  st.accounts.push(w);
  return w;
}

function lnOnchainBtc(st, id) {
  var a = accountById(st, id);
  return (a && !isLightningAccount(a) && String(a.ticker).toUpperCase() === 'BTC' && (!a.kind || a.kind === 'crypto')) ? a : null;
}

// A wallet a channel share may live in: a Lightning wallet of your own node
// (not custodial, not archived). Returns the wallet or { error }.
function lnUsableWallet(st, id, forName) {
  var w = accountById(st, id);
  if (!w || !isLightningAccount(w)) return { error: 'Pick one of the Lightning wallets' + (forName ? ' of ' + forName : '') + '.' };
  if (lightningWalletStatus(w) === 'archived') return { error: w.name + ' is archived — restore it first.' };
  if (w.lightning.custodial) return { error: w.name + ' is custodial: channels belong in a wallet of your own node.' };
  return { wallet: w };
}

// The wallet a funding line lands in: the one picked, else the wallet of
// that account already holding a share of the channel, else (no new name
// given) the account's only wallet of its own node, else a new wallet
// under the account. Returns { wallet, created } or { error }.
function lnLineWallet(st, line, shareWalletIds) {
  if (line.walletId) {
    var u = lnUsableWallet(st, line.walletId, line.source.name);
    if (u.error) return u;
    return { wallet: u.wallet, created: false };
  }
  for (var i = 0; i < (shareWalletIds || []).length; i++) {
    var w = accountById(st, shareWalletIds[i]);
    if (w && isLightningAccount(w) && w.lightning.parentId === line.source.id && !w.lightning.custodial && lightningWalletStatus(w) !== 'archived') {
      return { wallet: w, created: false };
    }
  }
  if (!line.newWalletName) {
    var own = lightningWalletsOf(st, line.source.id).filter(function (x) {
      return !x.lightning.custodial && lightningWalletStatus(x) !== 'archived';
    });
    if (own.length === 1) return { wallet: own[0], created: false };
  }
  var made = lightningCreateWallet(st, line.source.id, line.newWalletName, false);
  if (made.error) return made;
  return { wallet: made, created: true };
}

// Funding lines (open, splice in): [{ accountId, walletId?, newWalletName?,
// amountSats, feeSats?, lnFeeSats? }] -> { lines } or { error }. Each line
// is an on-chain account funding its own part; an account funds once.
function lnParseFundingLines(st, raw) {
  if (!Array.isArray(raw) || !raw.length) return { error: 'Add the on-chain account that funded the channel.' };
  if (raw.length > LN_MAX_LINES) return { error: 'At most ' + LN_MAX_LINES + ' accounts per event.' };
  var seen = dict();
  var lines = [];
  for (var i = 0; i < raw.length; i++) {
    var r = raw[i] || {};
    var source = lnOnchainBtc(st, lnUnits(r.accountId));
    if (!source) return { error: 'Pick the on-chain BTC account each part came from.' };
    if (seen[source.id]) return { error: source.name + ' is listed twice — put its whole part on one line.' };
    seen[source.id] = true;
    var amount = lnSatsMsat(r.amountSats, false);
    var fee = lnSatsMsat(r.feeSats, true);
    var lnFee = lnSatsMsat(r.lnFeeSats, true);
    if (amount === null || fee === null || lnFee === null) return { error: 'Enter amounts in sats (up to 3 decimals for millisats).' };
    if (amount <= 0n) return { error: 'Enter how many sats ' + source.name + ' put in.' };
    if (amount % 1000n !== 0n || fee % 1000n !== 0n) return { error: 'On-chain amounts are whole sats.' };
    lines.push({ source: source, walletId: lnUnits(r.walletId), newWalletName: lnUnits(r.newWalletName), amount: amount, fee: fee, lnFee: lnFee });
  }
  return { lines: lines };
}

// Lightning amounts split in whole sats when the total is whole sats, in
// msat otherwise.
function lnUnitFor(total) {
  return total % 1000n === 0n ? 1000n : 1n;
}

// Fees over lines. mode 'manual': each line's own fee (the total is their
// sum); 'first': the whole fee on the first line (the account the event is
// recorded from); anything else: the total split by the lines' amounts.
function lnSpreadFee(lines, key, total, unit, mode) {
  if (mode === 'manual') return lines.reduce(function (a, l) { return a + l[key]; }, 0n);
  if (mode === 'first') {
    lines.forEach(function (l, i) { l[key] = i === 0 ? total : 0n; });
    return total;
  }
  var parts = lightningSplit(total, lines.map(function (l) { return l.amount; }), unit);
  lines.forEach(function (l, i) { l[key] = parts[i]; });
  return total;
}

// Removes wallets among `ids` left with nothing: no channel of their own,
// no record, not custodial (wallets a channel open created). Returns the
// removed ids.
function lnDropEmptyWallets(st, ids) {
  var gone = [];
  var seen = dict();
  (ids || []).forEach(function (id) {
    if (!id || seen[id]) return;
    seen[id] = true;
    var w = accountById(st, id);
    if (!w || !isLightningAccount(w) || w.lightning.custodial || lnPresent(w.lightning.archivedAt)) return;
    if (lightningChannels(w).length) return;
    var one = dict();
    one[id] = true;
    if ((st.trades || []).some(function (t) { return lnTouches(t, one); })) return;
    gone.push(id);
  });
  if (gone.length) st.accounts = st.accounts.filter(function (a) { return gone.indexOf(a.id) === -1; });
  return gone;
}

function lnUnion() {
  var out = [];
  var seen = dict();
  Array.prototype.forEach.call(arguments, function (list) {
    (list || []).forEach(function (id) { if (id && !seen[id]) { seen[id] = true; out.push(id); } });
  });
  return out;
}

// Open a channel (or, with input.channelId, change an existing open).
// input: { parentId (the account the record is made on), funder, date,
//   lines: [{ accountId, walletId? | newWalletName?, amountSats, feeSats?,
//   lnFeeSats? }], feeSplit: 'first'|'auto'|'manual', onchainFeeSats, lnFeeSats,
//   peerAmountSats, peer, node, fundingTxid, fundingVout, scid, note,
//   walletId? (peer-funded: the wallet it opens into), channelId? }
// Without `lines`, one line from sourceId (or parentId) with amountSats,
// walletId / newWalletName. Each funding account's part lands in its own
// wallet (the first line's wallet hosts the channel entry); the on-chain
// and Lightning fees split by the parts ('auto', the default here), go to
// the first line ('first') or follow each line's own fee ('manual').
function lnOpenChannelImpl(st, input) {
  input = input || {};
  var editing = !!input.channelId;
  if (LN_FUNDERS.indexOf(input.funder) === -1) return { error: 'Choose who funded the channel.' };
  if (!lnValidDate(input.date)) return { error: 'Enter a valid date (not in the future).' };
  var self = input.funder !== 'peer';
  var feeMode = input.feeSplit;
  var chainFee = lnSatsMsat(input.onchainFeeSats, true);
  var lnFee = lnSatsMsat(input.lnFeeSats, true);
  var peerAmt = lnSatsMsat(input.peerAmountSats, true);
  var legacyAmt = lnSatsMsat(input.amountSats, true);
  if (chainFee === null || lnFee === null || peerAmt === null || legacyAmt === null) return { error: 'Enter amounts in sats (up to 3 decimals for millisats).' };
  if (!self && (legacyAmt !== 0n || chainFee !== 0n || (Array.isArray(input.lines) && input.lines.length))) {
    return { error: 'A channel the peer funded moves nothing from your on-chain accounts.' };
  }
  if (chainFee % 1000n !== 0n) return { error: 'On-chain amounts are whole sats.' };
  if (input.funder === 'peer' && peerAmt <= 0n) return { error: 'Enter the channel size the peer funded.' };
  var lines = [];
  if (self) {
    var raw = Array.isArray(input.lines) ? input.lines : [{
      accountId: input.sourceId || input.parentId, walletId: input.walletId, newWalletName: input.newWalletName, amountSats: input.amountSats
    }];
    var parsed = lnParseFundingLines(st, raw);
    if (parsed.error) return parsed;
    lines = parsed.lines;
    chainFee = lnSpreadFee(lines, 'fee', chainFee, 1000n, feeMode);
    lnFee = lnSpreadFee(lines, 'lnFee', lnFee, lnUnitFor(lnFee), feeMode);
  }
  var ids = lnIdsFrom(input);
  var idErr = lnIdsError(ids, true);
  if (idErr) return { error: idErr };
  var peer = lnUnits(input.peer);
  if (peer.length > LN_PEER_MAX) return { error: 'Keep the peer name under ' + LN_PEER_MAX + ' characters.' };
  var node = lnUnits(input.node);
  if (node.length > LN_NODE_MAX) return { error: 'Keep the node name under ' + LN_NODE_MAX + ' characters.' };
  var note = lnUnits(input.note);

  var host = null, ch, pos = -1, before = [];
  if (editing) {
    var found = lightningFindChannel(st, input.channelId);
    if (!found) return { error: 'That channel no longer exists.' };
    host = found.wallet;
    ch = found.channel;
    before = lightningChannelWalletIds(st, host.id, ch.id);
    pos = lnRemoveRecords(st, function (c) { return c.channelId === ch.id && (c.action === 'open' || c.action === 'fee'); });
    ['peer', 'node', 'fundingTxid', 'fundingVout', 'scid', 'peerAmount', 'note'].forEach(function (k) { try { delete ch[k]; } catch (e) { ch[k] = undefined; } });
  } else {
    ch = { id: uid() };
  }
  // Wallets: one per funding line (peer-funded: the one it opens into).
  var created = false;
  for (var i = 0; i < lines.length; i++) {
    var lw = lnLineWallet(st, lines[i], before);
    if (lw.error) return lw;
    lines[i].wallet = lw.wallet;
    if (lw.created && i === 0) created = true;
  }
  var lineWalletIds = lines.map(function (l) { return l.wallet.id; });
  for (var d = 0; d < lineWalletIds.length; d++) {
    if (lineWalletIds.indexOf(lineWalletIds[d]) !== d) return { error: lines[d].wallet.name + ' gets two parts — each account funds its own wallet.' };
  }
  var target;
  if (self) {
    target = (host && lineWalletIds.indexOf(host.id) !== -1) ? host : lines[0].wallet;
  } else if (host) {
    target = host;
  } else if (input.walletId) {
    var pw = lnUsableWallet(st, input.walletId);
    if (pw.error) return pw;
    target = pw.wallet;
  } else {
    if (!lnOnchainBtc(st, input.parentId)) return { error: 'Channels are opened from an on-chain BTC account.' };
    var nw = lightningCreateWallet(st, input.parentId, input.newWalletName, false);
    if (nw.error) return nw;
    target = nw;
    created = true;
  }
  // The channel entry lives in its host: the first funding wallet when the
  // old host no longer funds it.
  if (host && host.id !== target.id) host.lightning.channels = lightningChannels(host).filter(function (c) { return c.id !== ch.id; });
  if (!host || host.id !== target.id) target.lightning.channels.push(ch);
  ch.funder = input.funder;
  ch.openedAt = input.date;
  if (peer) ch.peer = peer;
  if (node) ch.node = node;
  normalizeLightningIds(ids, ch);
  if (peerAmt > 0n) ch.peerAmount = lnBtc(peerAmt);
  if (note) ch.note = note.slice(0, LN_NOTE_MAX);

  var made = [];
  lines.forEach(function (l) {
    made.push(lnTransfer(st, l.source.id, l.wallet.id, l.amount + l.fee, l.fee, input.date, note,
      { walletId: l.wallet.id, channelId: ch.id, action: 'open' }, ids.fundingTxid));
  });
  var feeNote = 'Channel fees' + (peer ? ' · ' + peer : '');
  if (self) {
    lines.forEach(function (l) {
      if (l.lnFee > 0n) made.push(lnExpense(st, l.wallet.id, l.lnFee, input.date, feeNote, { walletId: l.wallet.id, channelId: ch.id, action: 'fee' }));
    });
  } else if (lnFee > 0n) {
    made.push(lnExpense(st, target.id, lnFee, input.date, feeNote, { walletId: target.id, channelId: ch.id, action: 'fee' }));
  }
  // An edited open keeps its place in the store; a new one goes last.
  lnInsertRecords(st, made, pos);
  var dropped = lnDropEmptyWallets(st, before.filter(function (id) { return id !== target.id && lineWalletIds.indexOf(id) === -1; }));
  var touched = lnUnion([target.id], lineWalletIds, lines.map(function (l) { return l.source.id; }),
    before.filter(function (id) { return dropped.indexOf(id) === -1; }));
  var err = lightningCheck(st, touched, made);
  if (err) return { error: lnFeeOrderHint(err, lnFee, self) };
  return { walletId: target.id, channelId: ch.id, walletCreated: created, walletIds: lnUnion([target.id], lineWalletIds), droppedWalletIds: dropped, records: made };
}

function lnFeeOrderHint(err, lnFee, self) {
  if (lnFee > 0n && !self && /^Not enough in/.test(err)) {
    return err + ' Record the payment that funded those fees first.';
  }
  return err;
}

// { wallet, channel } for a channel id, or null.
function lightningFindChannel(st, channelId) {
  var all = lightningAllChannels(st);
  for (var i = 0; i < all.length; i++) if (all[i].channel.id === channelId) return all[i];
  return null;
}

// Splice into or out of an open channel (or, with input.spliceId, change
// an existing splice). input: { channelId, date, direction: 'in'|'out',
//   lines, feeSplit, onchainFeeSats, payee, fundingTxid, fundingVout, scid,
//   note, spliceId? }
// Splice in: funding lines as for an open ([{ accountId, walletId?,
//   amountSats, feeSats? }]); each part lands in its account's wallet.
// Splice out: [{ walletId (a wallet owning a share), accountId (on-chain
//   account; '' = paid to someone outside), amountSats, feeSats? }].
// Without `lines`: one line from / to accountId with amountSats (splice
// out takes it from the channel's host wallet).
function lnSpliceChannelImpl(st, input) {
  input = input || {};
  var found = lightningFindChannel(st, input.channelId);
  if (!found) return { error: 'Pick the channel to resize.' };
  var host = found.wallet;
  var ch = found.channel;
  if (input.direction !== 'in' && input.direction !== 'out') return { error: 'Choose splice in or splice out.' };
  if (!lnValidDate(input.date)) return { error: 'Enter a valid date (not in the future).' };
  if (ch.close && !input.spliceId) return { error: 'That channel is closed.' };
  var feeMode = input.feeSplit;
  var chainFee = lnSatsMsat(input.onchainFeeSats, true);
  if (chainFee === null) return { error: 'Enter amounts in sats.' };
  if (chainFee % 1000n !== 0n) return { error: 'On-chain amounts are whole sats.' };
  var ids = lnIdsFrom(input);
  var idErr = lnIdsError(ids, false);
  if (idErr) return { error: idErr };
  var note = lnUnits(input.note);
  var before = lightningChannelWalletIds(st, host.id, ch.id);
  var lines = [];
  var rawLines = Array.isArray(input.lines) ? input.lines : null;
  if (input.direction === 'in') {
    if (!rawLines) {
      if (!lnOnchainBtc(st, lnUnits(input.accountId))) return { error: 'Pick the on-chain BTC account the sats came from.' };
      rawLines = [{ accountId: input.accountId, walletId: input.walletId, amountSats: input.amountSats }];
    }
    var parsed = lnParseFundingLines(st, rawLines);
    if (parsed.error) return parsed;
    lines = parsed.lines;
  } else {
    if (!rawLines) rawLines = [{ walletId: input.walletId || host.id, accountId: input.accountId, amountSats: input.amountSats }];
    if (!rawLines.length) return { error: 'Add the wallet the sats left.' };
    if (rawLines.length > LN_MAX_LINES) return { error: 'At most ' + LN_MAX_LINES + ' wallets per event.' };
    var seenW = dict();
    for (var i = 0; i < rawLines.length; i++) {
      var r = rawLines[i] || {};
      var wid = lnUnits(r.walletId);
      if (before.indexOf(wid) === -1) return { error: 'Pick a wallet that owns a share of this channel.' };
      if (seenW[wid]) return { error: 'Each wallet goes on one line.' };
      seenW[wid] = true;
      var acctId = lnUnits(r.accountId);
      var dest = acctId ? lnOnchainBtc(st, acctId) : null;
      if (acctId && !dest) return { error: 'Pick an on-chain BTC account.' };
      var amount = lnSatsMsat(r.amountSats, false);
      var fee = lnSatsMsat(r.feeSats, true);
      if (amount === null || fee === null) return { error: 'Enter amounts in sats.' };
      if (amount <= 0n) return { error: 'Enter how many sats the splice moved.' };
      if (amount % 1000n !== 0n || fee % 1000n !== 0n) return { error: 'On-chain amounts are whole sats.' };
      lines.push({ wallet: accountById(st, wid), dest: dest, amount: amount, fee: fee });
    }
  }
  chainFee = lnSpreadFee(lines, 'fee', chainFee, 1000n, feeMode);
  var splices = Array.isArray(ch.splices) ? ch.splices : (ch.splices = []);
  var sp, pos = -1;
  if (input.spliceId) {
    sp = null;
    for (var k = 0; k < splices.length; k++) if (splices[k].id === input.spliceId) sp = splices[k];
    if (!sp) return { error: 'That splice no longer exists.' };
    pos = lnRemoveRecords(st, function (c) { return c.channelId === ch.id && c.spliceId === sp.id; });
    ['fundingTxid', 'fundingVout', 'scid'].forEach(function (key) { try { delete sp[key]; } catch (e) { sp[key] = undefined; } });
  } else {
    sp = { id: uid() };
    splices.push(sp);
  }
  sp.at = input.date;
  sp.direction = input.direction;
  normalizeLightningIds(ids, sp);
  // Keep splices in date order (equal dates keep entry order).
  splices.sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; });
  var action = input.direction === 'in' ? 'splice-in' : 'splice-out';
  var made = [];
  if (input.direction === 'in') {
    for (var j = 0; j < lines.length; j++) {
      var lw = lnLineWallet(st, lines[j], before);
      if (lw.error) return lw;
      lines[j].wallet = lw.wallet;
    }
  }
  var wids = lines.map(function (l) { return l.wallet.id; });
  for (var d = 0; d < wids.length; d++) {
    if (wids.indexOf(wids[d]) !== d) return { error: lines[d].wallet.name + ' gets two parts — each account funds its own wallet.' };
  }
  lines.forEach(function (l) {
    var link = { walletId: l.wallet.id, channelId: ch.id, action: action, spliceId: sp.id };
    made.push(input.direction === 'in'
      ? lnTransfer(st, l.source.id, l.wallet.id, l.amount + l.fee, l.fee, input.date, note, link, ids.fundingTxid)
      : lnTransfer(st, l.wallet.id, l.dest ? l.dest.id : '', l.amount + l.fee, l.fee, input.date, note, link, ids.fundingTxid, lnUnits(input.payee) || 'Splice-out payment'));
  });
  lnInsertRecords(st, made, pos);
  var dropped = lnDropEmptyWallets(st, before.filter(function (id) { return id !== host.id && wids.indexOf(id) === -1; }));
  var touched = lnUnion(wids, lines.map(function (l) { return l.source ? l.source.id : (l.dest ? l.dest.id : ''); }),
    before.filter(function (id) { return dropped.indexOf(id) === -1; }));
  var err = lightningCheck(st, touched, made);
  if (err) return { error: err };
  return { walletId: host.id, channelId: ch.id, spliceId: sp.id, walletIds: wids, records: made };
}

// --- Share weights: how much of a wallet's balance sits in some channels ---

// Net own contribution (msat) of each wallet to each channel up to `date`:
// opens and splices in, less splices out and fees taken in Lightning.
// 'walletId\u0001channelId' -> BigInt.
function lnContributions(st, date) {
  var out = dict();
  (st.trades || []).forEach(function (t) {
    if (!t || !t.channel || (date && t.date > date)) return;
    var a = t.channel.action;
    if (a !== 'open' && a !== 'splice-in' && a !== 'splice-out' && a !== 'fee') return;
    var w = t.channel.walletId;
    var v = lightningTradeDeltas(t).get(w) || 0n;
    var key = w + '\u0001' + t.channel.channelId;
    out[key] = (out[key] || 0n) + v;
  });
  return out;
}

function lnOpenOn(ch, date) {
  return ch.openedAt <= date && (!ch.close || ch.close.at >= date);
}

// Weight of each wallet for splitting an amount that belongs to the
// channels `inSet(channel)` picks, on `date` (msat BigInt): the wallet's
// balance, scaled down by the part of its contributions that sits in those
// channels when it also owns shares of other open channels.
function lightningShareWeights(st, walletIds, inSet, date) {
  var contrib = lnContributions(st, date);
  return (walletIds || []).map(function (wid) {
    var w = accountById(st, wid);
    if (!w) return 0n;
    var bal = lightningBalanceAt(st.trades, wid, date);
    if (bal <= 0n) return 0n;
    var open = lightningWalletChannels(st, w).filter(function (e) { return lnOpenOn(e.channel, date) && e.since <= date; });
    if (!open.length) return bal;
    var inC = 0n, allC = 0n, nIn = 0;
    open.forEach(function (e) {
      var c = contrib[wid + '\u0001' + e.channel.id] || 0n;
      if (c < 0n) c = 0n;
      allC += c;
      if (inSet(e.channel)) { inC += c; nIn++; }
    });
    if (allC > 0n) return bal * inC / allC;
    return bal * BigInt(nIn) / BigInt(open.length);
  });
}

// Default close split of a channel: [{ walletId, leaves, arrives (msat),
// destId (the wallet's on-chain account) }], by each owner's share.
function lightningCloseDefaults(st, channelId, date, leaves, arrives) {
  var found = lightningFindChannel(st, channelId);
  if (!found) return [];
  var ids = lightningChannelWalletIds(st, found.wallet.id, channelId);
  var day = date || todayStr();
  var weights = lightningShareWeights(st, ids, function (c) { return c.id === channelId; }, day);
  var lp = lightningSplit(leaves || 0n, weights, lnUnitFor(leaves || 0n));
  var ap = lightningSplit(arrives || 0n, weights, 1000n);
  // Quiet shares get back what they put in (whole sats); the shares in use
  // take the rest, and so carry the close cost.
  var quiet = ids.map(function (id) { return lightningWalletIsQuiet(st, id); });
  if (quiet.some(Boolean) && !quiet.every(Boolean)) {
    var back = 0n;
    var qp = lp.map(function (l, i) { var w = quiet[i] ? l - (l % 1000n) : 0n; back += w; return w; });
    var rest = (arrives || 0n) - back;
    if (rest >= 0n) {
      var restParts = lightningSplit(rest, weights.map(function (w, i) { return quiet[i] ? 0n : (w > 0n ? w : 1n); }), 1000n);
      ap = ids.map(function (id, i) { return quiet[i] ? qp[i] : restParts[i]; });
    }
  }
  return ids.map(function (id, i) {
    var w = accountById(st, id);
    return { walletId: id, weight: weights[i], leaves: lp[i], arrives: ap[i], quiet: quiet[i], destId: w && w.lightning ? w.lightning.parentId : '' };
  });
}

// Close a channel (or change its close). input: { channelId, date, kind:
//   'coop'|'force', by: 'self'|'peer', availableAt?, txid?, note,
//   lines: [{ walletId, leavesSats (msat allowed), arrivesSats (whole
//   sats), destId (on-chain account) }] }
// Without `lines`: totals leavesSats / arrivesSats; a channel with one
// owner sends them to destId, a shared one splits them by share, each part
// back to its wallet's own account.
function lnCloseChannelImpl(st, input) {
  input = input || {};
  var found = lightningFindChannel(st, input.channelId);
  if (!found) return { error: 'Pick the channel that closed.' };
  var host = found.wallet;
  var ch = found.channel;
  if (ch.close && !input.editing) return { error: 'That channel is already closed.' };
  if (!lnValidDate(input.date)) return { error: 'Enter a valid date (not in the future).' };
  if (LN_CLOSE_KINDS.indexOf(input.kind) === -1) return { error: 'Choose how the channel closed.' };
  if (LN_CLOSERS.indexOf(input.by) === -1) return { error: 'Choose who closed the channel.' };
  var avail = lnUnits(input.availableAt);
  if (avail && input.kind !== 'force') avail = '';
  if (avail && (!isValidDateStr(avail) || avail < input.date)) return { error: 'The funds unlock on or after the close date.' };
  var txid = lnUnits(input.txid).toLowerCase();
  if (txid && !isLightningTxid(txid)) return { error: 'A transaction id is 64 hexadecimal characters.' };
  var note = lnUnits(input.note);
  var owners = lightningChannelWalletIds(st, host.id, ch.id);
  var lines = [];
  if (Array.isArray(input.lines)) {
    if (input.lines.length > LN_MAX_LINES) return { error: 'At most ' + LN_MAX_LINES + ' wallets per event.' };
    var seen = dict();
    for (var i = 0; i < input.lines.length; i++) {
      var r = input.lines[i] || {};
      var wid = lnUnits(r.walletId);
      if (owners.indexOf(wid) === -1) return { error: 'Pick a wallet that owns a share of this channel.' };
      if (seen[wid]) return { error: 'Each wallet goes on one line.' };
      seen[wid] = true;
      var lv = lnSatsMsat(r.leavesSats, true);
      var ar = lnSatsMsat(r.arrivesSats, true);
      if (lv === null || ar === null) return { error: 'Enter amounts in sats (up to 3 decimals for what leaves Lightning).' };
      lines.push({ walletId: wid, leaves: lv, arrives: ar, destId: lnUnits(r.destId) });
    }
  } else {
    var leaves = lnSatsMsat(input.leavesSats, true);
    var arrives = lnSatsMsat(input.arrivesSats, true);
    if (leaves === null || arrives === null) return { error: 'Enter amounts in sats (up to 3 decimals for what leaves Lightning).' };
    if (arrives % 1000n !== 0n) return { error: 'What arrives on-chain is whole sats.' };
    if (owners.length === 1) {
      lines.push({ walletId: host.id, leaves: leaves, arrives: arrives, destId: lnUnits(input.destId) });
    } else {
      lightningCloseDefaults(st, ch.id, input.date, leaves, arrives).forEach(function (d) {
        lines.push({ walletId: d.walletId, leaves: d.leaves, arrives: d.arrives, destId: d.destId });
      });
    }
  }
  var dests = [];
  for (var j = 0; j < lines.length; j++) {
    var l = lines[j];
    if (l.arrives % 1000n !== 0n) return { error: 'What arrives on-chain is whole sats.' };
    l.dest = lnOnchainBtc(st, l.destId);
    if (l.arrives > 0n && !l.dest) return { error: 'Pick the on-chain BTC account the sats came back to.' };
    if (l.dest) dests.push(l.dest.id);
  }
  var pos = input.editing ? lnRemoveRecords(st, function (c) { return c.channelId === ch.id && (c.action === 'close' || c.action === 'close-surplus'); }) : -1;
  ch.close = { at: input.date, kind: input.kind, by: input.by };
  if (avail) ch.close.availableAt = avail;
  if (txid) ch.close.txid = txid;
  var made = [];
  lines.forEach(function (ln) {
    var w = ln.walletId;
    var link = { walletId: w, channelId: ch.id, action: 'close' };
    if (ln.leaves > 0n && ln.arrives === 0n) {
      made.push(lnExpense(st, w, ln.leaves, input.date, note || 'Channel closed — nothing came back', link));
    } else if (ln.arrives > 0n && ln.arrives <= ln.leaves) {
      made.push(lnTransfer(st, w, ln.dest.id, ln.leaves, ln.leaves - ln.arrives, input.date, note, link, txid));
    } else if (ln.arrives > ln.leaves) {
      // Whole sats only on-chain: the share's sub-sat part is trimmed, the
      // rest of what came back is income.
      var wholeLeaves = ln.leaves - (ln.leaves % 1000n);
      if (ln.leaves > 0n && wholeLeaves > 0n) made.push(lnTransfer(st, w, ln.dest.id, ln.leaves, ln.leaves - wholeLeaves, input.date, note, link, txid));
      else if (ln.leaves > 0n) made.push(lnExpense(st, w, ln.leaves, input.date, 'Channel close — sub-sat remainder', link));
      made.push(lnIncome(st, ln.dest.id, ln.arrives - wholeLeaves, input.date, 'Channel close — more came back than the channel held',
        { walletId: w, channelId: ch.id, action: 'close-surplus' }));
    }
  });
  lnInsertRecords(st, made, pos);
  var err = lightningCheck(st, lnUnion(owners, dests), made);
  if (err) return { error: err };
  return { walletId: host.id, channelId: ch.id, walletIds: owners, records: made };
}

// Undo one channel event. 'close' reopens the channel; a splice goes only
// when nothing follows it; 'open' removes the channel and is refused while
// splices or a close exist. Wallets left with no channel and no record
// (ones a channel event created) go too.
function lnDeleteEventImpl(st, channelId, action, spliceId) {
  var found = lightningFindChannel(st, channelId);
  if (!found) return { error: 'That channel no longer exists.' };
  var wallet = found.wallet;
  var ch = found.channel;
  var owners = lightningChannelWalletIds(st, wallet.id, ch.id);
  var touched = owners.slice();
  function collect(pred) {
    (st.trades || []).forEach(function (t) {
      if (t && t.channel && t.channel.channelId === ch.id && pred(t.channel)) {
        transferSourceIds(t).concat(transferDestIds(t)).concat([t.accountId]).forEach(function (id) { if (id) touched.push(id); });
      }
    });
  }
  var dropped = [];
  if (action === 'close') {
    if (!ch.close) return { error: 'That channel is not closed.' };
    var pred = function (c) { return c.action === 'close' || c.action === 'close-surplus'; };
    collect(pred);
    lnRemoveRecords(st, function (c) { return c.channelId === ch.id && pred(c); });
    delete ch.close;
  } else if (action === 'splice-in' || action === 'splice-out' || action === 'splice') {
    var list = Array.isArray(ch.splices) ? ch.splices : [];
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (list[i].id === spliceId) idx = i;
    if (idx === -1) return { error: 'That splice no longer exists.' };
    if (ch.close || idx !== list.length - 1) return { error: 'Delete the later events of this channel first (its close or later splices).' };
    var sp = function (c) { return c.spliceId === spliceId; };
    collect(sp);
    lnRemoveRecords(st, function (c) { return c.channelId === ch.id && sp(c); });
    list.splice(idx, 1);
    if (!list.length) delete ch.splices;
    dropped = lnDropEmptyWallets(st, owners.filter(function (id) { return id !== wallet.id; }));
  } else if (action === 'open' || action === 'fee') {
    if (ch.close || (Array.isArray(ch.splices) && ch.splices.length)) return { error: 'Delete the later events of this channel first (its close or splices).' };
    collect(function () { return true; });
    lnRemoveRecords(st, function (c) { return c.channelId === ch.id; });
    wallet.lightning.channels = lightningChannels(wallet).filter(function (c) { return c.id !== ch.id; });
    dropped = lnDropEmptyWallets(st, owners);
  } else {
    return { error: 'Unknown channel event.' };
  }
  var err = lightningCheck(st, touched.filter(function (id) { return dropped.indexOf(id) === -1; }), []);
  if (err) return { error: err.replace(/^Not enough in/, 'Removing this would leave too little in') };
  var res = { walletId: wallet.id, channelId: ch.id, droppedWalletIds: dropped };
  if (dropped.indexOf(wallet.id) !== -1) res.walletDeleted = true;
  return res;
}

// Archive a wallet whose balance is zero (custodial wallets, or any wallet
// the owner stopped using); null date restores it.
function lnArchiveWalletImpl(st, walletId, date) {
  var w = accountById(st, walletId);
  if (!w || !isLightningAccount(w)) return { error: 'That is not a Lightning wallet.' };
  if (!date) { delete w.lightning.archivedAt; return { walletId: w.id }; }
  if (!lnValidDate(date)) return { error: 'Enter a valid date (not in the future).' };
  var open = lightningWalletChannels(st, w).filter(function (e) { return !e.channel.close; });
  if (open.length) return { error: 'Close its open channels first.' };
  if (lightningBalanceAt(st.trades, w.id, null) !== 0n) return { error: 'Only an empty wallet can be archived — move its sats out first.' };
  w.lightning.archivedAt = date;
  var err = lightningCheck(st, [w.id], []);
  if (err) { delete w.lightning.archivedAt; return { error: err }; }
  return { walletId: w.id };
}

// What a channel's linked records add up to, in msat: own contribution
// (opens and splices in, net of on-chain fees), taken out (splices out),
// fees taken in Lightning, what left at close and what came back. With
// `wallet`, that wallet's share only; with null, every owner's.
function lightningChannelFlows(st, wallet, ch) {
  var f = { contributed: 0n, splicedOut: 0n, lnFees: 0n, closeLeft: 0n, closeArrived: 0n };
  lightningChannelRecords(st.trades, ch.id).forEach(function (t) {
    var wid = t.channel.walletId;
    if (wallet && wid !== wallet.id) return;
    var d = lightningTradeDeltas(t);
    var w = d.get(wid) || 0n;
    var a = t.channel.action;
    if (a === 'open' || a === 'splice-in') f.contributed += w;
    else if (a === 'splice-out') f.splicedOut += -w;
    else if (a === 'fee') f.lnFees += -w;
    else if (a === 'close') {
      f.closeLeft += -w;
      d.forEach(function (v, acc) { if (acc !== wid && v > 0n) f.closeArrived += v; });
    } else if (a === 'close-surplus') {
      d.forEach(function (v) { if (v > 0n) f.closeArrived += v; });
    }
  });
  return f;
}

// Channel size as far as the records know: every owner's contribution net
// of splices out, plus what the peer put in.
function lightningChannelCapacity(st, wallet, ch) {
  var f = lightningChannelFlows(st, null, ch);
  var peer = lnPresent(ch.peerAmount) ? (exactScaledOf(ch.peerAmount, LIGHTNING_DECIMALS) || 0n) : 0n;
  var cap = f.contributed - f.splicedOut + peer;
  return cap > 0n ? cap : 0n;
}

// Each owner's part of a channel: [{ walletId, contributed (msat put in,
// less splices out and fees taken in Lightning, never below 0) }], host
// first.
function lightningChannelShares(st, hostId, ch) {
  return lightningChannelWalletIds(st, hostId, ch.id).map(function (id) {
    var f = lightningChannelFlows(st, { id: id }, ch);
    var net = f.contributed - f.splicedOut - f.lnFees;
    return { walletId: id, contributed: net > 0n ? net : 0n, quiet: lightningWalletIsQuiet(st, id) };
  });
}

// --- Quiet shares ---
// A wallet that only backs channels hosted by another account's wallet (an
// account that helped fund a channel opened from another account) and
// holds nothing but those channels' own records is quiet: its account
// shows one line instead of the wallet and its channels, the channel's
// close gives it back what it put in, and node income does not count it.
// The first record of any other kind in it (a payment, a receipt, a
// transfer such as a zero-fee move to another account) makes it a wallet
// like any other; when only channel records are left it is quiet again.
var lnQuietMemo = { trades: null, accounts: null, set: null };
function lightningQuietWalletSet(st) {
  var trades = (st && st.trades) || [];
  var accounts = (st && st.accounts) || [];
  if (lnQuietMemo.set && lnQuietMemo.trades === trades && lnQuietMemo.accounts === accounts) return lnQuietMemo.set;
  var cand = dict();
  accounts.forEach(function (a) {
    if (isLightningAccount(a) && !a.lightning.custodial && !lightningChannels(a).length) cand[a.id] = true;
  });
  var linked = dict(), used = dict();
  trades.forEach(function (t) {
    if (!t) return;
    var ids = [t.accountId].concat(t.type === 'transfer' ? transferSourceIds(t).concat(transferDestIds(t)) : []);
    ids.forEach(function (id) {
      if (!cand[id]) return;
      if (t.channel && t.channel.walletId === id) linked[id] = true; else used[id] = true;
    });
  });
  var set = dict();
  Object.keys(cand).forEach(function (id) { if (linked[id] && !used[id]) set[id] = true; });
  lnQuietMemo = { trades: trades, accounts: accounts, set: set };
  return set;
}

function lightningWalletIsQuiet(st, walletId) {
  return !!lightningQuietWalletSet(st)[walletId];
}

// Force-closed channels whose funds are still time-locked, for the
// Lightning section of the receiving account and of each share's own
// account: [{ wallet, channel, destId, amount (msat), availableAt }].
function lightningLockedCloses(st, accountIds, asOf) {
  var ids = dict();
  (accountIds || []).forEach(function (id) { ids[id] = true; });
  var out = [];
  lightningAllChannels(st).forEach(function (e) {
    if (lightningChannelStatus(e.channel, asOf) !== 'closing') return;
    lightningChannelRecords(st.trades, e.channel.id).forEach(function (t) {
      if (t.channel.action !== 'close' && t.channel.action !== 'close-surplus') return;
      var share = accountById(st, t.channel.walletId);
      var shareParent = share && share.lightning ? share.lightning.parentId : '';
      lightningTradeDeltas(t).forEach(function (v, acc) {
        if (acc === t.channel.walletId || v <= 0n || !(ids[acc] || ids[shareParent])) return;
        out.push({ wallet: share || e.wallet, channel: e.channel, destId: acc, amount: v, availableAt: e.channel.close.availableAt });
      });
    });
  });
  return out;
}

// --- Node shares: routing income and rebalancing fees ---

// Wallets owning a share of a channel on `node` that is open on `date`
// (quiet shares left out: they back the channel, they do not route).
function lightningNodeWalletIds(st, node, date) {
  var want = String(node || '').trim();
  var out = [];
  lightningAllChannels(st).forEach(function (e) {
    if (lightningNodeOf(e.channel) !== want || !lnOpenOn(e.channel, date)) return;
    lightningChannelWalletIds(st, e.wallet.id, e.channel.id).forEach(function (id) {
      if (out.indexOf(id) === -1 && !lightningWalletIsQuiet(st, id)) out.push(id);
    });
  });
  return out;
}

// Default split of a node amount (msat): [{ walletId, weight, amount }].
function lightningNodeDefaults(st, node, date, total) {
  var want = String(node || '').trim();
  var ids = lightningNodeWalletIds(st, want, date);
  var weights = lightningShareWeights(st, ids, function (c) { return lightningNodeOf(c) === want; }, date);
  var parts = lightningSplit(total || 0n, weights, lnUnitFor(total || 0n));
  return ids.map(function (id, i) { return { walletId: id, weight: weights[i], amount: parts[i] }; });
}

// Records of one node entry (routing income / rebalancing fee), by group id.
function lightningNodeGroupRecords(trades, groupId) {
  return (trades || []).filter(function (t) { return t && t.lnGroup && t.lnGroup.id === groupId; });
}

// Record (or, with input.groupId, change) a node's routing income or
// rebalancing fee. input: { groupId?, kind: 'routing'|'rebalance', node,
//   date, from?, to?, totalSats, lines?: [{ walletId, amountSats }], note }
// Without `lines` the total splits by share over the wallets owning the
// node's channels open on that date. Routing shares are income, rebalancing
// shares expenses, in each wallet (msat allowed).
function lnNodeRecordImpl(st, input) {
  input = input || {};
  if (LN_GROUP_KINDS.indexOf(input.kind) === -1) return { error: 'Choose routing income or rebalancing fee.' };
  if (!lnValidDate(input.date)) return { error: 'Enter a valid date (not in the future).' };
  var from = lnUnits(input.from), to = lnUnits(input.to);
  if ((from && !isValidDateStr(from)) || (to && !isValidDateStr(to))) return { error: 'The period needs valid dates.' };
  if (from && to && from > to) return { error: 'The period ends after it starts.' };
  var node = lnUnits(input.node);
  if (node.length > LN_NODE_MAX) return { error: 'Keep the node name under ' + LN_NODE_MAX + ' characters.' };
  var note = lnUnits(input.note);
  var pos = -1;
  var before = [];
  var gid = input.groupId || uid();
  if (input.groupId) {
    var old = lightningNodeGroupRecords(st.trades, input.groupId);
    if (!old.length) return { error: 'That entry no longer exists.' };
    before = old.map(function (t) { return t.accountId; });
    var kept = [];
    (st.trades || []).forEach(function (t) {
      if (t && t.lnGroup && t.lnGroup.id === input.groupId) { if (pos === -1) pos = kept.length; return; }
      kept.push(t);
    });
    st.trades = kept;
  }
  var parts = [];
  if (Array.isArray(input.lines)) {
    if (input.lines.length > LN_MAX_LINES * 5) return { error: 'Too many wallets in one entry.' };
    var seen = dict();
    for (var i = 0; i < input.lines.length; i++) {
      var r = input.lines[i] || {};
      var wid = lnUnits(r.walletId);
      var w = accountById(st, wid);
      if (!w || !isLightningAccount(w)) return { error: 'Pick a Lightning wallet for every share.' };
      if (seen[wid]) return { error: w.name + ' is listed twice.' };
      seen[wid] = true;
      var amt = lnSatsMsat(r.amountSats, true);
      if (amt === null) return { error: 'Enter amounts in sats (up to 3 decimals for millisats).' };
      if (amt > 0n) parts.push({ walletId: wid, amount: amt });
    }
  } else {
    var total = lnSatsMsat(input.totalSats, false);
    if (total === null) return { error: 'Enter the total in sats (up to 3 decimals for millisats).' };
    var defs = lightningNodeDefaults(st, node, input.date, total);
    if (!defs.length) return { error: 'No channel' + (node ? ' on ' + node : ' without a node name') + ' was open on that date.' };
    defs.forEach(function (d) { if (d.amount > 0n) parts.push({ walletId: d.walletId, amount: d.amount }); });
  }
  if (!parts.length) return { error: 'Enter how many sats ' + (input.kind === 'routing' ? 'the node earned.' : 'rebalancing cost.') };
  var group = { id: gid, kind: input.kind, node: node };
  if (from) group.from = from;
  if (to) group.to = to;
  var label = (input.kind === 'routing' ? 'Routing income' : 'Rebalancing fee') + (node ? ' · ' + node : '');
  var made = parts.map(function (p) {
    var rec = input.kind === 'routing'
      ? lnBaseRecord(st, 'income', p.walletId, input.date, note || label)
      : lnBaseRecord(st, 'expense', p.walletId, input.date, note || label);
    rec.qty = lnBtc(p.amount);
    rec.lnGroup = JSON.parse(JSON.stringify(group));
    return rec;
  });
  lnInsertRecords(st, made, pos);
  var err = lightningCheck(st, lnUnion(before, parts.map(function (p) { return p.walletId; })), made);
  if (err) return { error: err };
  return { groupId: gid, records: made };
}

function lnDeleteNodeRecordImpl(st, groupId) {
  var old = lightningNodeGroupRecords(st.trades, groupId);
  if (!old.length) return { error: 'That entry no longer exists.' };
  st.trades = (st.trades || []).filter(function (t) { return !(t && t.lnGroup && t.lnGroup.id === groupId); });
  var err = lightningCheck(st, old.map(function (t) { return t.accountId; }), []);
  if (err) return { error: err.replace(/^Not enough in/, 'Removing this would leave too little in') };
  return { groupId: groupId };
}

// Every operation is atomic: on an error the state is put back exactly as
// it was, so a refused change never leaves a half-done copy behind.
function lnAtomic(st, fn) {
  var snap = JSON.stringify({ a: st.accounts || [], t: st.trades || [] });
  var res;
  lnBaselineTrades = (st.trades || []).slice();
  try { res = fn(); } catch (e) { res = { error: 'Something went wrong — nothing was changed.' }; }
  lnBaselineTrades = null;
  if (res && res.error) {
    var back = JSON.parse(snap);
    st.accounts = back.a;
    st.trades = back.t;
  }
  return res;
}
function lightningOpenChannel(st, input) { return lnAtomic(st, function () { return lnOpenChannelImpl(st, input); }); }
function lightningSpliceChannel(st, input) { return lnAtomic(st, function () { return lnSpliceChannelImpl(st, input); }); }
function lightningCloseChannel(st, input) { return lnAtomic(st, function () { return lnCloseChannelImpl(st, input); }); }
function lightningDeleteEvent(st, channelId, action, spliceId) { return lnAtomic(st, function () { return lnDeleteEventImpl(st, channelId, action, spliceId); }); }
function lightningArchiveWallet(st, walletId, date) { return lnAtomic(st, function () { return lnArchiveWalletImpl(st, walletId, date); }); }
function lightningNodeRecord(st, input) { return lnAtomic(st, function () { return lnNodeRecordImpl(st, input); }); }
function lightningDeleteNodeRecord(st, groupId) { return lnAtomic(st, function () { return lnDeleteNodeRecordImpl(st, groupId); }); }

// A record saved through the regular record form (a payment in a wallet, a
// transfer into or out of one): the Lightning guardrails for it. Null when
// it touches no Lightning wallet or passes; otherwise the error text.
function lightningDraftError(st, trade, editingId) {
  if (!trade) return null;
  var trades = [];
  var placed = false;
  (st.trades || []).forEach(function (t) {
    if (editingId && t && t.id === editingId) { trades.push(trade); placed = true; return; }
    trades.push(t);
  });
  if (!placed) trades.push(trade);
  return lightningChangeError(st, trades, [trade], []);
}

// The same guardrails for any change of the regular records: `trades` is the
// whole new list, `changed` the records written, `extraIds` accounts that
// lost records without being named by them any more.
function lightningChangeError(st, trades, changed, extraIds) {
  var ids = (extraIds || []).slice();
  var btc = (changed || []).filter(function (t) { return t && ledgerSym(t) === 'BTC'; });
  if (!btc.length) return null;
  btc.forEach(function (t) {
    ids.push(t.accountId);
    if (t.type === 'transfer') ids = ids.concat(transferSourceIds(t), transferDestIds(t));
  });
  var seen = dict();
  ids = ids.filter(function (id) { if (!id || seen[id]) return false; seen[id] = true; return true; });
  if (!ids.some(function (id) { return isLightningAccount(accountById(st, id)); })) return null;
  var copy = { accounts: st.accounts, trades: trades, settings: st.settings };
  lnBaselineTrades = st.trades || [];
  try { return lightningCheck(copy, ids, btc); } finally { lnBaselineTrades = null; }
}

// Deleting accounts would also delete records of a Lightning channel whose
// wallet stays (the account a channel was funded from or closed into): the
// channel would be left half-recorded. Returns the refusal text, or null.
function lightningAccountDeleteBlock(st, ids) {
  var deleting = dict();
  (ids || []).forEach(function (id) { if (typeof id === 'string' && id !== '') deleting[id] = true; });
  var trades = (st && st.trades) || [];
  for (var i = 0; i < trades.length; i++) {
    var t = trades[i];
    if (!t || !t.channel || deleting[t.channel.walletId]) continue;
    var hits = [t.accountId].concat(t.type === 'transfer' ? transferSourceIds(t).concat(transferDestIds(t)) : []);
    for (var k = 0; k < hits.length; k++) {
      if (!deleting[hits[k]]) continue;
      var w = accountById(st, t.channel.walletId);
      var acc = accountById(st, hits[k]);
      return (acc ? acc.name : 'This account') + ' holds records of a Lightning channel in ' + (w ? w.name : 'a Lightning wallet') +
        ' (' + fmtDateDmy(t.date) + '). Edit or delete that channel event first.';
    }
  }
  // A shared channel would lose some of its owners and keep others.
  var all = lightningAllChannels(st);
  for (var c = 0; c < all.length; c++) {
    var owners = lightningChannelWalletIds(st, all[c].wallet.id, all[c].channel.id);
    var going = owners.filter(function (id) { return deleting[id]; });
    var staying = owners.filter(function (id) { return !deleting[id]; });
    if (!going.length || !staying.length) continue;
    var g = accountById(st, going[0]);
    var k2 = accountById(st, staying[0]);
    return (g ? g.name : 'A Lightning wallet') + ' shares the channel ' + lnChannelLabel(all[c].channel) + ' with ' + (k2 ? k2.name : 'another wallet') +
      '. Edit that channel’s open (or delete the channel) first.';
  }
  return null;
}

// Plain-text channel name for messages (the views have their own).
function lnChannelLabel(ch) {
  if (ch.peer) return ch.peer;
  var cur = lightningChannelCurrentIds(ch);
  if (cur.scid) return cur.scid;
  if (cur.fundingTxid) return String(cur.fundingTxid).slice(0, 8) + '…';
  return '';
}
