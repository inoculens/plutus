'use strict';
// Render loop: render() repaints everything from stored state;
// refreshPrices() fetches live prices then repaints (and schedules the next
// refresh, see schedulePriceRefresh); refreshDisplayRates()
// fills missing historical FX / execution prices, then repaints once.
// Repaints that land on their own (not from a user action) go through
// paintWhenIdle() so they never wipe a selection or an open editor.

// Generation guard: rapid fiat switches (or a slow first paint racing init's
// fetch) can leave two refreshes in flight; without a guard the STALE one may
// resolve last and paint live values in the wrong fiat (e.g. EUR numbers
// labeled RON against a correctly converted cost → a phantom ~200 RON loss
// on a 50 EUR trade). Only the latest request for the CURRENT main may write
// livePrices, banner, or repaint — anything older is quietly discarded.
var priceReqGen = 0;

// Prices keep themselves current and heal on their own:
// - a refresh that leaves live-priced symbols unknown schedules another one
//   on a backoff (PRICE_HEAL_DELAYS_MS), so the banner's promise that
//   numbers fill in automatically holds even after every source failed;
// - a successful one schedules the next in PRICE_REFRESH_EVERY_MS while the
//   tab is visible, so a page left open never shows an old price as live;
// - coming back online, or back to a tab whose prices are older than
//   PRICE_VISIBLE_STALE_MS, refreshes at once.
// One timer at a time; a hidden tab schedules nothing.
var PRICE_HEAL_DELAYS_MS = [15000, 30000, 60000, 120000, 300000];
var PRICE_REFRESH_EVERY_MS = 5 * 60000;
var PRICE_VISIBLE_STALE_MS = 60000;
var priceAutoTimer = null;
var priceHealStep = 0;
var pricesStillMissing = false; // the last settled refresh left a live price unknown
var lastPriceRefreshAt = 0;

function pricePageHidden() {
  try { return typeof document !== 'undefined' && !!document.hidden; } catch (e) { return false; }
}

function schedulePriceRefresh(stillMissing) {
  if (priceAutoTimer) { try { clearTimeout(priceAutoTimer); } catch (e) { /* ignore */ } priceAutoTimer = null; }
  pricesStillMissing = !!stillMissing;
  if (pricePageHidden()) return; // becoming visible refreshes (see startPriceAutoRefresh)
  var delay;
  if (stillMissing) {
    delay = PRICE_HEAL_DELAYS_MS[Math.min(priceHealStep, PRICE_HEAL_DELAYS_MS.length - 1)];
    priceHealStep++;
  } else {
    priceHealStep = 0;
    delay = PRICE_REFRESH_EVERY_MS;
  }
  priceAutoTimer = setTimeout(function () {
    priceAutoTimer = null;
    if (pricePageHidden()) return;
    try { refreshPrices(); } catch (e) { /* the next trigger retries */ }
  }, delay);
  if (priceAutoTimer && typeof priceAutoTimer.unref === 'function') { try { priceAutoTimer.unref(); } catch (e) { /* ignore */ } }
}

var priceAutoWired = false;
function startPriceAutoRefresh() {
  if (priceAutoWired || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  priceAutoWired = true;
  window.addEventListener('online', function () {
    priceHealStep = 0;
    // Hosts and quotes that failed while offline get a fresh chance.
    try { histNetReset(); histFailKeys = {}; } catch (e) { /* ignore */ }
    try { refreshPrices(); } catch (e) { /* ignore */ }
  });
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', function () {
      if (pricePageHidden()) {
        if (priceAutoTimer) { try { clearTimeout(priceAutoTimer); } catch (e) { /* ignore */ } priceAutoTimer = null; }
        return;
      }
      if (Date.now() - lastPriceRefreshAt > PRICE_VISIBLE_STALE_MS || pricesStillMissing) {
        try { refreshPrices(); } catch (e) { /* ignore */ }
      } else {
        schedulePriceRefresh(false);
      }
    });
  }
}

function refreshPrices() {
  lastPriceRefreshAt = Date.now();
  var st = loadState();
  var mainNow = st.settings.mainCurrency;
  // One entry per price identity (see "Price identity"): the bare ticker, or
  // KIND:SYM for a ticker held under several asset kinds.
  var syms = [];
  var kinds = {};
  function addPrice(sym, kind) {
    var up = String(sym || '').toUpperCase();
    if (!up) return;
    if (PRICE_COLLISIONS[up]) {
      var held = PRICE_KINDS_BY_SYMBOL[up] || {};
      Object.keys(held).forEach(function (k) {
        var key = priceKeyOf(up, k);
        if (syms.indexOf(key) === -1) syms.push(key);
        kinds[key] = k;
      });
      return;
    }
    if (syms.indexOf(up) === -1) syms.push(up);
    if (kind && !kinds[up]) kinds[up] = kind;
  }
  uniqueSymbols(st.trades).forEach(function (s) { addPrice(s); });
  (st.accounts || []).forEach(function (a) {
    if (!a) return;
    if (a.ticker) addPrice(a.ticker, a.kind);
    accountBalancePositions(a).forEach(function (position) {
      var ticker = position.assetTicker || a.ticker;
      var kind = position.assetKind || a.kind;
      if (ticker && !isCashKind(kind)) addPrice(ticker, kind);
    });
  });
  // Trade symbols inherit their account's kind (stock/commodity accounts fetch live).
  (st.trades || []).forEach(function (tr) {
    if (!tr || !tr.symbol || !tr.accountId) return;
    var a = accountById(st, tr.accountId);
    if (a && a.kind) addPrice(tr.symbol, a.kind);
  });
  if (!syms.length) {
    priceLoading = {};
    paintWhenIdle();
    if (priceAutoTimer) { try { clearTimeout(priceAutoTimer); } catch (e) { /* ignore */ } priceAutoTimer = null; }
    return Promise.resolve({});
  }
  var gen = ++priceReqGen;
  function isCurrent() {
    if (gen !== priceReqGen) return false; // superseded by a newer refresh
    try { return peekState().settings.mainCurrency === mainNow; }
    catch (e) { return false; }
  }
  // Loading paint: actionable symbols with no known price yet show the
  // loading placeholder (never an error) until this generation settles.
  // Painted synchronously so even slow proxy chains show "loading" at once.
  var loadingSyms = syms.filter(function (s) {
    if (isFinite(Number(livePrices[s])) && Number(livePrices[s]) > 0) return false;
    return isActionablePriceSymbol(s, kinds);
  });
  var loadingTouched = false;
  Object.keys(priceLoading).forEach(function (k) {
    if (loadingSyms.indexOf(k) === -1) { delete priceLoading[k]; loadingTouched = true; }
  });
  loadingSyms.forEach(function (s) {
    if (!priceLoading[s]) { priceLoading[s] = true; loadingTouched = true; }
  });
  if (loadingTouched) paintWhenIdle();
  earlyCryptoPaint(syms, kinds, mainNow, isCurrent);
  return refreshAllPrices(syms, mainNow, kinds).then(function (out) {
    if (!isCurrent()) return out; // stale: newer refresh owns livePrices + paint
    Object.keys(out).forEach(function (k) {
      var v = out[k];
      if (isFinite(Number(v)) && Number(v) > 0) { livePrices[k] = Number(v); delete priceLoading[k]; }
    });
    // Only symbols with a real live source can be "unreachable". Cash /
    // custom kinds and unmapped tickers are manual-by-design: they stay
    // unknown (—) without ever raising the price banner. An override that
    // is set yet still missing failed conversion, so it stays actionable.
    function isActionable(s) { return isActionablePriceSymbol(s, kinds); }
    var missing = syms.filter(function (s) { return !(isFinite(Number(livePrices[s])) && Number(livePrices[s]) > 0); });
    // The price of an asset not held changes no total: its failure is a
    // silent notification, never a banner (the refresh still heals it).
    var held = heldPriceKeys(st);
    var actionable = missing.filter(isActionable);
    if (!actionable.length) {
      notePriceSilence(syms, kinds, held, []);
      clearPriceBanner();
      paintWhenIdle();
      schedulePriceRefresh(false);
      return out;
    }
    // One gentle retry for transient failures (e.g. CoinGecko 429) before
    // telling the user anything — most hiccups heal within seconds.
    // Manual-by-design symbols are not retried: they would fail forever.
    return new Promise(function (res) { setTimeout(res, 2500); }).then(function () {
      if (!isCurrent()) return out; // main moved on during the wait: stay quiet
      return refreshAllPrices(actionable, mainNow, kinds);
    }).then(function (out2) {
      if (!isCurrent()) return out; // stale retry: discard, no paint, no banner
      Object.keys(out2).forEach(function (k) {
        var v = out2[k];
        if (isFinite(Number(v)) && Number(v) > 0) livePrices[k] = Number(v);
      });
      // Generation settled: nothing is "loading" anymore. Still-missing
      // actionable symbols become failed (placeholder + banner below).
      syms.forEach(function (s) { delete priceLoading[s]; });
      var stillMissing = syms.filter(function (s) { return !(isFinite(Number(livePrices[s])) && Number(livePrices[s]) > 0); });
      var actionableStill = stillMissing.filter(isActionable);
      var alarming = actionableStill.filter(function (s) { return !held || !!held[s]; });
      notePriceSilence(syms, kinds, held, actionableStill);
      if (alarming.length) {
        var detailLines = alarming.map(function (s) {
          var kp = splitPriceKey(s);
          var label = kp ? kp.sym + ' (' + kp.kind + ')' : s;
          return label + ' — ' + (lastPriceErrors[s] || 'price unavailable');
        });
        showBanner('Live prices are unreachable right now — your data is safe and numbers will fill in automatically.', 'info', {
          title: 'Price errors',
          lines: detailLines
        }, 'price');
      } else {
        clearPriceBanner();
      }
      paintWhenIdle();
      schedulePriceRefresh(actionableStill.length > 0);
      return out;
    });
  });
}

// Crypto settles in about a second; stock feeds can take several more when
// their relays are slow. With stocks in the portfolio, paint the crypto
// prices as soon as their consensus lands instead of waiting for the whole
// batch. Venue answers are shared with the full run (no extra requests), and
// the full run still owns errors and the banner.
function earlyCryptoPaint(syms, kinds, mainNow, isCurrent) {
  var hasStock = syms.some(function (s) {
    var kp = splitPriceKey(String(s).toUpperCase());
    var k = kp ? kp.kind : kinds[s];
    return typeof k === 'string' && k.toLowerCase() === 'stock';
  });
  if (!hasStock) return;
  var list = syms.filter(function (s) {
    if (splitPriceKey(String(s).toUpperCase())) return false;
    var k = kinds[s];
    if (k && String(k).toLowerCase() !== 'crypto') return false;
    if (!SYMBOL_MAP[s]) return false;
    try { if (priceOverrideEntry(s, k) !== null) return false; } catch (e) { return false; }
    return true;
  });
  if (!list.length) return;
  fetchCryptoConsensus(list, mainNow).then(function (res) {
    if (!isCurrent()) return;
    var changed = false;
    list.forEach(function (s) {
      var p = Number(res && res.prices && res.prices[s]);
      if (!isFinite(p) || p <= 0) return;
      priceCache[priceCacheKey(s, mainNow)] = { price: p, at: Date.now() };
      livePrices[s] = p;
      delete priceLoading[s];
      changed = true;
    });
    if (changed) paintWhenIdle();
  }, function () { /* the full run reports */ });
}

function render() {
  idlePaintSatisfied(); // this full paint covers any waiting background one
  var scrollNote = paintScrollNote(); // same-page repaints keep the position
  var st;
  try {
    st = loadState();
  } catch (e) {
    st = defaultState();
  }
  if (!st || !st.settings) st = defaultState();
  renderAccounts(st);
  try { renderHeroAlloc(st); } catch (e) { /* best-effort */ }
  syncTopbar(st);
  var ver = document.getElementById('app-ver');
  if (ver) {
    // The version number doubles as the repo link: paint only the text span
    // so the icon survives, and keep working if the markup ever loses it.
    var verText = ver.querySelector ? ver.querySelector('[data-ver-text]') : null;
    if (verText) verText.textContent = APP_VERSION;
    else ver.textContent = APP_VERSION;
  }
  route(); // show home or the routed account page
  refreshDisplayRates(st); // fill missing historical pairs, then repaint once
  try { syncInfoDots(); } catch (e) { /* hide decorative ⓘ where nothing overflows */ }
  try { syncTradeHeadRows(); } catch (e) { /* pinned-corner caps follow the wrap */ }
  paintScrollRestore(scrollNote);
}

// Fire-and-forget: fetch historical FX pairs AND historical execution prices
// the current paint still lacks, then repaint a single time. Never rejects;
// offline keeps the current paint (Exec rows show "—" until history lands).
function refreshDisplayRates(st) {
  if (!st || !st.settings) return;
  var main = st.settings.mainCurrency;
  var trades = st.trades;
  var kinds = {};
  try {
    (st.accounts || []).forEach(function (a) {
      if (a && a.ticker) kinds[String(a.ticker).toUpperCase()] = a.kind;
    });
    (trades || []).forEach(function (tr) {
      if (!tr || !tr.symbol || !tr.accountId) return;
      var s = String(tr.symbol).toUpperCase();
      if (kinds[s]) return;
      var a = accountById(st, tr.accountId);
      if (a && a.kind) kinds[s] = a.kind;
    });
  } catch (e) { kinds = {}; }
  try {
    try { fxFailedList = []; } catch (e) { /* ignore */ }
    var kindsByAccount = {};
    try {
      (st.accounts || []).forEach(function (a) {
        if (a && a.id) kindsByAccount[a.id] = (typeof a.kind === 'string') ? a.kind : '';
      });
    } catch (e) { kindsByAccount = {}; }
    var fills = [
      ensureDisplayRates(trades, main, kindsByAccount).catch(function () { return false; }),
      ensureDebtDisplayRates(st.accounts || [], main).catch(function () { return false; })
    ];
    var gf = [];
    try { gf = groupFillFiats(st); } catch (e) { gf = []; }
    gf.forEach(function (f) { fills.push(ensureDisplayRates(trades, f, kindsByAccount).catch(function () { return false; })); });
    fills.push(ensureHistoricalExec(trades, main, kinds).catch(function () { return false; }));
    Promise.all(fills).then(function (flags) {
      var changed = false;
      (flags || []).forEach(function (f) { if (f) changed = true; });
      try {
        var failed = fxFailedPairs();
        if (failed.length && !fxWarnedSession) {
          fxWarnedSession = true;
          var fm = fxFailedMessage(failed);
          showBanner(fm.msg, 'error', { title: fm.title, lines: fm.lines });
        }
      } catch (e) { /* the warning never breaks render */ }
      if (!changed) return;
      paintWhenIdle(function () {
        var s2;
        try {
          s2 = loadState();
        } catch (e) { return; }
        if (!s2 || !s2.settings) return;
        renderAccounts(s2);
        try { renderHeroAlloc(s2); } catch (e) { /* ignore */ }
        syncTopbar(s2);
        route();
        try { syncInfoDots(); } catch (e) { /* ignore */ }
      });
    }, function () { /* offline: keep current paint */ });
  } catch (e) { /* ignore */ }
}
