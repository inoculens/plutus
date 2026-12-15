#!/usr/bin/env node
'use strict';

// MATIC and POL are one asset (Polygon's 1:1 migration on 2024-09-04): either
// ticker must read one continuous price history, MATIC's markets before the
// migration day and POL's from it on, and both price live as POL.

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
  const C = {
    console, setTimeout, clearTimeout, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date,
    localStorage: {
      getItem: key => store.has(key) ? store.get(key) : null,
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: key => store.delete(key)
    },
    document: {
      getElementById: () => null, addEventListener: noop, querySelector: () => null,
      querySelectorAll: () => [], createElement: () => el(), body: el(), documentElement: el(), readyState: 'loading'
    },
    navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' }, addEventListener: noop,
    fetch: fetchImpl, matchMedia: () => ({ matches: false, addEventListener: noop }),
    requestAnimationFrame: noop, Event: function () {}, crypto: { getRandomValues: value => value, subtle: {} },
    history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
  };
  C.window = C;
  C.self = C;
  C.globalThis = C;
  vm.createContext(C);
  vm.runInContext(src, C, { filename: 'app-scripts.js' });
  return C;
}

const DAY = 86400000;
const at = iso => Date.parse(iso + 'T00:00:00Z');
const json = body => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
const missing = () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });

// The archive holds POL from the migration day only (as published), no MATIC.
const polArchive = [];
for (let t = at('2024-09-04'); t <= at('2024-12-31'); t += DAY) polArchive.push([t + DAY - 1, 0.4, 2, ['kraken', 'okx']]);

// Coinbase daily candles [time, low, high, open, close, volume] per product.
function candles(product, url) {
  const q = new URL(url).searchParams;
  const from = Date.parse(q.get('start'));
  const to = Date.parse(q.get('end'));
  const rows = [];
  for (let t = Math.floor(from / DAY) * DAY; t <= to; t += DAY) {
    if (product === 'MATIC-USD' && t >= at('2024-09-10')) continue; // delisted later
    if (product === 'POL-USD' && t < at('2024-09-04')) continue;
    rows.push([t / 1000, 0, 0, 0, product === 'MATIC-USD' ? 0.5 : 0.4, 1]);
  }
  return rows;
}

function feed(log) {
  return url => {
    url = String(url);
    log.push(url);
    if (url.includes('/market-history/assets/index.json')) {
      return json({ schema: 1, kind: 'index', assets: { POL: { days: polArchive.length, first: '2024-09-04', last: '2024-12-31' } } });
    }
    if (url.includes('/market-history/assets/POL.json')) return json({ points: polArchive });
    if (url.includes('/market-history/')) return missing();
    const cb = url.match(/api\.exchange\.coinbase\.com\/products\/([A-Z]+-USD)\/candles/);
    if (cb) return json(candles(cb[1], url));
    if (url.includes('api.coingecko.com/api/v3/simple/price')) {
      return json({
        'matic-network': { usd: 0.126, last_updated_at: Math.floor(at('2026-02-03') / 1000) },
        'polygon-ecosystem-token': { usd: 0.0614, last_updated_at: Math.floor(Date.now() / 1000) }
      });
    }
    return Promise.resolve({ ok: false, status: 451, json: () => Promise.resolve({}) });
  };
}

async function main() {
  const probe = createApp(() => Promise.reject(new Error('no net')));
  assert.equal(probe.marketSymbolOn('POL', '2023-06-01'), 'MATIC');
  assert.equal(probe.marketSymbolOn('pol', '2024-09-03'), 'MATIC');
  assert.equal(probe.marketSymbolOn('MATIC', '2024-09-04'), 'POL');
  assert.equal(probe.marketSymbolOn('MATIC', ''), 'POL', 'today is after the migration');
  assert.equal(probe.marketSymbolOn('BTC', '2023-06-01'), 'BTC');
  assert.equal(probe.marketSymbolOn('constructor', '2023-06-01'), 'CONSTRUCTOR');
  const split = probe.marketSymbolSegments('POL', at('2024-08-01'), at('2024-10-01'));
  assert.deepEqual(JSON.parse(JSON.stringify(split)), [
    { sym: 'MATIC', start: at('2024-08-01'), end: at('2024-09-04') },
    { sym: 'POL', start: at('2024-09-04'), end: at('2024-10-01') }
  ]);
  assert.equal(probe.marketSymbolSegments('ETH', 1, 2).length, 1);

  // Single-day quotes: a POL account's pre-migration day reads MATIC's market,
  // a MATIC account's post-migration day reads POL's.
  let log = [];
  const app = createApp(feed(log));
  assert.equal(await app.fetchHistoricalPrice('POL', '2023-06-01', 'USD', 'crypto'), 0.5,
    'POL before the migration is priced from the MATIC market');
  assert.ok(log.some(u => u.includes('/products/MATIC-USD/candles')), 'MATIC-USD candles were asked');
  assert.ok(!log.some(u => u.includes('/products/POL-USD/candles')), 'no POL market before POL existed');
  assert.equal(await app.fetchHistoricalPrice('MATIC', '2024-11-20', 'USD', 'crypto'), 0.4,
    'MATIC after the migration is priced from the POL archive');
  assert.equal(await app.fetchHistoricalPrice('MATIC', '2023-06-01', 'USD', 'crypto'), 0.5,
    'MATIC before the migration keeps its own (deep Coinbase) history');

  // Chart series: one continuous POL series across the migration day.
  log = [];
  const chartApp = createApp(feed(log));
  const series = await chartApp.fetchNetWorthHistorySeries('POL', 'crypto', 'USD', at('2024-08-20'), at('2024-09-20'));
  const pts = series.points;
  assert.ok(pts.length >= 28, 'the series covers both sides of the migration (' + pts.length + ' points)');
  assert.ok(pts[0].at < at('2024-08-22'), 'starts before the migration');
  assert.ok(pts[pts.length - 1].at >= at('2024-09-19'), 'runs to the end of the range');
  pts.forEach(p => {
    assert.equal(p.price, p.at < at('2024-09-04') ? 0.5 : 0.4, 'each side reads its own ticker at ' + new Date(p.at).toISOString());
  });
  // Every day of the range values, across the migration day included.
  for (let t = at('2024-08-21') + DAY / 2; t < at('2024-09-20'); t += DAY) {
    const v = await chartApp.netWorthHistorySeriesPrice(series, t, 'USD');
    assert.ok(v > 0, 'a price on ' + new Date(t).toISOString().slice(0, 10));
  }
  const matic = await chartApp.fetchNetWorthHistorySeries('MATIC', 'crypto', 'USD', at('2024-08-20'), at('2024-09-20'));
  assert.equal(matic.points.length, pts.length, 'a MATIC account reads the same series');

  // Live: MATIC's own CoinGecko quote is stale; it prices as POL.
  const live = createApp(feed([]));
  const prices = await live.refreshAllPrices(['MATIC', 'POL'], 'USD', { MATIC: 'crypto', POL: 'crypto' });
  assert.equal(prices.MATIC, 0.0614, 'MATIC prices live as POL');
  assert.equal(prices.POL, 0.0614);
  assert.equal(await createApp(feed([])).fetchLivePrice('MATIC', 'USD', 'crypto'), 0.0614);

  // The archive holds MATIC up to the day before the migration (corroborated
  // by the venues that still serve it): with Coinbase out of reach, both
  // sides of a POL chart and a pre-migration day still price from it, with
  // no gap at the migration day.
  const maticArchive = [];
  for (let t = at('2024-01-01'); t < at('2024-09-04'); t += DAY) maticArchive.push([t + DAY - 1, 0.5, 2, ['bitfinex', 'coinbase']]);
  function archivedFeed(log) {
    const base = feed(log);
    return url => {
      url = String(url);
      if (url.includes('/market-history/assets/index.json')) {
        log.push(url);
        return json({ schema: 1, kind: 'index', assets: {
          MATIC: { days: maticArchive.length, first: '2024-01-01', last: '2024-09-03' },
          POL: { days: polArchive.length, first: '2024-09-04', last: '2024-12-31' }
        } });
      }
      if (url.includes('/market-history/assets/MATIC.json')) { log.push(url); return json({ points: maticArchive }); }
      if (url.includes('api.exchange.coinbase.com')) { log.push(url); return Promise.reject(new TypeError('Failed to fetch')); }
      return base(url);
    };
  }
  log = [];
  const archived = createApp(archivedFeed(log));
  assert.equal(await archived.fetchHistoricalPrice('POL', '2024-03-01', 'USD', 'crypto'), 0.5,
    'a pre-migration POL day reads the archived MATIC close');
  const spliced = await archived.fetchNetWorthHistorySeries('POL', 'crypto', 'USD', at('2024-08-01'), at('2024-10-01'));
  assert.equal(spliced.error, '', 'no provider error when the archive covers both sides');
  const days = spliced.points.map(p => Math.floor(p.at / DAY));
  for (let d = days[0]; d <= days[days.length - 1]; d++) assert.ok(days.includes(d), 'a point on day ' + new Date(d * DAY).toISOString().slice(0, 10));
  spliced.points.forEach(p => assert.equal(p.price, p.at < at('2024-09-04') ? 0.5 : 0.4));
  assert.ok(!log.some(u => u.includes('api.exchange.coinbase.com')), 'the archive answered: Coinbase was not needed');

  // A side read under the other ticker names it in the error.
  const blocked = createApp(url => String(url).includes('/market-history/') || String(url).includes('coinbase.com') || String(url).includes('coingecko.com')
    ? Promise.reject(new TypeError('Failed to fetch')) : feed([])(url));
  const failed = await blocked.fetchNetWorthHistorySeries('POL', 'crypto', 'USD', at('2024-08-01'), at('2024-10-01'));
  assert.match(failed.error, /(^|; )MATIC: /, 'the MATIC side is named: ' + failed.error);

  console.log('asset-succession tests passed');
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
