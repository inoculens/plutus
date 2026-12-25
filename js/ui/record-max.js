'use strict';
// Max buttons of the record form: they fill an amount with the most the
// account can spend on the record's date (js/data/max-spend.js). Only for
// amounts that leave an account: sell, swap, expense, fiat exchange,
// third-party handover, and each source of a transfer. A buy, an income or
// anything received draws on no balance Plutus knows, so there is no Max.
//
// A filled amount keeps following the record: the date sits below the amount
// in the form, so a new date, account or type fills it again. Typing in the
// field ends that. Saving still runs every guard.

var MAX_SPEND_SIDES = ['sell', 'expense', 'swap', 'exchange', 'custody-out'];

function maxButtonMarkup(id) {
  return '<button type="button" id="' + id + '" class="quiet fld-max-btn" title="Fill in the most this account can spend">Max</button>';
}

// A field Max can fill: { input, note, accountId, custody }.
function maxQtyField() {
  return {
    input: document.getElementById('t-qty'),
    note: document.getElementById('t-qty-max-note'),
    accountId: uiVal('t-account', ''),
    custody: uiVal('t-side', '') === 'custody-out'
  };
}

function maxSourceField(row) {
  var acc = row.querySelector('.src-account');
  return { input: row.querySelector('.src-qty'), note: row.querySelector('.max-note'), accountId: acc ? acc.value : '', custody: false };
}

function maxSourceFields() {
  var list = document.getElementById('t-source-list');
  return list ? Array.prototype.map.call(list.querySelectorAll('.src-row'), maxSourceField) : [];
}

function setMaxNote(field, text) {
  if (!field.note) return;
  field.note.textContent = text;
  field.note.hidden = !text;
}

function clearMaxField(field) {
  if (field.input) field.input.removeAttribute('data-max');
  setMaxNote(field, '');
}

function clearMaxFields() {
  [maxQtyField()].concat(maxSourceFields()).forEach(clearMaxField);
}

// The record's date as saving reads it (blank is today), or null.
function maxRecordDate() {
  var raw = String(uiVal('t-date', '')).trim();
  var iso = raw ? parseDateInput(raw) : todayStr();
  return iso && isValidDateStr(iso) && !isFutureDateStr(iso) ? iso : null;
}

// The stored records this save replaces: a swap is edited as its two legs.
function maxReplacedRecords(st) {
  if (!editingTradeId) return {};
  var edited = (st.trades || []).filter(function (t) { return t && t.id === editingTradeId; })[0];
  var pair = edited ? swapPairForTrade(st, edited) : null;
  return pair ? { slotId: pair.sell.id, dropId: pair.buy.id } : { slotId: editingTradeId };
}

// Why Max is less than the balance the owner sees, or nothing at all; ''
// when it is simply everything.
function maxSpendNote(res, acc, date, custody) {
  function amt(sc) {
    if (isLightningAccount(acc)) return fmtSats(exactNumOrStr(sc, res.dec));
    return exactToStringTrim(sc, res.dec) + ' ' + res.symbol; // as the field shows it
  }
  var when = fmtDateDmy(date);
  var others = res.others > 0n ? ' ' + amt(res.others) + ' held for others is left out.' : '';
  if (!(res.held > 0n)) {
    return acc.name + ' holds no ' + res.symbol + (custody ? ' for others' : (others ? ' of yours' : '')) + ' on ' + when + '.' + others;
  }
  var why = (res.later > 0n ? ' Later records use ' + amt(res.later) + ' of it.' : '') +
    (res.lent > 0n ? ' ' + amt(res.lent) + ' is lent out.' : '');
  if (why) why = 'Held on ' + when + ': ' + amt(res.held) + '.' + why;
  return ((res.max > 0n ? '' : 'Nothing left to spend. ') + why + others).trim();
}

// Fills a field. `again`: refilling after the date or account changed (an
// impossible amount empties the field instead of raising an error).
function fillMaxField(field, again) {
  if (!field.input) return;
  var st = peekState();
  var acc = accountById(st, field.accountId);
  var date = maxRecordDate();
  if (!acc || !date) {
    if (!again) tradeFormError(acc ? 'Enter a valid date first: Max is what the account can spend on that date.' : 'Choose the account first.');
    return;
  }
  var res = maxSpend(st, Object.assign({ accountId: acc.id, date: date, custody: field.custody }, maxReplacedRecords(st)));
  if (!res) return;
  var note = maxSpendNote(res, acc, date, field.custody);
  var text = maxSpendText(res);
  if (!text && !again) { tradeFormError(note); return; }
  field.input.value = text;
  field.input.setAttribute('data-max', '1');
  setMaxNote(field, note);
  if (text) tradeFormError(null);
}

// Refills every amount still set by Max (after a new date, account or type).
function refreshMaxFields() {
  var side = uiVal('t-side', '');
  var any = false;
  function follow(field, on) {
    if (!field.input || field.input.getAttribute('data-max') !== '1') return;
    any = true;
    if (on) fillMaxField(field, true); else clearMaxField(field);
  }
  follow(maxQtyField(), MAX_SPEND_SIDES.indexOf(side) !== -1);
  maxSourceFields().forEach(function (f) { follow(f, side === 'transfer'); });
  if (!any) return;
  syncTransferFeePreview();
  syncExchangePreview();
}

// Shows the quantity's Max button for the types that spend, and says in the
// field's info pill what it fills in. Runs after the type sync wrote the pill.
function syncMaxButton() {
  var on = MAX_SPEND_SIDES.indexOf(uiVal('t-side', '')) !== -1;
  var btn = document.getElementById('t-qty-max');
  if (btn) btn.hidden = !on;
  var pill = hintTextTarget(document.getElementById('t-qty-hint'));
  if (on && pill) {
    pill.textContent = pill.textContent + (uiVal('t-side', '') === 'custody-out'
      ? ' Max fills in everything held for others on the record date.'
      : ' Max fills in the most this account can spend on the record date and still cover its later records; money lent out is left out.');
  }
}

function wireMaxFields() {
  var btn = document.getElementById('t-qty-max');
  if (btn) btn.addEventListener('click', function () { fillMaxField(maxQtyField()); syncExchangePreview(); });
  var qty = document.getElementById('t-qty');
  if (qty) qty.addEventListener('input', function () { clearMaxField(maxQtyField()); });
  var date = document.getElementById('t-date');
  if (date) ['input', 'change'].forEach(function (ev) { date.addEventListener(ev, refreshMaxFields); });
}
