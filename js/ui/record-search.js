'use strict';
// Record search: the magnifier left of the Trades Filter button. Closed it is
// a round icon button; opened it slides out into a search field (magnifier
// stays on the field's left) and narrows the account's record list to the
// records whose fields match every typed term: tx id, amounts, dates, type,
// symbols, notes, ledger labels, account names. View-only and in-memory per
// account, like the type filter: nothing is stored or exported.
//
// Typing repaints only the record list (account-detail.js registers the
// repaint), so the field keeps focus and the keyboard stays up. A full
// render() rebuilds the field; captureTradeSearchFocus / syncTradeSearch put
// focus and caret back on the new one. The field itself (magnifier, input,
// clear button, sizing) is shared with the home account search: search-field.js.

var tradeSearchByAccount = {}; // accountId -> raw query text
var tradeSearchOpenByAccount = {}; // accountId -> bool (field stays open across renders)
var tradeSearchRepaint = null; // { id, fn } list repaint of the open account
var tradeSearchRefocus = null; // { id, start, end } caret to restore after a rebuild
var tradeSearchTimer = null;
var tradeSearchHayCache = (typeof WeakMap === 'function') ? new WeakMap() : null;
// Stored keys that are bookkeeping, not something a reader would search for
// (attachment payloads can be large data: URLs; timestamps would make every
// year match every record).
var TRADE_SEARCH_SKIP_KEYS = { id: 1, attachment: 1, fxLock: 1, createdAt: 1, updatedAt: 1, txidDupOk: 1, sourceFeeAuto: 1, swapId: 1 };

function tradeSearchQueryFor(accountId) {
  if (typeof accountId !== 'string' || accountId === '') return '';
  var q = tradeSearchByAccount[accountId];
  return typeof q === 'string' ? q : '';
}

function clearTradeSearchState(accountId) {
  try { delete tradeSearchByAccount[accountId]; } catch (e) { /* ignore */ }
  try { delete tradeSearchOpenByAccount[accountId]; } catch (e) { /* ignore */ }
}

// Terms are whitespace-separated and all must match. Numeric terms also try
// the grouping-free and decimal-comma spellings, and drop a currency sign,
// so "€1,200.50", "1200.5" and "1200,50" all find the same amount.
function tradeSearchTerms(query) {
  var out = [];
  String(query || '').toLowerCase().split(/\s+/).forEach(function (raw) {
    if (!raw) return;
    var variants = [raw];
    var bare = raw.replace(/^[^\d.,+-]+|[^\d.,%]+$/g, '');
    if (bare && /^[+-]?[\d.,]*\d[\d.,]*%?$/.test(bare)) {
      bare = bare.replace(/^\+/, '').replace(/%$/, '');
      if (variants.indexOf(bare) === -1) variants.push(bare);
      var noGroup = bare.replace(/,/g, '');
      if (noGroup && variants.indexOf(noGroup) === -1) variants.push(noGroup);
      if (/^\d+,\d{1,2}$/.test(bare)) {
        var decComma = bare.replace(',', '.');
        if (variants.indexOf(decComma) === -1) variants.push(decComma);
      }
    }
    out.push(variants);
  });
  return out;
}

function tradeSearchNumberForms(n) {
  if (typeof n !== 'number' || !isFinite(n)) return '';
  var forms = [String(n)];
  var abs = Math.abs(n);
  if (abs !== Math.floor(abs)) forms.push(n.toFixed(2));
  try {
    forms.push(n.toLocaleString('en-US', { minimumFractionDigits: abs === Math.floor(abs) ? 0 : 2, maximumFractionDigits: 8 }));
  } catch (e) { /* toLocaleString without Intl options: plain forms only */ }
  return forms.join(' ');
}

function tradeSearchDateForms(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  if (!m) return '';
  var y = m[1], mo = m[2], d = m[3];
  var forms = [d + '/' + mo + '/' + y, d + '.' + mo + '.' + y, d + '-' + mo + '-' + y, mo + '/' + d + '/' + y];
  try { forms.push(fmtDateDmy(s)); } catch (e) { /* ignore */ }
  return forms.join(' ');
}

// Lower-cased text of everything a record shows or stores that a reader may
// type: walked generically so new record fields become searchable without
// touching this file. Cached per record object for the life of a paint.
function tradeSearchHaystack(t, nameById) {
  if (!t || typeof t !== 'object') return '';
  if (tradeSearchHayCache) {
    var hit = tradeSearchHayCache.get(t);
    if (typeof hit === 'string') return hit;
  }
  var parts = [];
  function nameOf(id) {
    if (typeof id !== 'string' || id === '' || typeof nameById !== 'function') return '';
    try { return String(nameById(id) || ''); } catch (e) { return ''; }
  }
  function walk(v, key, depth) {
    if (v === undefined || v === null || depth > 4) return;
    if (key && TRADE_SEARCH_SKIP_KEYS[key]) return;
    if (typeof v === 'number') { parts.push(tradeSearchNumberForms(v)); return; }
    if (typeof v === 'string') {
      if (v.length > 400) return;
      if (key && /accountid$/i.test(key)) { parts.push(nameOf(v)); return; }
      parts.push(v);
      if (key === 'date' || /date$/i.test(key || '')) parts.push(tradeSearchDateForms(v));
      if (/^[+-]?\d+(\.\d+)?$/.test(v.trim())) parts.push(tradeSearchNumberForms(Number(v)));
      return;
    }
    if (Array.isArray(v)) { v.forEach(function (x) { walk(x, key, depth + 1); }); return; }
    if (typeof v === 'object') {
      Object.keys(v).forEach(function (k) { walk(v[k], k, depth + 1); });
    }
  }
  walk(t, '', 0);
  try { parts.push(tradeTypeLabel(tradeUiType(t))); } catch (e) { /* ignore */ }
  try { parts.push(tradeDisplayId(t)); } catch (e) { /* ignore */ }
  var hay = parts.join(' \u0001 ').toLowerCase();
  if (tradeSearchHayCache) {
    try { tradeSearchHayCache.set(t, hay); } catch (e) { /* frozen keys: no cache */ }
  }
  return hay;
}

function filterTradesBySearch(trades, query, nameById) {
  var terms = tradeSearchTerms(query);
  if (!terms.length) return (trades || []).slice();
  return (trades || []).filter(function (t) {
    if (!t) return false;
    var hay = tradeSearchHaystack(t, nameById);
    for (var i = 0; i < terms.length; i++) {
      var any = false;
      for (var j = 0; j < terms[i].length; j++) {
        if (hay.indexOf(terms[i][j]) !== -1) { any = true; break; }
      }
      if (!any) return false;
    }
    return true;
  });
}

// Run the open account's list repaint (debounced while typing). Falls back
// to a full render when the list was never registered (should not happen).
function runTradeSearchRepaint(accountId, now) {
  if (tradeSearchTimer) { clearTimeout(tradeSearchTimer); tradeSearchTimer = null; }
  function go() {
    tradeSearchTimer = null;
    try { tradePageByAccount[accountId] = 0; } catch (e) { /* page clamps on paint */ }
    if (tradeSearchRepaint && tradeSearchRepaint.id === accountId && typeof tradeSearchRepaint.fn === 'function') {
      tradeSearchRepaint.fn();
      try { syncInfoDots(); } catch (e) { /* decorative */ }
      try { syncTradeHeadRows(); } catch (e) { /* decorative */ }
    } else {
      render();
    }
  }
  if (now) go();
  else tradeSearchTimer = setTimeout(go, SEARCH_FIELD_DEBOUNCE_MS);
}

function buildTradeSearch(acc) {
  var id = (acc && acc.id) || '';
  return buildSearchField({
    wrapAttr: ['data-trade-search', id],
    inputAttr: ['data-trade-search-input', id],
    label: 'Search records',
    inputLabel: 'Search records by tx id, amount, date or note',
    placeholder: 'Search records',
    query: tradeSearchQueryFor(id),
    open: !!tradeSearchOpenByAccount[id],
    onOpen: function (open) { tradeSearchOpenByAccount[id] = open; },
    onQuery: function (v) {
      if (v === '') { try { delete tradeSearchByAccount[id]; } catch (e) { /* ignore */ } }
      else tradeSearchByAccount[id] = v;
    },
    repaint: function (now) { runTradeSearchRepaint(id, now); }
  });
}

// Header arrangement, decided by measurement after every paint and resize:
// the single row (title, Select, selection slots … search, Filter, + Ledger,
// + Record) stays when it fits on one line AND leaves the field at least
// TRADE_SEARCH_MIN_ROOM_REM to open leftwards. Otherwise (phones, narrow
// windows) the head takes .search-top: the magnifier moves onto its own top
// row, right-aligned, where the field can open leftwards across the row;
// title + Select share the row below with Filter / + Ledger. The decision
// reads only fixed-size slots (the closed magnifier slot, the Select/Action
// slot sized to its wider face), never the search or selection state, so no
// click can flip it.
var TRADE_SEARCH_MIN_ROOM_REM = 12;
function layoutTradeHead(head) {
  if (!head || !head.getBoundingClientRect || !head.classList) return;
  var wrap = head.querySelector('.trade-search');
  if (!wrap || !wrap.getBoundingClientRect) { head.classList.remove('search-top'); return; }
  var was = head.classList.contains('search-top');
  if (was) head.classList.remove('search-top');
  var h = head.getBoundingClientRect();
  var w = wrap.getBoundingClientRect();
  if (!(h.width > 0) || !(w.width > 0)) { if (was) head.classList.add('search-top'); return; }
  var oneRow = true;
  var bound = h.left;
  var kids = head.children;
  for (var i = 0; i < kids.length; i++) {
    var k = kids[i];
    if (k === wrap || !k.getBoundingClientRect) continue;
    var r = k.getBoundingClientRect();
    if (!(r.width > 0) || !(r.height > 0)) continue;
    if (r.bottom <= w.top || r.top >= w.bottom) { oneRow = false; break; }
    // Controls before the slot bound the field (search comes after them in
    // the DOM, so a left edge before its own is "before").
    if (r.right <= w.left && r.right > bound) bound = r.right;
  }
  var room = w.right - (bound === h.left ? bound : bound + 0.6 * searchFieldRem());
  var stack = !oneRow || room < TRADE_SEARCH_MIN_ROOM_REM * searchFieldRem();
  if (stack) head.classList.add('search-top');
}

// Remember a focused search field before account-detail rebuilds the page.
function captureTradeSearchFocus(host, accountId) {
  var at = captureSearchFocus(host, 'data-trade-search-input', accountId);
  tradeSearchRefocus = at ? { id: accountId, start: at.start, end: at.end } : null;
}

// After every paint: pick the header arrangement, size open fields, and
// give focus + caret back to a field that was focused before the rebuild.
function syncTradeSearch() {
  var heads;
  try { heads = document.querySelectorAll('#account-detail .section-head.trades-head'); } catch (e) { heads = []; }
  for (var h = 0; h < heads.length; h++) layoutTradeHead(heads[h]);
  var wraps;
  try { wraps = document.querySelectorAll('#account-detail .trade-search.is-open'); } catch (e) { return; }
  for (var i = 0; i < wraps.length; i++) layoutSearchField(wraps[i]);
  var rf = tradeSearchRefocus;
  tradeSearchRefocus = null;
  if (!rf) return;
  try {
    var input = document.querySelector('#account-detail [data-trade-search-input="' + cssAttrValue(rf.id) + '"]');
    restoreSearchFocus(input, rf);
  } catch (e) { /* ignore */ }
}

if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('resize', function () {
    try { syncTradeSearch(); } catch (e) { /* ignore */ }
  });
}
