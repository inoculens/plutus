'use strict';
// Record form, fiat exchange: the Exchange type of cash accounts. The owner
// enters what left this account and what arrived in the other fiat account;
// the rate they got is derived from the two amounts and shown live, next to
// the official fixing of the day and the spread against it. Saving
// stores the plain cross-fiat transfer (js/data/fiat-exchange.js), so the
// books treat it exactly like a cross-fiat cash move.

// Cash accounts in another fiat than the source: the only exchange targets.
function fiatExchangeTargets(st, fromAcc) {
  if (!fromAcc || !isCashKind(fromAcc.kind)) return [];
  var fromTick = String(fromAcc.ticker || '').toUpperCase();
  return (st.accounts || []).filter(function (a) {
    return !!a && a.id !== fromAcc.id && isCashKind(a.kind) &&
      String(a.ticker || '').toUpperCase() !== fromTick;
  });
}

// Rebuild the To account select for an exchange. The current pick is kept
// when it is still a valid target.
function refreshExchangeAccounts(st, fromAcc) {
  var toSel = document.getElementById('t-toaccount');
  if (!toSel) return;
  var prev = toSel.value;
  toSel.innerHTML = '';
  var kept = false;
  fiatExchangeTargets(st, fromAcc).forEach(function (a) {
    var o = document.createElement('option');
    o.value = a.id;
    o.textContent = accountPickLabel(a);
    toSel.appendChild(o);
    if (a.id === prev) kept = true;
  });
  if (prev && kept) toSel.value = prev;
  else if (toSel.options.length) toSel.selectedIndex = 0;
}

// Live rate readout under the received amount. Hidden for every other type.
function syncExchangePreview() {
  var out = document.getElementById('t-exchange-rate');
  if (!out) return;
  var side = uiVal('t-side', '');
  if (side !== 'exchange') { out.hidden = true; out.textContent = ''; syncExchangeOfficial(null, null); return; }
  var st = peekState();
  var fromAcc = accountById(st, uiVal('t-account', ''));
  var toAcc = accountById(st, uiVal('t-toaccount', ''));
  out.hidden = false;
  syncExchangeOfficial(fromAcc, toAcc);
  if (!fromAcc || !toAcc) {
    out.textContent = 'Add a cash account in another fiat to exchange into.';
    return;
  }
  var line = fiatExchangeRateLine(fromAcc.ticker, toAcc.ticker, uiVal('t-qty', ''), uiVal('t-toqty', ''));
  out.textContent = line
    ? 'Rate: ' + line
    : 'Enter both amounts — the exchange rate is calculated from them.';
}

// The one recipient row an exchange stands for, in the shape the transfer
// submit path reads (readRecipientRows), or an error message.
function exchangeRecipientRows(st, fromAcc) {
  var toAcc = accountById(st, uiVal('t-toaccount', ''));
  if (!toAcc) return { error: 'Choose the cash account the money went to.' };
  if (!isCashKind(toAcc.kind)) return { error: 'Exchange only between cash accounts.' };
  var toTick = String(toAcc.ticker || '').toUpperCase();
  if (toAcc.id === fromAcc.id || toTick === String(fromAcc.ticker || '').toUpperCase()) {
    return { error: 'Pick an account in another fiat — same-fiat moves are Transfers.' };
  }
  var toQtyRaw = String(uiVal('t-toqty', '')).trim();
  var rx = Number(toQtyRaw);
  if (toQtyRaw === '' || !isFinite(rx) || rx <= 0) return { error: 'Enter what arrived in ' + toTick + ' (> 0).' };
  if (qtyOverPrecise(toQtyRaw, toTick, toAcc)) return { error: qtyPrecisionError(toTick, toAcc) };
  return {
    rows: [{
      kind: 'internal',
      accountId: toAcc.id,
      label: '',
      qty: '',
      fee: '',
      spend: true,
      toQty: toQtyRaw,
      toSymbol: toTick
    }]
  };
}

// --- Official rate comparison ---
// "0.45% · 4.48 RON less than at the official rate" (compact, for the card:
// "0.45% · cost 4.48 RON"). pct > 0 is the cost of the exchange; a negative
// spread means the owner got more than official.
function fiatSpreadText(spread, toSym, compact) {
  if (!spread) return '—';
  var sym = String(toSym || '').toUpperCase();
  var pct = Math.round(spread.pct * 100) / 100;
  if (pct === 0 || Math.abs(spread.diff) < 0.005) return compact ? '0.00%' : '0.00% · same as the official rate';
  var pctTxt = (pct < 0 ? '−' : '') + Math.abs(pct).toFixed(2) + '%';
  // Amounts read like the record's own (995.3 RON), to the cent.
  var amt = Math.round(Math.abs(spread.diff) * 100) / 100;
  var amtTxt = fmtQty(amt, sym) + ' ' + sym;
  if (compact) return pctTxt + ' · ' + (spread.diff > 0 ? 'cost ' : 'gained ') + amtTxt;
  return pctTxt + ' · ' + amtTxt + (spread.diff > 0 ? ' less' : ' more') + ' than at the official rate';
}

// Card label + value for the official rate: the source names the label
// ("ECB rate"; "Official rate" when two sources cross); the fixing date is
// added only when it is not the record's own date (weekend or holiday).
function fiatOfficialCardParts(official, fromSym, toSym, recordDate) {
  var labels = String(official.label || '').split(' + ');
  var names = [], dates = [];
  labels.forEach(function (l) {
    var p = l.split(' ');
    if (p[0] && names.indexOf(p[0]) === -1) names.push(p[0]);
    if (p[1] && p[1] !== String(recordDate || '').slice(0, 10) && dates.indexOf(p[1]) === -1) dates.push(p[1]);
  });
  var value = '1 ' + String(fromSym).toUpperCase() + ' = ' + fiatRateText(official.rate) + ' ' + String(toSym).toUpperCase();
  if (dates.length) value += ' (' + dates.map(function (d) { return fmtDateDmy(d); }).join(', ') + ')';
  return { label: names.length === 1 ? names[0] + ' rate' : 'Official rate', value: value };
}

// "1 EUR = 4.97510 RON (ECB 2025-03-04)".
function fiatOfficialText(official, fromSym, toSym) {
  if (!official) return '—';
  return '1 ' + String(fromSym).toUpperCase() + ' = ' + fiatRateText(official.rate) + ' ' + String(toSym).toUpperCase() + ' (' + official.label + ')';
}

// The form asks the official chain (fetchEcbRate) for both fiats against the
// main currency, exactly as saving locks them, so the form and the saved card
// show the same official rate. One request per day and pair (shared while in
// flight, cached once answered); a failure is not retried for a minute.
var fiatOfficialLookups = dict(); // "date|FROM|TO|MAIN" -> { state, value, at }
var FIAT_OFFICIAL_RETRY_MS = 60000;

function fiatOfficialLeg(date, sym, main) {
  if (sym === main) return Promise.resolve({ rate: 1, source: '1:1' });
  var hit = null;
  try { hit = getCachedRate(date, sym, main); } catch (e) { hit = null; }
  if (hit && fiatOfficialSourceLabel(hit.source) !== null) return Promise.resolve(hit);
  return fetchEcbRate(date, sym, main).then(function (r) {
    try { cacheRate(date, sym, main, r.rate, r.source); saveFxCache(); } catch (e) { /* display only */ }
    return { rate: r.rate, source: r.source };
  });
}

// Synchronous view of the lookup: { state: 'ok', value } | { state: 'pending' }
// | { state: 'fail' }. Starts the lookup when needed; `done` runs once it
// settles so the caller can repaint.
function fiatOfficialLookup(date, from, to, main, done) {
  var key = date + '|' + from + '|' + to + '|' + main;
  var cur = fiatOfficialLookups[key];
  if (cur && (cur.state !== 'fail' || Date.now() - cur.at < FIAT_OFFICIAL_RETRY_MS)) return cur;
  var entry = { state: 'pending', value: null, at: Date.now() };
  fiatOfficialLookups[key] = entry;
  Promise.all([fiatOfficialLeg(date, from, main), fiatOfficialLeg(date, to, main)]).then(function (legs) {
    var cross = fiatOfficialCross(legs[0], legs[1]);
    entry.state = cross ? 'ok' : 'fail';
    entry.value = cross;
    entry.at = Date.now();
  }, function () {
    entry.state = 'fail';
    entry.at = Date.now();
  }).then(function () { try { if (done) done(); } catch (e) { /* repaint only */ } });
  return entry;
}

// Official-rate line under the live rate: the official fixing for the
// record date and the spread against it.
function syncExchangeOfficial(fromAcc, toAcc) {
  var out = document.getElementById('t-exchange-official');
  if (!out) return;
  if (uiVal('t-side', '') !== 'exchange' || !fromAcc || !toAcc) { out.hidden = true; out.textContent = ''; return; }
  out.hidden = false;
  var raw = String(uiVal('t-date', '')).trim();
  var date = raw ? parseDateInput(raw) : todayStr();
  if (!date || !isValidDateStr(date) || isFutureDateStr(date)) {
    out.textContent = 'Official rate: enter a valid date to compare.';
    return;
  }
  var from = String(fromAcc.ticker || '').toUpperCase(), to = String(toAcc.ticker || '').toUpperCase();
  var main = String((peekState().settings || {}).mainCurrency || 'EUR').toUpperCase();
  var look = fiatOfficialLookup(date, from, to, main, function () { try { syncExchangePreview(); } catch (e) { /* ignore */ } });
  if (look.state === 'pending') { out.textContent = 'Official rate: looking up the fixing for this date…'; return; }
  if (look.state !== 'ok') { out.textContent = 'Official rate unavailable for this date — the spread shows once it can be fetched.'; return; }
  var text = 'Official: ' + fiatOfficialText(look.value, from, to);
  var spread = fiatExchangeSpread(uiVal('t-qty', ''), uiVal('t-toqty', ''), look.value.rate);
  if (spread) text += ' · Spread: ' + fiatSpreadText(spread, to);
  out.textContent = text;
}
