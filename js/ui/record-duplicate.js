'use strict';
// Duplicate a record: the button next to Edit on a record card. It opens the
// Add record form filled with the record's values; nothing is stored until
// the owner saves. The save is the one of any new record (js/ui/record-submit.js):
// new ids (so a new FIFO #), today's checks on balances, and the duplicate
// transaction ID question when the ID is already on another record.

// Every card has the button. A Lightning channel or routing record opens the
// channel form filled as a new event (openChannelForm, opts.copyOf). Cash
// accounts no longer take buys and sells: a copy of an old one starts as the
// income or expense it is in the cash book.
function duplicateCashType(type) {
  if (type === 'buy') return 'income';
  return (type === 'sell' || type === 'swap') ? 'expense' : type;
}

// Note of the copy: which record it came from (the # on that card), then the
// original's own note. A copy of a copy names only its direct original.
function duplicateNote(t, note) {
  var own = String(note || '').replace(/^\s*Duplicate of #[0-9A-F]{6}(?![0-9A-Za-z])\s*(?:·\s*)?/, '').trim();
  return 'Duplicate of ' + tradeDisplayId(t) + (own ? ' · ' + own : '');
}

function openDuplicateTrade(tradeId) { openStoredTrade(tradeId, true); }

function duplicateTradeButton(t) {
  var b = document.createElement('button');
  b.type = 'button';
  b.className = 'quiet trade-copy';
  b.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  b.title = 'Duplicate record';
  b.setAttribute('data-duplicate', t.id);
  b.setAttribute('aria-label', 'Duplicate record ' + String(t.symbol || '') + ' ' + fmtDateDmy(t.date || ''));
  b.addEventListener('click', function () { openDuplicateTrade(t.id); });
  return b;
}
