'use strict';
// Record form, fiat exchange: the Exchange type of cash accounts. The owner
// enters what left this account and what arrived in the other fiat account;
// the rate they got is derived from the two amounts and shown live. Saving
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
  if (side !== 'exchange') { out.hidden = true; out.textContent = ''; return; }
  var st = peekState();
  var fromAcc = accountById(st, uiVal('t-account', ''));
  var toAcc = accountById(st, uiVal('t-toaccount', ''));
  out.hidden = false;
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
