'use strict';
// Fiat exchange: money converted from one cash account into another cash
// account in a different fiat. It is stored as an ordinary cross-fiat
// transfer (one internal output carrying toQty + toSymbol), so the ledger
// math is the transfer's; this file only recognizes that shape and derives
// the rate the owner actually got (received ÷ sent).

// The exchange a record represents, or null. Only the plain shape counts:
// one source, one recipient in another fiat, nothing received back and no
// fee. Richer transfers stay Transfers.
function fiatExchangeOf(t) {
  if (!t || t.type !== 'transfer') return null;
  if (Array.isArray(t.sources) && t.sources.length > 1) return null;
  if (transferSelfQtyOf(t) > 0) return null;
  var nf = (t.networkFee === undefined || t.networkFee === null || String(t.networkFee).trim() === '') ? 0 : Number(t.networkFee);
  if (!(isFinite(nf) && nf === 0)) return null;
  var outs = transferOutputsOf(t);
  if (!Array.isArray(outs) || outs.length !== 1) return null;
  var o = outs[0];
  if (!isTransferOutputInternal(o)) return null;
  var from = String(t.symbol || '').trim().toUpperCase();
  var to = (o.toSymbol === undefined || o.toSymbol === null) ? '' : String(o.toSymbol).trim().toUpperCase();
  if (!from || !to || to === from) return null;
  var sent = Number(t.qty);
  var received = Number(o.toQty);
  if (!(isFinite(sent) && sent > 0 && isFinite(received) && received > 0)) return null;
  return {
    fromAccountId: String(t.accountId || ''),
    toAccountId: String(o.toAccountId).trim(),
    fromSymbol: from,
    toSymbol: to,
    sent: sent,
    received: received,
    sentRaw: t.qty,
    receivedRaw: o.toQty
  };
}

// Units of `to` per 1 `from`, or null when either side is not positive.
function fiatExchangeRate(sent, received) {
  var s = Number(sent), r = Number(received);
  if (!(isFinite(s) && s > 0 && isFinite(r) && r > 0)) return null;
  return r / s;
}

// A rate for display: 6 significant digits, trailing zeros trimmed, never in
// exponent form (0.000123457, 4.97650, 20345.7).
function fiatRateText(rate) {
  var n = Number(rate);
  if (!(isFinite(n) && n > 0)) return '—';
  var mag = Math.floor(Math.log10(n));
  var dec = Math.min(12, Math.max(0, 5 - mag));
  var s = n.toFixed(dec);
  if (s.indexOf('.') !== -1) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s;
}

// "1 EUR = 4.9765 RON · 1 RON = 0.200945 EUR", or '' when unknown.
function fiatExchangeRateLine(fromSym, toSym, sent, received) {
  var r = fiatExchangeRate(sent, received);
  if (r === null) return '';
  var f = String(fromSym || '').toUpperCase(), t = String(toSym || '').toUpperCase();
  return '1 ' + f + ' = ' + fiatRateText(r) + ' ' + t + ' · 1 ' + t + ' = ' + fiatRateText(1 / r) + ' ' + f;
}

// --- Official rate comparison (spread) ---
// The official rate of an exchange is the cross of the two fiats' official
// fixings against one common currency (the main currency at save time):
// from→to = (from→X) ÷ (to→X). These are the same locks that convert the
// exchange in the books, so the spread compares like with like. Only
// official sources count; anything else yields no comparison.
var FIAT_OFFICIAL_SOURCE_RE = /^(ECB|FED|BNR|BOE|ESTV|BOC)-(\d{4}-\d{2}-\d{2})$/;

// 'ECB 2025-03-04' for an official fixing, '' for an identity (1:1), null
// for anything that is not official (manual, unofficial, unknown).
function fiatOfficialSourceLabel(source) {
  var s = String(source === undefined || source === null ? '' : source);
  if (s === '1:1') return '';
  var m = FIAT_OFFICIAL_SOURCE_RE.exec(s);
  return m ? m[1] + ' ' + m[2] : null;
}

// Official from→to cross of two rates to a common currency, each
// { rate, source }: { rate, label } or null when either is unusable.
function fiatOfficialCross(fromRes, toRes) {
  if (!fromRes || !toRes) return null;
  var a = Number(fromRes.rate), b = Number(toRes.rate);
  if (!(isFinite(a) && a > 0 && isFinite(b) && b > 0)) return null;
  var la = fiatOfficialSourceLabel(fromRes.source), lb = fiatOfficialSourceLabel(toRes.source);
  if (la === null || lb === null) return null;
  var labels = [];
  [la, lb].forEach(function (l) { if (l && labels.indexOf(l) === -1) labels.push(l); });
  if (!labels.length) return null; // two identities: no fixing behind it
  return { rate: a / b, label: labels.join(' + ') };
}

// The official rate a saved exchange was booked with, from its frozen fiat
// locks, or null (older record without the source lock, manual rate, …).
function fiatExchangeOfficialOf(t, ex) {
  ex = ex || fiatExchangeOf(t);
  if (!ex || !t) return null;
  function lockOf(l, sym) {
    if (!l || typeof l !== 'object' || typeof l.pair !== 'string') return null;
    var p = l.pair.toUpperCase().split('/');
    if (p.length !== 2 || p[0] !== sym) return null;
    return { quote: p[1], rate: l.rate, source: l.source };
  }
  var to = lockOf(t.toFxLock, ex.toSymbol);
  if (!to) return null;
  var from = lockOf(t.fromFxLock, ex.fromSymbol);
  // Records saved before the source lock existed: a source fiat that IS the
  // lock currency converts 1:1.
  if (!from && to.quote === ex.fromSymbol) from = { quote: to.quote, rate: 1, source: '1:1' };
  if (!from || from.quote !== to.quote) return null;
  return fiatOfficialCross(from, to);
}

// How the owner's rate compares with the official one: pct > 0 means they
// received less than the official rate gives (the cost of the exchange);
// diff is that shortfall in the received fiat (negative = got more).
function fiatExchangeSpread(sent, received, officialRate) {
  var yours = fiatExchangeRate(sent, received), off = Number(officialRate);
  if (yours === null || !(isFinite(off) && off > 0)) return null;
  return { yours: yours, official: off, pct: (off - yours) / off * 100, diff: Number(sent) * off - Number(received) };
}
