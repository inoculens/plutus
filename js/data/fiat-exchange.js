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
