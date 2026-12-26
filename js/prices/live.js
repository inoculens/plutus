'use strict';
// Live price orchestration: fetchLivePrice (single symbol) and refreshAllPrices
// (batch). Both shapes are established contracts — extend, don't reshape.

var lastPriceErrors = {}; // sym -> short reason for the latest refreshAllPrices run (feeds the error-details popup)
var STOCK_TOKEN_HEDGE_MS = 2500;

function cachedFreshPrice(sym, cur) {
  var key = priceCacheKey(sym, cur);
  var c = priceCache[key];
  if (c && (Date.now() - c.at) < PRICE_CACHE_TTL_MS && isFinite(Number(c.price)) && Number(c.price) > 0) {
    return Number(c.price);
  }
  return null;
}

function fetchLivePrice(symbol, vs, kind) {
  var sym = String(symbol || '').trim().toUpperCase();
  var cur = priceDefaultVs(vs);
  cur = String(cur).trim().toUpperCase();
  if (MAIN_CURRENCIES.indexOf(cur) === -1 && ['USDC', 'USDT', 'DAI'].indexOf(cur) === -1) cur = 'EUR';
  var key = priceCacheKey(sym, cur);
  var cached = priceCache[key];
  // (1) Manual override wins — no market network. A legacy bare number is
  // denominated in the requested fiat (old behavior); a fiat-tagged override
  // converts at the CURRENT rate (it stands in for the live price), and
  // resolves unknown — never mislabeled — when conversion fails.
  var ovEntry = null;
  try { ovEntry = priceOverrideEntry(sym, kind); } catch (e) { ovEntry = null; }
  if (ovEntry !== null) {
    if (!ovEntry.vs || ovEntry.vs === cur) return Promise.resolve(ovEntry.price);
    var ovCached = priceCache[key];
    return fetchSpotFxRate(todayStr(), ovEntry.vs, cur).then(function (r) {
      var v = ovEntry.price * Number(r.rate);
      if (!isFinite(v) || v <= 0) return cachedPriceOf(ovCached);
      priceCache[key] = { price: v, at: Date.now() };
      return v;
    }, function () {
      return cachedPriceOf(ovCached);
    });
  }
  var kd = (typeof kind === 'string') ? kind.trim().toLowerCase() : '';
  if (kd === 'stock') return fetchStockPrice(sym, cur);
  if (kd === 'commodity') return fetchCommodityPrice(sym, cur);
  // Cash in the display fiat is worth 1 by definition — no network, no
  // override needed (a manual override above still wins when set).
  if (kd === 'cash' && sym === cur) {
    priceCache[key] = { price: 1, at: Date.now() };
    return Promise.resolve(1);
  }
  if (kd === 'custom' || kd === 'cash') return Promise.resolve(null);
  // (3a) Unknown ticker: null immediately, never throws, no network.
  if (!SYMBOL_MAP[sym]) return Promise.resolve(null);
  // (3b) Fresh cache (60s), then the multi-venue consensus; a failed run
  // falls back to a recent cached price or null.
  var fresh = cachedFreshPrice(sym, cur);
  if (fresh !== null) return Promise.resolve(fresh);
  return fetchCryptoConsensus([sym], cur).then(function (res) {
    var p = Number(res && res.prices && res.prices[sym]);
    if (isFinite(p) && p > 0) {
      priceCache[key] = { price: p, at: Date.now() };
      delete lastPriceQuiet[sym];
      return p;
    }
    var quiet = quietPriceOf(res, sym);
    return quiet !== null ? quiet : cachedPriceOf(cached);
  });
}

// The last traded price of a coin that did not trade lately (see
// consensusQuietQuote), or null. Notes its age for the silent notification;
// never cached, so it is never mistaken for a live price.
function quietPriceOf(res, sym) {
  var q = res && res.quiet ? res.quiet[sym] : null;
  if (!q || !isFinite(Number(q.price)) || Number(q.price) <= 0) return null;
  lastPriceQuiet[sym] = q.at;
  return Number(q.price);
}

// Public entry. Plain tickers resolve exactly as before. Kind-qualified keys
// (STOCK:W, CRYPTO:W -- see "Price identity") are resolved per kind so two
// assets sharing a ticker are fetched, cached and returned separately; the
// result stays one flat object, qualified entries keyed by their KIND:SYM.
function refreshAllPrices(symbols, vs, kinds) {
  var plain = [];
  var groups = {}; // kind -> [sym]
  var qualified = false;
  (symbols || []).forEach(function (s) {
    var up = String(s === undefined || s === null ? '' : s).toUpperCase();
    var parts = splitPriceKey(up);
    if (!parts) { plain.push(s); return; }
    qualified = true;
    if (!groups[parts.kind]) groups[parts.kind] = [];
    if (groups[parts.kind].indexOf(parts.sym) === -1) groups[parts.kind].push(parts.sym);
  });
  if (!qualified) return refreshAllPricesCore(symbols, vs, kinds);
  var merged = {};
  var mergedErrors = {};
  // Sequential: each core run reports its errors through lastPriceErrors.
  var chain = plain.length
    ? refreshAllPricesCore(plain, vs, kinds).then(function (out) {
        Object.keys(out).forEach(function (k) { merged[k] = out[k]; });
        Object.keys(lastPriceErrors).forEach(function (k) { mergedErrors[k] = lastPriceErrors[k]; });
      })
    : Promise.resolve();
  Object.keys(groups).forEach(function (kind) {
    chain = chain.then(function () {
      return refreshAllPricesCore(groups[kind], vs, function () { return kind; }).then(function (out) {
        var errs = lastPriceErrors;
        groups[kind].forEach(function (sym) {
          var key = kind.toUpperCase() + ':' + sym;
          if (Object.prototype.hasOwnProperty.call(out, sym)) merged[key] = out[sym];
          if (errs && errs[sym]) mergedErrors[key] = errs[sym];
        });
      });
    });
  });
  return chain.then(function () { lastPriceErrors = mergedErrors; return merged; });
}

function refreshAllPricesCore(symbols, vs, kinds) {
  var cur = priceDefaultVs(vs);
  var seen = {};
  var uniq = [];
  (symbols || []).forEach(function (s) {
    var sym = String(s || '').toUpperCase();
    if (!sym || seen[sym]) return;
    seen[sym] = true;
    uniq.push(sym);
  });
  function kindFor(sym) { return kindOfSymbol(kinds, sym); }
  var out = {};
  var errors = {};
  var crypto = [];
  var stocks = [];
  var commodities = [];
  var ovConvJobs = [];
  uniq.forEach(function (sym) {
    // Manual override wins — no market network. Legacy bare numbers are
    // denominated in the requested fiat; fiat-tagged overrides convert at the
    // current rate (or resolve unknown when conversion fails — never
    // mislabeled).
    var ovE = null;
    try { ovE = priceOverrideEntry(sym, kindFor(sym)); } catch (e) { ovE = null; }
    if (ovE !== null) {
      if (!ovE.vs || ovE.vs === cur) { out[sym] = ovE.price; return; }
      ovConvJobs.push({ sym: sym, price: ovE.price, vs: ovE.vs });
      return;
    }
    var kd = (typeof kindFor(sym) === 'string') ? kindFor(sym).trim().toLowerCase() : '';
    if (kd === 'stock') { stocks.push(sym); return; }
    if (kd === 'commodity') {
      if (!hasCommoditySource(sym)) {
        out[sym] = null;
        errors[sym] = 'no live source mapped — add a manual override in Settings';
        return;
      }
      commodities.push(sym);
      return;
    }
    // Cash in the display fiat is worth 1 by definition — no network, no
    // override needed (an override above already won when set).
    if (kd === 'cash' && sym === String(cur).toUpperCase()) { out[sym] = 1; return; }
    if (kd === 'custom' || kd === 'cash') {
      out[sym] = null;
      errors[sym] = 'manual price only — add an override in Settings';
      return;
    }
    if (!SYMBOL_MAP[sym]) {
      out[sym] = null;
      errors[sym] = 'no live source mapped — add a manual override in Settings';
      return;
    }
    var fresh = cachedFreshPrice(sym, cur);
    if (fresh !== null) { out[sym] = fresh; return; }
    crypto.push(sym);
  });
  var jobs = [];
  if (ovConvJobs.length) {
    jobs.push(Promise.all(ovConvJobs.map(function (j) {
      return fetchSpotFxRate(todayStr(), j.vs, cur).then(function (r) {
        var v = j.price * Number(r.rate);
        if (isFinite(v) && v > 0) {
          out[j.sym] = v;
          priceCache[priceCacheKey(j.sym, cur)] = { price: v, at: Date.now() };
        } else {
          out[j.sym] = null;
          errors[j.sym] = 'manual override could not convert to ' + cur + ' — try a manual override in ' + cur + ' under Settings';
        }
        return true;
      }, function () {
        var c = cachedPriceOf(priceCache[priceCacheKey(j.sym, cur)]);
        if (c !== null) out[j.sym] = c;
        else {
          out[j.sym] = null;
          errors[j.sym] = 'manual override unreachable in ' + cur + ' (ECB) — try a manual override in ' + cur + ' under Settings';
        }
        return false;
      });
    })).then(function () { /* mapped into out/errors above */ }));
  }
  if (crypto.length) {
    jobs.push(fetchCryptoConsensus(crypto, cur).then(function (res) {
      crypto.forEach(function (sym) {
        var key = priceCacheKey(sym, cur);
        var p = Number(res.prices[sym]);
        if (isFinite(p) && p > 0) {
          out[sym] = p;
          priceCache[key] = { price: p, at: Date.now() };
          delete lastPriceQuiet[sym];
          return;
        }
        var quiet = quietPriceOf(res, sym);
        if (quiet !== null) { out[sym] = quiet; return; }
        var c = cachedPriceOf(priceCache[key]);
        if (c !== null) { out[sym] = c; return; }
        out[sym] = null;
        errors[sym] = res.reached
          ? 'no live quote from any of ' + liveVenuesFor(marketSymbolOn(sym, '')).length + ' price sources — try a manual override in Settings'
          : 'no price source reachable (' + res.asked + ' tried) — try a manual override in Settings';
      });
    }));
  }
  if (stocks.length) {
    // First resolve verified tokenized-equity markets directly, independent
    // of Yahoo/proxy infrastructure. Only misses proceed to the batched CNBC
    // quote and the legacy Yahoo fallback.
    var stockFetch = (typeof window !== 'undefined' && window.fetch) ? window.fetch.bind(window) : null;
    var exchangeJobs = stocks.map(function (sym) {
      return fetchStockExchangeUsd(sym, stockFetch).then(function (usd) {
        if (!isFinite(Number(usd)) || Number(usd) <= 0) return;
        return convertStockQuote(sym, usd, 'USD', cur).then(function (price) {
          if (isFinite(Number(price)) && Number(price) > 0) out[sym] = Number(price);
        });
      });
    });
    jobs.push(Promise.all(exchangeJobs).then(function () {
      var missing = stocks.filter(function (sym) {
        return !(isFinite(Number(out[sym])) && Number(out[sym]) > 0);
      });
      return fetchBatchCnbc(missing, stockFetch).then(function (map) {
        var per = missing.map(function (sym) {
          var q = map && map[sym];
          var quote = q
            ? convertStockQuote(sym, q.price, q.currency, cur)
            : fetchStockYahoo(sym, cur, stockFetch);
          return quote.then(function (price) {
            if (isFinite(Number(price)) && Number(price) > 0) {
              out[sym] = Number(price);
              delete errors[sym];
            }
          });
        });
        // Hedge: when the official sources are still busy after a few
        // seconds (dead relays waiting out their timeouts), the token
        // markets are asked meanwhile, so a fallback costs no extra wait.
        var tokenHedge = null;
        var hedgeTimer = setTimeout(function () {
          var open = missing.filter(function (sym) { return !(isFinite(Number(out[sym])) && Number(out[sym]) > 0); });
          if (open.length) tokenHedge = fetchStockTokenPrices(open);
        }, STOCK_TOKEN_HEDGE_MS);
        if (hedgeTimer && typeof hedgeTimer.unref === 'function') { try { hedgeTimer.unref(); } catch (e) { /* ignore */ } }
        return Promise.all(per).then(function () {
          try { clearTimeout(hedgeTimer); } catch (e) { /* ignore */ }
          // Every official source missed: tokenized shares on crypto
          // exchanges, then a recent cached price, else unknown.
          var still = missing.filter(function (sym) { return !(isFinite(Number(out[sym])) && Number(out[sym]) > 0); });
          if (!still.length) return;
          return (tokenHedge || fetchStockTokenPrices(still)).then(function (usd) {
            return Promise.all(still.map(function (sym) {
              var u = Number(usd[sym]);
              var conv = (isFinite(u) && u > 0) ? convertStockQuote(sym, u, 'USD', cur) : Promise.resolve(null);
              return conv.then(function (price) {
                if (isFinite(Number(price)) && Number(price) > 0) {
                  out[sym] = Number(price);
                  delete errors[sym];
                  return;
                }
                var cachedStock = cachedPriceOf(priceCache[priceCacheKey('STOCK:' + sym, cur)]);
                if (cachedStock !== null) {
                  out[sym] = cachedStock;
                  delete errors[sym];
                } else {
                  out[sym] = null;
                  errors[sym] = 'stock feed unreachable — try a manual override in Settings';
                }
              });
            }));
          });
        });
      });
    }));
  }
  commodities.forEach(function (sym) {
    jobs.push(fetchLivePrice(sym, cur, 'commodity').then(function (p) {
      if (isFinite(Number(p)) && Number(p) > 0) out[sym] = Number(p);
      else { out[sym] = null; errors[sym] = 'commodity feed unreachable — try a manual override in Settings'; }
    }));
  });
  return Promise.all(jobs).then(function () { lastPriceErrors = errors; return out; });
}
