'use strict';
// Account search: the magnifier of the home Accounts header. It opens into a
// field (search-field.js) and narrows the account cards by account name,
// ticker or transaction ID. A transaction ID finds every account its records
// touch (both sides of a transfer). Accounts folded into a card (group
// members, Lightning wallets) are searched too: the card that carries them
// shows. View-only and in-memory: nothing is stored or exported, and totals
// keep covering every account the asset filter shows.

var accountSearchQuery = '';
var accountSearchOpen = false; // field stays open across renders
var accountSearchRepaint = null; // repaints only the cards (renderAccounts)
var accountSearchRefocus = null; // { start, end } caret to restore after a rebuild
var accountSearchTimer = null;
// Part of a transaction ID matches from this many characters on. IDs are long
// random text, so a shorter piece (a ticker such as ADA is also valid hex)
// would match nearly every account. A complete ID matches at any length.
var ACCOUNT_SEARCH_MIN_ID = 6;

function accountSearchIdHit(txid, needle) {
  if (txid === undefined || txid === null) return false;
  var id = String(txid).trim().toLowerCase();
  if (id === '') return false;
  return id === needle || (needle.length >= ACCOUNT_SEARCH_MIN_ID && id.indexOf(needle) !== -1);
}

// ids[k] = the account ids holding needles[k] as a transaction ID: records'
// tx IDs (or the complete #A1B2C3 code a record card shows), plus the
// funding, splice and closing transactions of Lightning channels. One pass
// over the records whatever the number of needles.
function accountSearchTxAccounts(st, needles) {
  var hits = needles.map(function () { return dict(); });
  var codes = needles.map(function (n) { return /^#?[0-9a-f]{6}$/.test(n) ? '#' + n.replace('#', '') : ''; });
  var anyCode = codes.some(function (c) { return c !== ''; });
  function mark(k, id) { if (typeof id === 'string' && id !== '') hits[k][id] = true; }
  ((st && st.trades) || []).forEach(function (t) {
    if (!t) return;
    var code = anyCode ? tradeDisplayId(t).toLowerCase() : '';
    for (var k = 0; k < needles.length; k++) {
      if (!accountSearchIdHit(t.txid, needles[k]) && !(code !== '' && codes[k] === code)) continue;
      mark(k, t.accountId);
      transferSourceIds(t).concat(transferDestIds(t)).forEach(function (id) { mark(k, id); });
    }
  });
  lightningAllChannels(st).forEach(function (e) {
    var ch = e.channel || {};
    var ids = [ch.fundingTxid, ch.close && ch.close.txid];
    (ch.splices || []).forEach(function (s) { if (s) ids.push(s.fundingTxid); });
    for (var k = 0; k < needles.length; k++) {
      if (ids.some(function (id) { return accountSearchIdHit(id, needles[k]); })) mark(k, e.wallet.id);
    }
  });
  return hits;
}

// The accounts of `accounts` whose card matches the query: every typed word
// is found in the names, tickers or transaction IDs the card stands for, or
// the whole text is one transaction ID (bank references can hold spaces).
function filterAccountsBySearch(st, accounts, query) {
  var whole = String(query || '').trim().toLowerCase();
  if (whole === '') return (accounts || []).slice();
  var needles = whole.split(/\s+/);
  var words = needles.length;
  if (words > 1) needles.push(whole);
  var hits = accountSearchTxAccounts(st, needles);
  return (accounts || []).filter(function (acc) {
    var scope = [acc].concat(foldMembers(st, acc.id));
    function byId(k) { return scope.some(function (a) { return hits[k][a.id] === true; }); }
    if (words > 1 && byId(words)) return true;
    for (var k = 0; k < words; k++) {
      var text = scope.some(function (a) {
        return String(a.name || '').toLowerCase().indexOf(needles[k]) !== -1 ||
          String(a.ticker || '').toLowerCase().indexOf(needles[k]) !== -1;
      });
      if (!text && !byId(k)) return false;
    }
    return true;
  });
}

function runAccountSearchRepaint(now) {
  if (accountSearchTimer) { clearTimeout(accountSearchTimer); accountSearchTimer = null; }
  function go() {
    accountSearchTimer = null;
    accountPage = 0;
    if (typeof accountSearchRepaint === 'function') accountSearchRepaint();
    else render();
  }
  if (now) go();
  else accountSearchTimer = setTimeout(go, SEARCH_FIELD_DEBOUNCE_MS);
}

function clearAccountSearch() {
  accountSearchQuery = '';
  accountSearchOpen = false;
}

function buildAccountSearch() {
  return buildSearchField({
    wrapAttr: ['data-account-search', '1'],
    inputAttr: ['data-account-search-input', '1'],
    label: 'Search accounts',
    inputLabel: 'Search accounts by name, ticker or transaction ID',
    placeholder: 'Name, ticker or tx ID',
    query: accountSearchQuery,
    open: accountSearchOpen,
    onOpen: function (open) { accountSearchOpen = open; },
    onQuery: function (v) { accountSearchQuery = v; },
    repaint: runAccountSearchRepaint
  });
}

function accountSearchEmptyText(filtered) {
  return 'No accounts match this search' + (filtered ? ' within the active filter' : '') + '.' +
    (accountSearchQuery.trim().length < ACCOUNT_SEARCH_MIN_ID
      ? ' To find part of a transaction ID, type at least ' + ACCOUNT_SEARCH_MIN_ID + ' characters.' : '');
}

// Remember a focused search field before renderAccounts rebuilds the list.
function captureAccountSearchFocus(host) {
  accountSearchRefocus = captureSearchFocus(host, 'data-account-search-input', '1');
}

// After every paint, resize and selection change: size an open field to the
// room it has, and give focus back to a field focused before the rebuild.
function syncAccountSearch() {
  var at = accountSearchRefocus;
  accountSearchRefocus = null;
  try {
    var wrap = document.querySelector('#accounts .trade-search.is-open');
    if (!wrap) return;
    layoutSearchField(wrap);
    if (at) restoreSearchFocus(wrap.querySelector('[data-account-search-input]'), at);
  } catch (e) { /* ignore */ }
}

if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('resize', syncAccountSearch);
}
