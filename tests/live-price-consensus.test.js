#!/usr/bin/env node
'use strict';
// Multi-venue live crypto prices (js/prices/venues.js + consensus.js):
// every venue can price on its own (the VPN case: only one API reachable),
// quotes are merged robustly, stablecoin and fiat quotes are bridged at the
// rates the venues themselves report, and stale or unknown stays unknown.

const assert = require('node:assert/strict');
const vm = require('node:vm');

const src = require('./app-source').appSource();
const noop = () => {};

function createApp(fetchImpl) {
  const store = new Map();
  const el = () => new Proxy(function () {}, {
    get: (target, key) => key === 'style' ? {} : key === 'classList'
      ? { add: noop, remove: noop, toggle: noop, contains: () => false }
      : key === 'querySelectorAll' ? () => [] : key === 'querySelector' ? () => null : noop,
    set: () => true,
    apply: () => el()
  });
  const context = {
    console, setTimeout, clearTimeout, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date,
    localStorage: {
      getItem: key => store.has(key) ? store.get(key) : null,
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: key => store.delete(key)
    },
    document: {
      getElementById: () => null, addEventListener: noop, querySelector: () => null,
      querySelectorAll: () => [], createElement: () => el(), body: el(),
      documentElement: el(), readyState: 'loading'
    },
    navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' },
    addEventListener: noop, fetch: fetchImpl,
    matchMedia: () => ({ matches: false, addEventListener: noop }),
    requestAnimationFrame: noop, Event: function () {},
    crypto: { getRandomValues: value => value, subtle: {} },
    history: { pushState: noop, replaceState: noop },
    performance: { now: () => 0 }
  };
  context.window = context;
  context.self = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(src, context, { filename: 'app-scripts.js' });
  return context;
}

const ok = body => Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
const down = () => Promise.resolve({ ok: false, status: 451 });
const now = () => Date.now();

// One answer per venue, shaped like the real APIs (2026-11-29), all pricing
// BTC near 60000 USD with USDT at 0.999 USD and EUR at 1.10 USD.
const FIXTURES = {
  kraken: url => url.startsWith('https://api.kraken.com/0/public/Ticker') && ok({
    error: [], result: { XXBTZUSD: { c: ['60000.0', '0.01'] }, USDTZUSD: { c: ['0.99900'] }, ZEURZUSD: { c: ['1.10000'] } }
  }),
  coinbase: url => url === 'https://api.coinbase.com/v2/exchange-rates?currency=USD' && ok({
    data: { currency: 'USD', rates: { BTC: String(1 / 60010), EUR: String(1 / 1.1), USDT: String(1 / 0.999), MNT: '3400' } }
  }),
  coingecko: url => url.startsWith('https://api.coingecko.com/api/v3/simple/price') && ok({
    bitcoin: { usd: 59990, eur: 54536, last_updated_at: Math.floor(now() / 1000) - 60 },
    tether: { usd: 0.999, last_updated_at: Math.floor(now() / 1000) }
  }),
  defillama: url => url.startsWith('https://coins.llama.fi/prices/current/') && ok({
    coins: { 'coingecko:bitcoin': { price: 60005, symbol: 'BTC', timestamp: Math.floor(now() / 1000) - 30, confidence: 0.99 } }
  }),
  binance: url => url.startsWith('https://data-api.binance.vision/api/v3/ticker/24hr?type=MINI&symbols=') && ok([
    { symbol: 'BTCUSDT', lastPrice: '60060.06', closeTime: now() }
  ]),
  okx: url => url === 'https://www.okx.com/api/v5/market/tickers?instType=SPOT' && ok({
    code: '0', data: [{ instType: 'SPOT', instId: 'BTC-USDT', last: '60060.06', ts: String(now()) }]
  }),
  cryptocom: url => url === 'https://api.crypto.com/exchange/v1/public/get-tickers' && ok({
    code: 0, result: { data: [{ i: 'BTC_USD', a: '60000', t: now() }] }
  }),
  gate: url => url.startsWith('https://api.gateio.ws/api/v4/spot/tickers?currency_pair=BTC_USDT') && ok([
    { currency_pair: 'BTC_USDT', last: '60060.06' }
  ]),
  bitget: url => url.startsWith('https://api.bitget.com/api/v2/spot/market/tickers?symbol=BTCUSDT') && ok({
    code: '00000', data: [{ symbol: 'BTCUSDT', lastPr: '60060.06', ts: String(now()) }]
  }),
  bitvavo: url => url === 'https://api.bitvavo.com/v2/ticker/price' && ok([
    { market: 'BTC-EUR', price: '54545.45' }, { market: 'USDC-EUR', price: '0.909090909' }
  ]),
  gemini: url => url === 'https://api.gemini.com/v1/pricefeed' && ok([
    { pair: 'BTCUSD', price: '60000', percentChange24h: '0.01' }
  ]),
  coinbaseExchange: url => url === 'https://api.exchange.coinbase.com/products/BTC-USD/ticker' && ok({
    price: '60000', time: new Date().toISOString()
  })
};

function only(names, extra) {
  return url => {
    for (const n of names) {
      const hit = FIXTURES[n](url);
      if (hit) return hit;
    }
    if (extra) { const e = extra(url); if (e) return e; }
    return down();
  };
}

const near = (actual, expected, tol, msg) =>
  assert.ok(Math.abs(actual / expected - 1) <= tol, msg + ' (got ' + actual + ', want ~' + expected + ')');

async function main() {
  // The app's timeout timers are unref'd (they never hold a page open); keep
  // this process alive while a stalled request waits for its timeout.
  const keepAlive = setInterval(noop, 50);
  // 1. Any single venue is enough: whichever API a VPN leaves reachable.
  for (const venue of Object.keys(FIXTURES)) {
    const app = createApp(only([venue]));
    const out = await app.refreshAllPrices(['BTC'], 'USD', { BTC: 'crypto' });
    near(out.BTC, 60000, 0.0012, venue + ' alone prices BTC');
    assert.deepEqual(Array.from(app.lastPriceSources.BTC), [app.PRICE_VENUES.find(v => v.id === venue).label],
      venue + ' is reported as the source');
  }

  // 2. Every venue at once: the median of one vote per independent venue.
  {
    const app = createApp(only(Object.keys(FIXTURES)));
    const out = await app.refreshAllPrices(['BTC'], 'USD', { BTC: 'crypto' });
    near(out.BTC, 60000, 0.0005, 'all venues together');
    assert.ok(app.lastPriceSources.BTC.length >= 3, 'several venues stand behind the price');
  }

  // 3. USDT quotes are bridged at USDT's own traded rate, not at parity:
  //    60060.06 USDT x 0.999 USD = 60000 USD.
  {
    const binanceOnly = createApp(only(['binance']));
    const bridged = (await createApp(url => {
      if (FIXTURES.binance(url)) return FIXTURES.binance(url);
      if (url.startsWith('https://api.kraken.com/0/public/Ticker')) {
        return ok({ error: [], result: { USDTZUSD: { c: ['0.99900'] } } });
      }
      return down();
    }).refreshAllPrices(['BTC'], 'USD', { BTC: 'crypto' })).BTC;
    near(bridged, 60000, 0.00001, 'USDT-quoted price uses the USDT/USD bridge');
    const parity = (await binanceOnly.refreshAllPrices(['BTC'], 'USD', { BTC: 'crypto' })).BTC;
    near(parity, 60060.06, 0.00001, 'without any USDT/USD market the quote is taken at parity');
  }

  // 4. An outlier venue (wrong market, stale book) cannot move the price.
  {
    const app = createApp(only(['kraken', 'coinbase', 'coingecko'], url => {
      if (url.startsWith('https://data-api.binance.vision/')) {
        return ok([{ symbol: 'BTCUSDT', lastPrice: '75000', closeTime: now() }]);
      }
      return null;
    }));
    const out = await app.refreshAllPrices(['BTC'], 'USD', { BTC: 'crypto' });
    near(out.BTC, 60000, 0.0005, 'the 25% outlier is dropped');
    assert.equal(app.lastPriceSources.BTC.includes('Binance'), false, 'the outlier is not among the sources');
  }

  // 5. CoinGecko and DefiLlama share one data source: they vote once.
  {
    const app = createApp(url => {
      if (url.startsWith('https://api.coingecko.com/')) return ok({ bitcoin: { usd: 50000 } });
      if (url.startsWith('https://coins.llama.fi/')) return ok({ coins: { 'coingecko:bitcoin': { price: 50000, timestamp: Math.floor(now() / 1000) } } });
      if (url.startsWith('https://api.kraken.com/')) return ok({ error: [], result: { XXBTZUSD: { c: ['60000'] } } });
      if (url.startsWith('https://api.coinbase.com/')) return ok({ data: { rates: { BTC: String(1 / 60100) } } });
      return down();
    });
    const out = await app.refreshAllPrices(['BTC'], 'USD', { BTC: 'crypto' });
    near(out.BTC, 60050, 0.0001, 'two exchanges outvote the single CoinGecko-family vote');
  }

  // 6. Stale quotes are never live prices (MATIC's CoinGecko quote stopped
  //    updating when it migrated to POL).
  {
    const app = createApp(url => {
      if (url.startsWith('https://api.coingecko.com/')) {
        return ok({ 'matic-network': { usd: 0.126, last_updated_at: Math.floor(now() / 1000) - 300 * 86400 } });
      }
      return down();
    });
    const out = await app.refreshAllPrices(['MATIC'], 'USD', { MATIC: 'crypto' });
    assert.equal(out.MATIC, null, 'a 300-day-old quote stays unknown, never 0 and never shown');
    assert.match(app.lastPriceErrors.MATIC, /manual override/);
  }

  // 7. Identity: Coinbase's MNT is the Mongolian tugrik, not Mantle.
  {
    const app = createApp(only(['coinbase']));
    const out = await app.refreshAllPrices(['MNT'], 'USD', { MNT: 'crypto' });
    assert.equal(out.MNT, null, 'a same-named code on another venue is never read');
    assert.equal(app.venueQuotesSymbol(app.PRICE_VENUES.find(v => v.id === 'coinbase'), 'MNT'), false);
  }

  // 8. Display fiat: quotes already in EUR are used as is (no rate needed);
  //    with no official or daily rate reachable, USD quotes fall back to the
  //    live EUR/USD rate the venues report.
  {
    let ecb = 0;
    const app = createApp(only(['bitvavo'], url => { if (url.includes('frankfurter')) { ecb++; } return null; }));
    const out = await app.refreshAllPrices(['BTC'], 'EUR', { BTC: 'crypto' });
    near(out.BTC, 54545.45, 0.00001, 'a direct EUR market needs no conversion');
    const both = createApp(only(['kraken']));
    const eur = (await both.refreshAllPrices(['BTC'], 'EUR', { BTC: 'crypto' })).BTC;
    near(eur, 60000 / 1.1, 0.00001, 'USD quote converted at the live EUR/USD bridge');
    assert.equal(ecb, 0, 'no ECB request when a direct EUR quote exists');
  }

  // 8b. Official rates come first: with the ECB answering, a USD quote is
  //     converted at the ECB rate, never at an exchange's own EUR/USD market.
  {
    const app = createApp(only(['kraken'], url => {
      if (url.startsWith('https://api.frankfurter.dev/v2/providers/ecb/rate/usd/eur?date=')) {
        return ok({ date: new Date().toISOString().slice(0, 10), base: 'USD', quote: 'EUR', rate: 0.9 });
      }
      return null;
    }));
    const out = await app.refreshAllPrices(['BTC'], 'EUR', { BTC: 'crypto' });
    near(out.BTC, 54000, 0.0000001, 'BTC 60000 USD x ECB 0.9, not x Kraken EUR/USD 1.10');
  }

  // 9. A venue that never answers cannot hold the page: per-request timeout.
  {
    const app = createApp(url => {
      if (url.startsWith('https://api.kraken.com/')) return new Promise(() => {});
      const fixture = FIXTURES.coinbase(url) || FIXTURES.gemini(url);
      return fixture || down();
    });
    app.VENUE_TIMEOUT_MS = 60;
    const started = Date.now();
    const out = await app.refreshAllPrices(['BTC'], 'USD', { BTC: 'crypto' });
    near(out.BTC, 60005, 0.0002, 'answers from the other venues are used');
    assert.ok(Date.now() - started < 2000, 'the hanging venue is abandoned after its timeout');
  }

  // 10. Concurrent runs (several price groups, the landing ticker) share one
  //     request per venue.
  {
    const hits = {};
    const app = createApp(url => {
      const host = new URL(url).hostname;
      hits[host] = (hits[host] || 0) + 1;
      return only(Object.keys(FIXTURES))(url);
    });
    await Promise.all([
      app.refreshAllPrices(['BTC'], 'USD', { BTC: 'crypto' }),
      app.refreshAllPrices(['ETH'], 'USD', { ETH: 'crypto' }),
      app.fetchLivePrice('SOL', 'USD', 'crypto')
    ]);
    ['api.kraken.com', 'api.coinbase.com', 'data-api.binance.vision'].forEach(h =>
      assert.equal(hits[h], 1, h + ' answered all three runs with one request'));
  }

  // 11. Nothing reachable: unknown (null), with a calm reason; a cached price
  //     is reused only while it is recent.
  {
    const app = createApp(() => Promise.reject(new TypeError('Failed to fetch')));
    const out = await app.refreshAllPrices(['BTC'], 'USD', { BTC: 'crypto' });
    assert.equal(out.BTC, null, 'no venue: unknown, never 0');
    assert.match(app.lastPriceErrors.BTC, /no price source reachable/);
    app.priceCache['BTC:USD'] = { price: 61000, at: Date.now() - 5 * 60000 };
    assert.equal((await app.refreshAllPrices(['BTC'], 'USD', { BTC: 'crypto' })).BTC, 61000,
      'a five-minute-old price bridges a short outage');
    app.priceCache['BTC:USD'] = { price: 61000, at: Date.now() - 2 * 3600000 };
    assert.equal((await app.refreshAllPrices(['BTC'], 'USD', { BTC: 'crypto' })).BTC, null,
      'a two-hour-old price is not shown as live');
  }

  // 12. Consensus arithmetic.
  {
    const app = createApp(down);
    const v = (p, rank) => ({ p, rank, label: 'r' + rank });
    assert.equal(app.consensusPrice([]), null);
    assert.equal(app.consensusPrice([v(5, 3)]).price, 5);
    assert.equal(app.consensusPrice([v(100, 2), v(101, 5)]).price, 100.5, 'two agreeing votes average');
    assert.equal(app.consensusPrice([v(100, 2), v(110, 1)]).price, 110, 'two disagreeing votes: the more trusted wins');
    assert.equal(app.consensusPrice([v(100, 4), v(100.2, 3), v(99.9, 2), v(130, 1)]).price, 100, 'median of the agreeing votes');
  }

  // 13. Every venue table names only mapped tickers, and every helper market
  //     is a known bridge.
  {
    const app = createApp(down);
    Object.keys(app.VENUE_SYMBOLS).forEach(venue => app.venueSymbolList(venue).forEach(sym =>
      assert.ok(app.SYMBOL_MAP[sym], venue + ' lists ' + sym + ' without a SYMBOL_MAP entry')));
    Object.keys(app.VENUE_HELPERS).forEach(venue => Object.values(app.VENUE_HELPERS[venue]).forEach(pair => {
      const [b, q] = pair.split(' ');
      assert.ok(['USD', 'USDT', 'USDC'].concat(app.MAIN_CURRENCIES).includes(b) &&
        ['USD', 'USDT', 'USDC'].concat(app.MAIN_CURRENCIES).includes(q), venue + ' helper ' + pair);
    }));
    assert.ok(app.liveVenuesFor('BTC').length >= 10, 'BTC is quoted by at least ten venues');
  }

  // 14. AMP: priced by CoinGecko id and by every venue whose market was
  //     verified, each one enough on its own; never from Gemini, whose
  //     price step is about 2% of the price.
  {
    const usd = 0.000463;
    const ampVenues = {
      Coinbase: url => url === 'https://api.coinbase.com/v2/exchange-rates?currency=USD' &&
        ok({ data: { currency: 'USD', rates: { AMP: String(1 / usd) } } }),
      CoinGecko: url => url.startsWith('https://api.coingecko.com/api/v3/simple/price?ids=amp-token,') &&
        ok({ 'amp-token': { usd, last_updated_at: Math.floor(now() / 1000) } }),
      DefiLlama: url => url.startsWith('https://coins.llama.fi/prices/current/coingecko:amp-token,') &&
        ok({ coins: { 'coingecko:amp-token': { price: usd, timestamp: Math.floor(now() / 1000) } } }),
      Binance: url => url.startsWith('https://data-api.binance.vision/') && url.includes('AMPUSDT') &&
        ok([{ symbol: 'AMPUSDT', lastPrice: String(usd), closeTime: now() }]),
      'Coinbase Exchange': url => url === 'https://api.exchange.coinbase.com/products/AMP-USD/ticker' &&
        ok({ price: String(usd), time: new Date().toISOString() }),
      'Crypto.com': url => url === 'https://api.crypto.com/exchange/v1/public/get-tickers' &&
        ok({ code: 0, result: { data: [{ i: 'AMP_USD', a: String(usd), t: now() }] } }),
      Gate: url => url === 'https://api.gateio.ws/api/v4/spot/tickers?currency_pair=AMP_USDT' &&
        ok([{ currency_pair: 'AMP_USDT', last: String(usd) }]),
      Bitvavo: url => url === 'https://api.bitvavo.com/v2/ticker/price' &&
        ok([{ market: 'AMP-EUR', price: String(usd / 1.1) }, { market: 'USDC-EUR', price: String(1 / 1.1) }])
    };
    const official = url => url.includes('frankfurter') && ok({ date: '2026-12-24', rate: 1 / 1.1 });
    for (const label of Object.keys(ampVenues)) {
      const app = createApp(url => ampVenues[label](url) || official(url) || down());
      const out = await app.refreshAllPrices(['AMP'], 'USD', { AMP: 'crypto' });
      near(out.AMP, usd, 0.001, label + ' alone prices AMP');
      assert.deepEqual(Array.from(app.lastPriceSources.AMP), [label]);
    }
    const app = createApp(down);
    assert.deepEqual(Array.from(app.liveVenuesFor('AMP')).sort(), Object.keys(ampVenues).sort(), 'the verified AMP venues');
    assert.equal((await app.refreshAllPrices(['AMP'], 'USD', { AMP: 'crypto' })).AMP, null, 'unreachable stays unknown, never 0');

    // A past day outside the archive reads Coinbase's candles (they go back
    // to the listing in 2021; CoinGecko's free history stops at a year).
    const past = createApp(url => url.startsWith('https://api.exchange.coinbase.com/products/AMP-USD/candles?') ? ok(
      [[Date.UTC(2024, 2, 1) / 1000, 0.00487, 0.00515, 0.00494, 0.0051, 464381218]]) : down());
    assert.equal(await past.fetchHistoricalPrice('AMP', '2024-03-01', 'USD', 'crypto'), 0.0051, 'a past AMP day is priced');
  }

  // 15. BTRST (Braintrust): the same, for its five verified venues.
  {
    const usd = 0.0419;
    const venues = {
      Coinbase: url => url === 'https://api.coinbase.com/v2/exchange-rates?currency=USD' &&
        ok({ data: { currency: 'USD', rates: { BTRST: String(1 / usd) } } }),
      CoinGecko: url => url.startsWith('https://api.coingecko.com/api/v3/simple/price?ids=braintrust,') &&
        ok({ braintrust: { usd, last_updated_at: Math.floor(now() / 1000) } }),
      DefiLlama: url => url.startsWith('https://coins.llama.fi/prices/current/coingecko:braintrust,') &&
        ok({ coins: { 'coingecko:braintrust': { price: usd, timestamp: Math.floor(now() / 1000) } } }),
      'Coinbase Exchange': url => url === 'https://api.exchange.coinbase.com/products/BTRST-USD/ticker' &&
        ok({ price: String(usd), time: new Date().toISOString() }),
      Gate: url => url === 'https://api.gateio.ws/api/v4/spot/tickers?currency_pair=BTRST_USDT' &&
        ok([{ currency_pair: 'BTRST_USDT', last: String(usd) }])
    };
    for (const label of Object.keys(venues)) {
      const app = createApp(url => venues[label](url) || down());
      const out = await app.refreshAllPrices(['BTRST'], 'USD', { BTRST: 'crypto' });
      near(out.BTRST, usd, 0.001, label + ' alone prices BTRST');
      assert.deepEqual(Array.from(app.lastPriceSources.BTRST), [label]);
    }
    const app = createApp(down);
    assert.deepEqual(Array.from(app.liveVenuesFor('BTRST')).sort(), Object.keys(venues).sort(), 'the verified BTRST venues');
    const past = createApp(url => url.startsWith('https://api.exchange.coinbase.com/products/BTRST-USD/candles?') ? ok(
      [[Date.UTC(2024, 2, 1) / 1000, 0.9, 0.98, 0.949, 0.936, 247028.13]]) : down());
    assert.equal(await past.fetchHistoricalPrice('BTRST', '2024-03-01', 'USD', 'crypto'), 0.936, 'a past BTRST day is priced');
  }

  // 16. FET's days before the archive starts (2023-02-20) come from Coinbase.
  {
    const past = createApp(url => url.startsWith('https://api.exchange.coinbase.com/products/FET-USD/candles?') ? ok(
      [[Date.UTC(2022, 5, 1) / 1000, 0.15, 0.17, 0.16, 0.1533, 1000]]) : down());
    assert.equal(await past.fetchHistoricalPrice('FET', '2022-06-01', 'USD', 'crypto'), 0.1533, 'a FET day before the archive is priced');
  }

  // 17. BNT (Bancor): the same, for its seven verified venues; the thin or
  //     deviating books (OKX, Gate, Crypto.com) are never asked.
  {
    const usd = 0.196;
    const venues = {
      Kraken: url => url.startsWith('https://api.kraken.com/0/public/Ticker') && url.includes(',BNTUSD,') &&
        ok({ error: [], result: { BNTUSD: { c: [String(usd), '1'] } } }),
      Coinbase: url => url === 'https://api.coinbase.com/v2/exchange-rates?currency=USD' &&
        ok({ data: { currency: 'USD', rates: { BNT: String(1 / usd) } } }),
      CoinGecko: url => url.startsWith('https://api.coingecko.com/api/v3/simple/price?ids=bancor,') &&
        ok({ bancor: { usd, last_updated_at: Math.floor(now() / 1000) } }),
      DefiLlama: url => url.startsWith('https://coins.llama.fi/prices/current/coingecko:bancor,') &&
        ok({ coins: { 'coingecko:bancor': { price: usd, timestamp: Math.floor(now() / 1000) } } }),
      Binance: url => url.startsWith('https://data-api.binance.vision/') && url.includes('BNTUSDT') &&
        ok([{ symbol: 'BNTUSDT', lastPrice: String(usd), closeTime: now() }]),
      'Coinbase Exchange': url => url === 'https://api.exchange.coinbase.com/products/BNT-USD/ticker' &&
        ok({ price: String(usd), time: new Date().toISOString() }),
      Bitvavo: url => url === 'https://api.bitvavo.com/v2/ticker/price' &&
        ok([{ market: 'BNT-EUR', price: String(usd / 1.1) }, { market: 'USDC-EUR', price: String(1 / 1.1) }])
    };
    const official = url => url.includes('frankfurter') && ok({ date: '2026-12-24', rate: 1 / 1.1 });
    for (const label of Object.keys(venues)) {
      const app = createApp(url => venues[label](url) || official(url) || down());
      const out = await app.refreshAllPrices(['BNT'], 'USD', { BNT: 'crypto' });
      near(out.BNT, usd, 0.001, label + ' alone prices BNT');
      assert.deepEqual(Array.from(app.lastPriceSources.BNT), [label]);
    }
    const app = createApp(down);
    assert.deepEqual(Array.from(app.liveVenuesFor('BNT')).sort(), Object.keys(venues).sort(), 'the verified BNT venues');
    const past = createApp(url => url.startsWith('https://api.exchange.coinbase.com/products/BNT-USD/candles?') ? ok(
      [[Date.UTC(2024, 2, 1) / 1000, 0.7, 0.8, 0.75, 0.78, 1000]]) : down());
    assert.equal(await past.fetchHistoricalPrice('BNT', '2024-03-01', 'USD', 'crypto'), 0.78, 'a past BNT day is priced');
  }

  // 18. MOBILE (Helium Mobile, 6 decimals): CoinGecko, DefiLlama and
  //     Coinbase's retail rate; its delisted exchange market prices past days only.
  {
    const usd = 0.0000464;
    const venues = {
      Coinbase: url => url === 'https://api.coinbase.com/v2/exchange-rates?currency=USD' &&
        ok({ data: { currency: 'USD', rates: { MOBILE: String(1 / usd) } } }),
      CoinGecko: url => url.startsWith('https://api.coingecko.com/api/v3/simple/price?ids=helium-mobile,') &&
        ok({ 'helium-mobile': { usd, last_updated_at: Math.floor(now() / 1000) } }),
      DefiLlama: url => url.startsWith('https://coins.llama.fi/prices/current/coingecko:helium-mobile,') &&
        ok({ coins: { 'coingecko:helium-mobile': { price: usd, timestamp: Math.floor(now() / 1000) } } })
    };
    for (const label of Object.keys(venues)) {
      const app = createApp(url => venues[label](url) || down());
      const out = await app.refreshAllPrices(['MOBILE'], 'USD', { MOBILE: 'crypto' });
      near(out.MOBILE, usd, 0.001, label + ' alone prices MOBILE');
      assert.deepEqual(Array.from(app.lastPriceSources.MOBILE), [label]);
    }
    const app = createApp(down);
    assert.deepEqual(Array.from(app.liveVenuesFor('MOBILE')).sort(), Object.keys(venues).sort(), 'the verified MOBILE venues');
    assert.equal(app.qtyEntryDecimals('MOBILE'), 6, 'MOBILE has 6 decimals on Solana');
    const past = createApp(url => url.startsWith('https://api.exchange.coinbase.com/products/MOBILE-USD/candles?') ? ok(
      [[Date.UTC(2024, 2, 1) / 1000, 0.003, 0.004, 0.0035, 0.0038, 1000]]) : down());
    assert.equal(await past.fetchHistoricalPrice('MOBILE', '2024-03-01', 'USD', 'crypto'), 0.0038, 'a past MOBILE day is priced');
  }

  // 19. COVAL (Circuits of Value, 8 decimals): only CoinGecko and DefiLlama;
  //     Coinbase's rate is off by more than the 1% rule allows and is ignored.
  {
    const usd = 0.0000128;
    const gecko = url => url.startsWith('https://api.coingecko.com/api/v3/simple/price?ids=circuits-of-value,') &&
      ok({ 'circuits-of-value': { usd, last_updated_at: Math.floor(now() / 1000) } });
    const llama = url => url.startsWith('https://coins.llama.fi/prices/current/coingecko:circuits-of-value,') &&
      ok({ coins: { 'coingecko:circuits-of-value': { price: usd, timestamp: Math.floor(now() / 1000) } } });
    const coinbase = url => url === 'https://api.coinbase.com/v2/exchange-rates?currency=USD' &&
      ok({ data: { currency: 'USD', rates: { COVAL: String(1 / (usd * 1.06)) } } });
    for (const [label, feed] of [['CoinGecko', gecko], ['DefiLlama', llama]]) {
      const app = createApp(url => feed(url) || coinbase(url) || down());
      const out = await app.refreshAllPrices(['COVAL'], 'USD', { COVAL: 'crypto' });
      near(out.COVAL, usd, 0.001, label + ' alone prices COVAL');
      assert.deepEqual(Array.from(app.lastPriceSources.COVAL), [label]);
    }
    const app = createApp(down);
    assert.deepEqual(Array.from(app.liveVenuesFor('COVAL')).sort(), ['CoinGecko', 'DefiLlama'], 'the verified COVAL venues');
    assert.equal(app.qtyEntryDecimals('COVAL'), 8, 'COVAL has 8 decimals');
    const past = createApp(url => url.startsWith('https://api.exchange.coinbase.com/products/COVAL-USD/candles?') ? ok(
      [[Date.UTC(2024, 2, 1) / 1000, 0.01, 0.02, 0.015, 0.016, 1000]]) : down());
    assert.equal(await past.fetchHistoricalPrice('COVAL', '2024-03-01', 'USD', 'crypto'), 0.016, 'a past COVAL day is priced');
  }

  // 20. A coin that did not trade lately keeps its last traded price when the
  //     sources answered; an outage, a dead coin or an exchange's own old
  //     quote never does.
  {
    const usd = 0.000014;
    const HOUR = 3600;
    const sec = () => Math.floor(now() / 1000);
    const gecko = (id, age, price) => url => url.startsWith('https://api.coingecko.com/api/v3/simple/price') &&
      ok({ [id]: { usd: price, last_updated_at: sec() - age } });
    const ask = async (feed, sym, cur) => {
      const app = createApp(url => feed(url) || down());
      const out = await app.refreshAllPrices([sym], cur || 'USD', { [sym]: 'crypto' });
      return { app, price: out[sym] };
    };
    const quiet = await ask(gecko('circuits-of-value', 5 * HOUR, usd), 'COVAL');
    assert.equal(quiet.price, usd, 'five hours without a trade: the last traded price');
    assert.ok(Math.abs(quiet.app.lastPriceQuiet.COVAL / 1000 - (sec() - 5 * HOUR)) < 5, 'its age is known');
    assert.equal(quiet.app.lastPriceErrors.COVAL, undefined, 'and it is no error');
    assert.equal(await quiet.app.fetchLivePrice('COVAL', 'USD', 'crypto'), usd, 'a single lookup agrees');

    const eur = await ask(url => gecko('circuits-of-value', 5 * HOUR, usd)(url) ||
      (url.includes('frankfurter') && ok({ date: '2026-12-24', rate: 0.9 })), 'COVAL', 'EUR');
    near(eur.price, usd * 0.9, 0.0001, 'converted at the official rate');

    const fresh = await ask(gecko('circuits-of-value', 60, usd), 'COVAL');
    assert.equal(fresh.price, usd);
    assert.equal(fresh.app.lastPriceQuiet.COVAL, undefined, 'a fresh price is not quiet');

    assert.equal((await ask(gecko('circuits-of-value', 40 * 24 * HOUR, usd), 'COVAL')).price, null, 'no trade in 31 days: unknown');
    assert.equal((await ask(() => null, 'COVAL')).price, null, 'an outage stays unknown');
    assert.equal((await ask(gecko('bitcoin', 5 * HOUR, 60000), 'BTC')).price, null,
      'exchanges list it but none answered: an outage, not a quiet coin');
    const dead = await ask(url => url.startsWith('https://data-api.binance.vision/') &&
      ok([{ symbol: 'COVALUSDT', lastPrice: '4.6', closeTime: now() - 5 * HOUR * 1000 }]), 'COVAL');
    assert.equal(dead.price, null, 'an exchange\'s own old quote is never used');
  }

  clearInterval(keepAlive);
  completed = true;
  console.log('live price consensus checks passed');
  process.exit(0);
}

let completed = false;
process.on('exit', code => {
  if (!completed && code === 0) {
    console.error('live price consensus test exited before completing');
    process.exitCode = 1;
  }
});

main().catch(error => {
  console.error(error);
  process.exit(1);
});
