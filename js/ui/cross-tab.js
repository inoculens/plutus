'use strict';
// Several open tabs of the app share one localStorage. A change saved in
// another tab (a record, a pull from the drive, Clear all data) repaints
// this one, so it never shows, or acts on, an outdated ledger; tickers it
// has not priced yet fetch their prices at once. Sync settings changed
// elsewhere refresh the sync icon, notifications the bell. (Sync flows themselves take turns
// through syncWithTabLock.)

var crossTabWired = false;
var crossTabSymbols = '';

// Every ticker the state prices: record symbols plus account tickers.
function crossTabSymbolSig(st) {
  var seen = {};
  ((st && st.trades) || []).forEach(function (t) { if (t && t.symbol) seen[String(t.symbol).toUpperCase()] = true; });
  ((st && st.accounts) || []).forEach(function (a) { if (a && a.ticker) seen[String(a.ticker).toUpperCase()] = true; });
  return Object.keys(seen).sort().join('|');
}

// Reacts to a storage event from another tab. Returns what it did (tests).
function crossTabOnStorage(e) {
  if (!e) return 'ignored';
  // key null: the other tab cleared the whole origin storage.
  if (e.key === STORAGE_KEY || e.key === null) {
    var sig = '';
    try { sig = crossTabSymbolSig(peekState()); } catch (err) { sig = ''; }
    var priced = false;
    if (sig !== crossTabSymbols) {
      crossTabSymbols = sig;
      try { refreshPrices(); priced = true; } catch (err2) { priced = false; }
    }
    try { paintWhenIdle(); } catch (err3) { /* the next action repaints */ }
    return priced ? 'repainted+prices' : 'repainted';
  }
  if (e.key === SYNC_STORAGE_KEY) {
    try { syncRefreshHeaderIcon(); } catch (err4) { /* ignore */ }
    return 'sync-icon';
  }
  if (e.key === NOTIF_KEY) {
    try { notifReload(); } catch (err5) { /* ignore */ }
    return 'notifications';
  }
  return 'ignored';
}

function crossTabStart() {
  if (crossTabWired || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return false;
  crossTabWired = true;
  try { crossTabSymbols = crossTabSymbolSig(peekState()); } catch (e) { crossTabSymbols = ''; }
  window.addEventListener('storage', crossTabOnStorage);
  return true;
}
