'use strict';
// Historical price cache (localStorage, bounded) with failure cooldowns and
// per-quote diagnostics.

// --- Historical execution prices (per-trade market reference) ---
// Exec. price resolution order per trade: (1) manual override from
// loadState().priceOverrides (wins, no network), (2) the trade's frozen
// execLock (stamped once at save time, converted to the display main at the
// historical ECB rate — never refetched), (3) cached historical price for
// (symbol, trade date, main), (4) network history — for mapped crypto the
// public Plutus daily archive first (one file serves every day), then
// Coinbase, CoinGecko /history, Kraken and Stooq; Yahoo or Stooq daily
// closes for stock and commodity accounts with up to 5-day walk-back for
// weekends/holidays — every request through histNetFetch
// (js/prices/fetch-guard.js), converted into the display
// main at the HISTORICAL ECB rate of the fixing date (never today's rate),
// (5) null when unknown (row shows "—", never 0). Never throws to the UI.
// Real price stays purely calculated (all-in converted total / qty); Exec is
// the reference-only market quote it is compared against.

// On disk (v2): {"v":2,"e":{"KEY":[price, source, interpolated 0|1, at]}},
// about half the size of the v1 object-per-entry form. v1 is read once and
// migrated.
var HISTCACHE_KEY = 'inoculens.histcache.v2';
var HISTCACHE_LEGACY_KEY = 'inoculens.histcache.v1';
// Entries kept in any case, and the ceiling no ledger can push past
// (localStorage room). Between the two, the cache grows to hold every quote
// the open ledger needs: evicting a quote that is still needed made it
// refetch on every paint, forever, once a ledger needed more than the cap.
var HISTCACHE_MAX = 5000;
var HISTCACHE_HARD_MAX = 20000;
var histPriceCache = null; // key "SYM|DATE|VS|kind" -> {price, source, interpolated, at}; lazy-loaded
var priceDataCacheRevision = 0;
// Quotes this session's ledger asked for (ensureHistoricalExec registers
// them): never evicted while the page is open.
var histNeeded = dict();

function histCacheKey(symbol, date, vs, kind) {
  return String(symbol).toUpperCase() + '|' + String(date).slice(0, 10) + '|' +
    String(vs).toUpperCase() + '|' + String(kind || '').toLowerCase();
}

function histNoteNeeded(key) {
  if (key) histNeeded[key] = true;
}

function histCacheEntryOk(e) {
  return !!e && typeof e === 'object' && isFinite(Number(e.price)) && Number(e.price) > 0;
}

// Text on disk -> in-memory map. Accepts v2 and the legacy v1 shape.
function histCacheDecode(raw) {
  var out = {};
  var parsed = null;
  try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
  if (parsed.v === 2 && parsed.e && typeof parsed.e === 'object' && !Array.isArray(parsed.e)) {
    Object.keys(parsed.e).forEach(function (k) {
      var r = parsed.e[k];
      if (!Array.isArray(r)) return;
      var e = { price: Number(r[0]), source: String(r[1] == null ? '' : r[1]), interpolated: r[2] === 1 || r[2] === true, at: Number(r[3]) || 0 };
      if (histCacheEntryOk(e)) out[k] = e;
    });
    return out;
  }
  Object.keys(parsed).forEach(function (k) {
    if (histCacheEntryOk(parsed[k])) out[k] = parsed[k];
  });
  return out;
}

function histCacheEncode(store) {
  var e = {};
  Object.keys(store || {}).forEach(function (k) {
    var v = store[k];
    if (!histCacheEntryOk(v)) return;
    e[k] = [Number(v.price), String(v.source || ''), v.interpolated ? 1 : 0, Number(v.at) || 0];
  });
  return JSON.stringify({ v: 2, e: e });
}

function loadHistCache(reload) {
  if (histPriceCache !== null && !reload) return histPriceCache;
  histPriceCache = {};
  var migrate = false;
  try {
    if (typeof localStorage !== 'undefined') {
      var raw = localStorage.getItem(HISTCACHE_KEY);
      if (raw === null || raw === undefined) {
        raw = localStorage.getItem(HISTCACHE_LEGACY_KEY);
        migrate = raw !== null && raw !== undefined;
      }
      if (raw) histPriceCache = histCacheDecode(raw);
    }
  } catch (e) { histPriceCache = {}; }
  if (migrate) {
    try {
      localStorage.setItem(HISTCACHE_KEY, histCacheEncode(histPriceCache));
      localStorage.removeItem(HISTCACHE_LEGACY_KEY);
    } catch (e) { /* memory copy still works; the next save retries */ }
  }
  return histPriceCache;
}

// Room for the cache right now: HISTCACHE_MAX, or every needed quote plus a
// quarter of headroom, never past HISTCACHE_HARD_MAX.
function histCacheCap(store) {
  var needed = 0;
  Object.keys(store || {}).forEach(function (k) { if (histNeeded[k]) needed++; });
  return Math.min(HISTCACHE_HARD_MAX, Math.max(HISTCACHE_MAX, Math.ceil(needed * 1.25)));
}

// Over the cap: keep the quotes the ledger needs first, then the most
// recently fetched. Returns the store to keep (the same object when nothing
// had to go).
function histCacheTrim(store) {
  var keys = Object.keys(store || {});
  var cap = histCacheCap(store);
  if (keys.length <= cap) return store;
  keys.sort(function (a, b) {
    var na = histNeeded[a] ? 1 : 0;
    var nb = histNeeded[b] ? 1 : 0;
    if (na !== nb) return nb - na;
    return (Number(store[b] && store[b].at) || 0) - (Number(store[a] && store[a].at) || 0);
  });
  var out = {};
  keys.slice(0, cap).forEach(function (k) { out[k] = store[k]; });
  return out;
}

function saveHistCache() {
  priceDataCacheRevision++;
  try {
    if (typeof localStorage !== 'undefined') {
      histPriceCache = histCacheTrim(histPriceCache || {});
      localStorage.setItem(HISTCACHE_KEY, histCacheEncode(histPriceCache));
    }
  } catch (e) { /* private mode / quota: memory cache still works */ }
  try { priceDataScheduleUpload(); } catch (e2) { /* cache persistence must not break quote lookup */ }
}

// Gives localStorage room back to the portfolio itself: drops the persisted
// copy of this rebuildable cache (the memory copy stays for this session).
function histCacheReleaseStorage() {
  try {
    if (typeof localStorage === 'undefined') return false;
    var had = localStorage.getItem(HISTCACHE_KEY) !== null || localStorage.getItem(HISTCACHE_LEGACY_KEY) !== null;
    localStorage.removeItem(HISTCACHE_KEY);
    localStorage.removeItem(HISTCACHE_LEGACY_KEY);
    return had;
  } catch (e) { return false; }
}

// Keys that failed recently (network/429/dead source): later passes skip
// them until a short cooldown lapses, so one outage doesn't hammer the price
// APIs on every render (which also starves the live-price quota) — but unlike
// a session pin, a later render or a timed retry still heals the row.
var histFailKeys = {}; // key -> {fails, at}
var HIST_FAIL_MAX = 5;
function histCooldownMs(fails) {
  return Math.min(60000 * Math.pow(2, Math.max(0, (fails || 1) - 1)), 300000);
}
function histBlocked(key) {
  var f = histFailKeys[key];
  if (!f) return false;
  if ((f.fails || 0) >= HIST_FAIL_MAX) return true;
  return (Date.now() - (f.at || 0)) < histCooldownMs(f.fails);
}
function histNoteFail(key) {
  var f = histFailKeys[key] || { fails: 0, at: 0 };
  f.fails = (f.fails || 0) + 1;
  f.at = Date.now();
  histFailKeys[key] = f;
  histRetryLater(key);
}
// Timed retry so an open page heals without waiting for the next render.
// Bounded by HIST_FAIL_MAX; each attempt re-caches and repaints on success.
function histRetryLater(key) {
  var f = histFailKeys[key];
  if (!f || (f.fails || 0) >= HIST_FAIL_MAX) return;
  var delay = histCooldownMs(f.fails);
  setTimeout(function () {
    try {
      var parts = String(key).split('|');
      if (parts.length !== 4) return;
      if (histInflight[key] || histBlocked(key)) return;
      var hit = null;
      try { hit = getHistCached(parts[0], parts[1], parts[2], parts[3]); } catch (e) { hit = null; }
      if (hit) { try { delete histFailKeys[key]; } catch (e) { /* ignore */ } return; }
      histInflight[key] = true;
      fetchHistoricalPrice(parts[0], parts[1], parts[2], (parts[3] === 'stock' || parts[3] === 'commodity') ? parts[3] : undefined).then(function (r) {
        delete histInflight[key];
        var price = (r && typeof r === 'object') ? r.price : r;
        if (isFinite(Number(price)) && Number(price) > 0) {
          try {
            setHistCached(parts[0], parts[1], parts[2], parts[3], Number(price),
              (r && typeof r === 'object' && r.day) ? ('Stooq-' + r.day) : 'history',
              (r && typeof r === 'object') ? !!r.interpolated : false);
            saveHistCache();
          } catch (e) { /* ignore */ }
          try { delete histFailKeys[key]; } catch (e) { /* ignore */ }
          try { paintWhenIdle(); } catch (e) { /* ignore */ }
        } else { histNoteFail(key); }
      }, function () { delete histInflight[key]; histNoteFail(key); });
    } catch (e) { /* ignore */ }
  }, delay);
}

// History fetches currently in flight, by the same key: shared by
// freezeExecLock + ensureHistoricalExec so a save and its first repaint never
// fire duplicate CoinGecko calls for the same quote (duplicate bursts are
// what trip the free-tier rate limit, leaving both with nothing and the row
// on "—"). Entries are removed on settle; also reset with the cache.
var histInflight = {};

// Last per-quote history failure, in plain words (session-only): attached
// to the fee-rate tooltip so a failed lookup names its cause.
var histDiag = {}; // key(sym|day|vs|crypto) -> text
function histDiagNote(sym, day, vs, text) {
  try {
    var k = String(sym || '').toUpperCase() + '|' + String(day || '').slice(0, 10) + '|' + String(vs || '').toUpperCase() + '|crypto';
    var prev = histDiag[k];
    histDiag[k] = prev ? (prev + '; ' + text) : String(text);
  } catch (e) { /* ignore */ }
}
function histDiagClear(sym, day, vs) {
  try { delete histDiag[String(sym || '').toUpperCase() + '|' + String(day || '').slice(0, 10) + '|' + String(vs || '').toUpperCase() + '|crypto']; } catch (e) { /* ignore */ }
}
// A lookup made under another market ticker (MATIC's days for a POL account)
// reports its causes under the account's own ticker too.
function histDiagCopy(fromSym, toSym, day, vs) {
  try {
    var tail = '|' + String(day || '').slice(0, 10) + '|' + String(vs || '').toUpperCase() + '|crypto';
    var src = histDiag[String(fromSym || '').toUpperCase() + tail];
    var dst = String(toSym || '').toUpperCase() + tail;
    if (src) histDiag[dst] = src; else delete histDiag[dst];
  } catch (e) { /* ignore */ }
}
function getHistCached(symbol, date, vs, kind) {
  var c = loadHistCache()[histCacheKey(symbol, date, vs, kind)];
  if (c && isFinite(Number(c.price)) && Number(c.price) > 0) {
    return { price: Number(c.price), source: String(c.source || ''), interpolated: !!c.interpolated };
  }
  return null;
}

function setHistCached(symbol, date, vs, kind, price, source, interpolated) {
  if (!isFinite(Number(price)) || Number(price) <= 0) return;
  loadHistCache()[histCacheKey(symbol, date, vs, kind)] = {
    price: Number(price), source: String(source || ''), interpolated: !!interpolated, at: Date.now()
  };
}
