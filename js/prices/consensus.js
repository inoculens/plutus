'use strict';
// Live crypto prices from many venues at once (js/prices/venues.js), merged
// into one price per symbol. No single API, CDN or region block can leave a
// price unknown while any other venue still answers, and no single bad quote
// (a stale, thin or misidentified market) can move it.
//
// One run per refresh:
// - Tier 1 venues (Kraken, Coinbase, CoinGecko, DefiLlama, Binance) are
//   asked at once. A symbol is settled once CONSENSUS_QUORUM independent
//   venues agree on it.
// - Symbols still short of CONSENSUS_MIN_AGREE agreeing venues when tier 1
//   has answered (or after CONSENSUS_TIER2_AFTER_MS) are asked from tier 2
//   (Coinbase Exchange, OKX, Crypto.com, Gate, Bitget, Bitvavo, Gemini).
// - The run ends when every venue asked has answered, when every symbol is
//   settled, or at CONSENSUS_DEADLINE_MS with whatever has arrived.
// Stablecoin quotes are converted with the USDT/USD and USDC/USD rates read
// from the same answers, so a USDT-quoted price is not taken at a parity it
// does not trade at; fiat conversions use official rates (ECB first). A quote older than
// CONSENSUS_MAX_AGE_MS is dropped, never shown as live.

var CONSENSUS_AGREE = 0.015;           // quotes within 1.5% of the middle agree
var CONSENSUS_QUORUM = 3;              // agreeing venues that settle a symbol
var CONSENSUS_MIN_AGREE = 2;           // fewer than this asks tier 2
var CONSENSUS_MAX_AGE_MS = 30 * 60000; // older timestamped quotes are dropped
var CONSENSUS_TIER2_AFTER_MS = 2500;
var CONSENSUS_DEADLINE_MS = 12000;

// A coin that has not traded lately has no fresh quote anywhere, which is not
// an outage: its last traded price is used instead (owner rule), as
// `quiet[SYM] = {price, at}`. Only when the sources answered: an aggregator
// (CoinGecko, DefiLlama) must give the dated price, and every exchange that
// lists the coin must have answered without one. An exchange's own old quote is
// never used: that is a delisted market. Past this age the coin counts as dead
// and its price is unknown.
var CONSENSUS_QUIET_MAX_MS = 31 * 86400000;
function consensusQuietQuote(sym, entries, now) {
  var unanswered = PRICE_VENUES.some(function (v) {
    return !v.aggregator && venueQuotesSymbol(v, sym) && !entries.some(function (e) { return e.venue === v; });
  });
  if (unanswered) return null;
  var best = null;
  entries.forEach(function (e) {
    if (!e.venue.aggregator) return;
    e.obs.forEach(function (o) {
      if (o.b !== sym || o.q !== 'USD' || !(o.t > 0) || now - o.t > CONSENSUS_QUIET_MAX_MS) return;
      if (!best || o.t > best.at) best = { usd: o.p, at: o.t, label: e.venue.label };
    });
  });
  return best;
}

var lastPriceQuiet = {};   // sym -> time (ms) of the last trade behind its current price, while it is quiet
var lastPriceSources = {}; // sym -> venue labels behind its latest consensus price

// Symbols whose CoinGecko quote has been seen to disagree with the market.
// For these, aggregator quotes (CoinGecko, DefiLlama) only count when no
// exchange answered.
var EXCHANGE_PREFERRED_SYMBOLS = ['XMR'];
function prefersExchangePrice(sym) {
  return EXCHANGE_PREFERRED_SYMBOLS.indexOf(String(sym || '').trim().toUpperCase()) !== -1;
}

function consensusMedian(sorted) {
  var n = sorted.length;
  if (!n) return NaN;
  return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}

// One price from independent votes [{p, rank, label}]: two votes that agree
// average; three or more keep the votes within CONSENSUS_AGREE of the median
// and take their median. With no agreement, the most trusted vote (lowest
// rank) wins. Resolves {price, used} or null.
function consensusPrice(votes) {
  var list = (votes || []).filter(function (v) { return v && isFinite(v.p) && v.p > 0; });
  if (!list.length) return null;
  if (list.length === 1) return { price: list[0].p, used: list };
  function byRank() { return list.slice().sort(function (a, b) { return a.rank - b.rank; })[0]; }
  if (list.length === 2) {
    if (Math.abs(list[0].p / list[1].p - 1) <= CONSENSUS_AGREE) {
      return { price: (list[0].p + list[1].p) / 2, used: list };
    }
    var top = byRank();
    return { price: top.p, used: [top] };
  }
  var mid = consensusMedian(list.map(function (v) { return v.p; }).sort(function (a, b) { return a - b; }));
  var kept = list.filter(function (v) { return Math.abs(v.p / mid - 1) <= CONSENSUS_AGREE; });
  if (kept.length >= 3) {
    return { price: consensusMedian(kept.map(function (v) { return v.p; }).sort(function (a, b) { return a - b; })), used: kept };
  }
  if (kept.length === 2) return { price: (kept[0].p + kept[1].p) / 2, used: kept };
  var best = byRank();
  return { price: best.p, used: [best] };
}

function consensusFresh(o, now) {
  return !(o.t > 0 && now - o.t > CONSENSUS_MAX_AGE_MS);
}

// USD value of one unit of each bridge currency, read from venue answers
// [{venue, rank, obs}]. Stablecoins come from their USD markets first, then
// from USDC/USDT crosses; a stablecoin no venue priced is taken at parity
// (off by a few hundredths of a percent at most). Fiat comes from any market
// against USD or a stablecoin. Each venue family votes once.
function consensusBridges(entries, now) {
  var usdPer = { USD: 1 };
  var assumed = {};
  function solve(code, allowQuotes) {
    var families = {};
    var votes = [];
    entries.forEach(function (e) {
      if (families[e.venue.family]) return;
      for (var i = 0; i < e.obs.length; i++) {
        var o = e.obs[i];
        if (!consensusFresh(o, now)) continue;
        var v = NaN;
        if (o.b === code && allowQuotes.indexOf(o.q) !== -1 && usdPer[o.q]) v = o.p * usdPer[o.q];
        else if (o.q === code && allowQuotes.indexOf(o.b) !== -1 && usdPer[o.b]) v = usdPer[o.b] / o.p;
        if (isFinite(v) && v > 0) {
          families[e.venue.family] = true;
          votes.push({ p: v, rank: e.rank, label: e.venue.label });
          return;
        }
      }
    });
    var c = consensusPrice(votes);
    return c ? c.price : null;
  }
  ['USDT', 'USDC'].forEach(function (s) {
    var v = solve(s, ['USD']);
    if (v) usdPer[s] = v;
  });
  ['USDT', 'USDC'].forEach(function (s) {
    if (usdPer[s]) return;
    var v = solve(s, ['USDT', 'USDC']);
    if (v) usdPer[s] = v;
  });
  ['USDT', 'USDC'].forEach(function (s) {
    if (!usdPer[s]) { usdPer[s] = 1; assumed[s] = true; }
  });
  var fiats = {};
  entries.forEach(function (e) {
    e.obs.forEach(function (o) {
      [o.b, o.q].forEach(function (c) {
        if (c !== 'USD' && c !== 'USDT' && c !== 'USDC' && MAIN_CURRENCIES.indexOf(c) !== -1) fiats[c] = true;
      });
    });
  });
  Object.keys(fiats).forEach(function (c) {
    var v = solve(c, ['USD', 'USDT', 'USDC']);
    if (v) usdPer[c] = v;
  });
  usdPer.assumed = assumed;
  return usdPer;
}

// One vote per venue family for `sym` in `cur`: a quote in `cur` itself is
// used as is, any other is converted through `usdPer` (stablecoins from the
// venues, fiat from official rates; usdPerCur = USD value of one `cur`, null
// when no rate is known, which keeps only quotes in `cur`). Exchange-preferred symbols drop aggregator votes when an exchange
// voted.
function consensusVotes(sym, cur, entries, usdPer, usdPerCur, now) {
  var families = {};
  var votes = [];
  // USD and stablecoin quotes first: they reach a fiat through the official
  // rate. A quote in the display fiat itself is used as is when a venue has
  // nothing else (Bitvavo's EUR books).
  var order = ['USD', 'USDT', 'USDC', cur, 'EUR', 'GBP', 'CHF', 'RON'];
  entries.forEach(function (e) {
    if (families[e.venue.family]) return;
    var best = null;
    var bestAt = order.length;
    e.obs.forEach(function (o) {
      if (o.b !== sym || !consensusFresh(o, now)) return;
      var at = order.indexOf(o.q);
      if (at === -1 || at >= bestAt) return;
      if (o.q !== cur && (!usdPer[o.q] || !usdPerCur)) return;
      best = o;
      bestAt = at;
    });
    if (!best) return;
    var p = best.q === cur ? best.p : best.p * usdPer[best.q] / usdPerCur;
    if (!isFinite(p) || p <= 0) return;
    families[e.venue.family] = true;
    votes.push({ p: p, q: best.q, rank: e.rank, label: e.venue.label, aggregator: !!e.venue.aggregator });
  });
  if (prefersExchangePrice(sym) && votes.some(function (v) { return !v.aggregator; })) {
    votes = votes.filter(function (v) { return !v.aggregator; });
  }
  return votes;
}

function consensusAgreeing(votes) {
  if (votes.length < 2) return votes.length;
  var c = consensusPrice(votes);
  return c ? c.used.length : 0;
}

// Live prices for mapped crypto symbols in `vs`. Resolves
// {prices: {SYM: price|null}, sources: {SYM: [labels]}, quiet, asked, reached}
// and never rejects; a symbol no venue priced stays null (never 0). `quiet`
// holds the last traded price of such a symbol when it simply did not trade.
function fetchCryptoConsensus(symbols, vs) {
  var cur = String(vs || 'USD').trim().toUpperCase();
  var syms = [];
  (symbols || []).forEach(function (s) {
    var u = String(s || '').trim().toUpperCase();
    if (u && syms.indexOf(u) === -1) syms.push(u);
  });
  // A migrated ticker (MATIC) is priced as the ticker its asset trades under
  // today (POL, 1:1): its own markets are delisted and their quotes stale.
  var marketOf = {};
  var renamed = false;
  syms.forEach(function (s) {
    marketOf[s] = marketSymbolOn(s, '');
    if (marketOf[s] !== s) renamed = true;
  });
  if (renamed) {
    var markets = [];
    syms.forEach(function (s) { if (markets.indexOf(marketOf[s]) === -1) markets.push(marketOf[s]); });
    return fetchCryptoConsensus(markets, cur).then(function (res) {
      var out = { prices: {}, sources: {}, quiet: {}, asked: res.asked, reached: res.reached };
      syms.forEach(function (s) {
        var m = marketOf[s];
        out.prices[s] = Object.prototype.hasOwnProperty.call(res.prices, m) ? res.prices[m] : null;
        out.sources[s] = Object.prototype.hasOwnProperty.call(res.sources, m) ? res.sources[m] : [];
        if (res.quiet[m]) out.quiet[s] = res.quiet[m];
        if (m !== s) lastPriceSources[s] = out.sources[s];
      });
      return out;
    });
  }
  var empty = { prices: {}, sources: {}, quiet: {}, asked: 0, reached: 0 };
  syms.forEach(function (s) { empty.prices[s] = null; empty.sources[s] = []; });
  var f = (typeof window !== 'undefined' && window.fetch) ? window.fetch.bind(window) : null;
  if (!f || !syms.length) return Promise.resolve(empty);
  return new Promise(function (resolve) {
    var entries = [];
    var pending = 0;
    var asked = 0;
    var done = false;
    var tier2Fired = false;
    var timers = [];
    function ranked(venue) { return PRICE_VENUES.indexOf(venue); }
    function start(venue, list) {
      pending++;
      asked++;
      var job;
      try { job = venue.load(list, cur, f); } catch (e) { job = null; }
      Promise.resolve(job).then(null, function () { return []; }).then(function (obs) {
        pending--;
        if (Array.isArray(obs) && obs.length) {
          entries.push({ venue: venue, rank: ranked(venue), obs: obs });
          entries.sort(function (a, b) { return a.rank - b.rank; });
        }
        if (!done) check();
      });
    }
    function agreeing() {
      var now = Date.now();
      var usdPer = consensusBridges(entries, now);
      var counts = {};
      syms.forEach(function (s) { counts[s] = consensusAgreeing(consensusVotes(s, 'USD', entries, usdPer, 1, now)); });
      return counts;
    }
    function fireTier2() {
      if (tier2Fired || done) return;
      tier2Fired = true;
      var counts = agreeing();
      // Neediest first: venues that cap their requests ask these.
      var need = syms.filter(function (s) { return counts[s] < CONSENSUS_MIN_AGREE; });
      need.sort(function (a, b) { return counts[a] - counts[b]; });
      if (!need.length) return;
      PRICE_VENUES.forEach(function (v) {
        if (v.tier !== 2) return;
        var list = need.filter(function (s) { return venueQuotesSymbol(v, s); });
        if (list.length) start(v, list);
      });
    }
    function check() {
      var counts = agreeing();
      if (syms.every(function (s) { return counts[s] >= CONSENSUS_QUORUM; })) { finish(); return; }
      if (pending > 0) return;
      if (!tier2Fired) {
        fireTier2();
        if (pending > 0) return;
      }
      finish();
    }
    function finish() {
      if (done) return;
      done = true;
      timers.forEach(function (t) { try { clearTimeout(t); } catch (e) { /* ignore */ } });
      consensusFinalize(syms, cur, entries.slice(), asked).then(resolve, function () { resolve(empty); });
    }
    function later(fn, ms) {
      var t = setTimeout(fn, ms);
      if (t && typeof t.unref === 'function') { try { t.unref(); } catch (e) { /* ignore */ } }
      timers.push(t);
    }
    PRICE_VENUES.forEach(function (v) {
      if (v.tier !== 1) return;
      var list = syms.filter(function (s) { return venueQuotesSymbol(v, s); });
      if (list.length) start(v, list);
    });
    later(fireTier2, CONSENSUS_TIER2_AFTER_MS);
    later(finish, CONSENSUS_DEADLINE_MS);
    if (pending === 0) check();
  });
}

// Final prices in `cur` from every answer that arrived. Fiat conversions
// use the official rate (fetchSpotFxRate: ECB, then FED and the central
// banks; the venues' own fiat markets only when no official or daily source
// answers). Stablecoin quotes are bridged at the rates the venues report for
// USDT/USD and USDC/USD. Quotes already in `cur` need no rate at all.
function consensusFinalize(syms, cur, entries, asked) {
  var now = Date.now();
  var usdPer = consensusBridges(entries, now);
  var isFiat = function (c) { return c !== 'USD' && !stableToUsd(c) && MAIN_CURRENCIES.indexOf(c) !== -1; };
  // Which fiat rates do the chosen votes need? (Assume every rate exists.)
  var probe = {};
  Object.keys(usdPer).forEach(function (k) { probe[k] = usdPer[k]; });
  MAIN_CURRENCIES.forEach(function (c) { probe[c] = probe[c] || 1; });
  var need = {};
  var quietQuotes = {};
  syms.forEach(function (s) {
    var votes = consensusVotes(s, cur, entries, probe, 1, now);
    if (!votes.length) {
      quietQuotes[s] = consensusQuietQuote(s, entries, now);
      if (quietQuotes[s] && isFiat(cur)) need[cur] = true;
    }
    votes.forEach(function (v) {
      if (v.q === cur) return;
      if (isFiat(cur)) need[cur] = true;
      if (isFiat(v.q)) need[v.q] = true;
    });
  });
  var jobs = Object.keys(need).map(function (c) {
    return fetchSpotFxRate(todayStr(), 'USD', c).then(function (r) {
      var rate = Number(r && r.rate);
      if (isFinite(rate) && rate > 0) usdPer[c] = 1 / rate;
      else if (c === cur) usdPer[c] = null;
    }, function () {
      // No source at all (fetchSpotFxRate already tried the venues' fiat
      // markets): quotes needing this fiat cannot be converted.
      usdPer[c] = null;
    });
  });
  return Promise.all(jobs).then(function () {
    var usdPerCur;
    if (cur === 'USD') usdPerCur = 1;
    else if (stableToUsd(cur)) usdPerCur = usdPer[cur] || 1;
    else usdPerCur = usdPer[cur] || null;
    var out = { prices: {}, sources: {}, quiet: {}, asked: asked, reached: entries.length };
    syms.forEach(function (s) {
      var c = consensusPrice(consensusVotes(s, cur, entries, usdPer, usdPerCur, now));
      if (!c && stableToUsd(s) && usdPerCur) {
        // Every venue missed a USD stablecoin: it is worth one dollar.
        c = { price: 1 / usdPerCur, used: [{ label: 'USD parity' }] };
      }
      out.prices[s] = c ? c.price : null;
      out.sources[s] = c ? c.used.map(function (v) { return v.label; }) : [];
      var q = quietQuotes[s];
      if (!c && q && usdPerCur) {
        out.quiet[s] = { price: q.usd / usdPerCur, at: q.at };
        out.sources[s] = [q.label];
      }
      lastPriceSources[s] = out.sources[s];
    });
    return out;
  });
}

// Live fiat rate (units of `to` per `from`) from the venues' own fiat and
// stablecoin markets, through the same bridges as crypto prices. Only the
// venues that list the pair are asked; their answers are shared with price
// runs. Resolves {rate, source} or rejects when no venue has the pair.
var VENUE_FX_VENUES = {
  EUR: ['kraken', 'coinbase', 'binance', 'okx', 'cryptocom', 'bitvavo'],
  GBP: ['kraken', 'coinbase'],
  CHF: ['kraken', 'coinbase'],
  RON: ['coinbase']
};
var VENUE_FX_WAIT_MS = 3000; // past this, answer with the venues that replied
function fetchVenueFxRate(from, to, fetchImpl) {
  var a = String(from || '').toUpperCase();
  var b = String(to || '').toUpperCase();
  var codes = [a, b].filter(function (c) { return c !== 'USD'; });
  var ids = [];
  for (var i = 0; i < codes.length; i++) {
    var list = VENUE_FX_VENUES[codes[i]];
    if (!list) return Promise.reject(new Error('fx-no-live'));
    list.forEach(function (id) { if (ids.indexOf(id) === -1) ids.push(id); });
  }
  var f = fetchImpl || ((typeof window !== 'undefined' && window.fetch) ? window.fetch.bind(window) : null);
  if (!f || !codes.length) return Promise.reject(new Error('fx-no-live'));
  var venues = PRICE_VENUES.filter(function (v) { return ids.indexOf(v.id) !== -1; });
  return new Promise(function (resolve, reject) {
    var entries = [];
    var pending = venues.length;
    var done = false;
    var timer = null;
    function attempt(final) {
      if (done) return;
      var usdPer = consensusBridges(entries, Date.now());
      var ok = usdPer[a] && usdPer[b] && !(usdPer.assumed[a] || usdPer.assumed[b]);
      // Two answering venues give a cross-checked rate; otherwise wait for
      // the rest (or the timer) before trusting a single one.
      if (!final && !(ok && entries.length >= Math.min(2, venues.length))) return;
      done = true;
      if (timer) { try { clearTimeout(timer); } catch (e) { /* ignore */ } }
      if (!ok) { reject(new Error('fx-no-live')); return; }
      var rate = usdPer[a] / usdPer[b];
      if (!isFinite(rate) || rate <= 0) { reject(new Error('fx-no-live')); return; }
      resolve({ rate: rate, source: 'Live (' + entries.map(function (e) { return e.venue.label; }).join(', ') + ')' });
    }
    venues.forEach(function (v) {
      var job;
      try { job = v.load([], 'USD', f); } catch (e) { job = null; }
      Promise.resolve(job).then(null, function () { return []; }).then(function (obs) {
        pending--;
        if (Array.isArray(obs) && obs.length) {
          entries.push({ venue: v, rank: PRICE_VENUES.indexOf(v), obs: obs });
          entries.sort(function (x, y) { return x.rank - y.rank; });
        }
        attempt(pending === 0);
      });
    });
    timer = setTimeout(function () { attempt(true); }, VENUE_FX_WAIT_MS);
    if (timer && typeof timer.unref === 'function') { try { timer.unref(); } catch (e) { /* ignore */ } }
  });
}
