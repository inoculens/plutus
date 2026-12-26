#!/usr/bin/env node
'use strict';
// DefiLlama crypto history: the days no archive or exchange candle covers
// (before a listing, after a delisting) are priced at their daily close, per
// record and in the chart; a price from another moment is never used, and an
// exchange close always wins over the aggregator's.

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
  const urls = [];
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
    addEventListener: noop, fetch: url => { urls.push(String(url)); return fetchImpl(String(url)); },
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
  context.urls = urls;
  return context;
}

const ok = body => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
const missing = () => Promise.resolve({ ok: false, status: 404 });
const DAY = 86400;
const closeOf = day => Date.parse(day + 'T23:59:59Z') / 1000;
const point = (id, price, timestamp) => ok({ coins: { ['coingecko:' + id]: { price, timestamp, symbol: 'X', confidence: 0.99 } } });

async function main() {
  const keepAlive = setInterval(noop, 50);

  // 1. A day outside the archive and Coinbase is priced at its close, asked
  //    by CoinGecko id, and CoinGecko itself is not needed.
  {
    const close = closeOf('2022-01-01');
    const app = createApp(url => url === 'https://coins.llama.fi/prices/historical/' + close + '/coingecko:kava?searchWidth=12h'
      ? point('kava', 4.54, close + 64) : missing());
    assert.equal(await app.fetchHistoricalPrice('KAVA', '2022-01-01', 'USD', 'crypto'), 4.54);
    assert.ok(!app.urls.some(u => u.includes('api.coingecko.com')), 'CoinGecko is only asked after DefiLlama');
  }

  // 2. A price recorded more than 12 hours from the close, zero, or missing is
  //    unknown (never 0, never another day's), and the next source is asked.
  {
    const close = closeOf('2025-09-01');
    for (const [name, answer] of [
      ['too far away', () => point('helium-mobile', 0.0003, close - 13 * 3600)],
      ['zero', () => point('helium-mobile', 0, close)],
      ['no timestamp', () => ok({ coins: { 'coingecko:helium-mobile': { price: 0.0003 } } })],
      ['empty', () => ok({ coins: {} })]
    ]) {
      const app = createApp(url => url.includes('coins.llama.fi') ? answer() : missing());
      assert.equal(await app.fetchHistoricalPrice('MOBILE', '2025-09-01', 'USD', 'crypto'), null, name + ' stays unknown');
      assert.ok(app.urls.some(u => u.includes('api.coingecko.com')), name + ': CoinGecko is asked next');
    }
  }

  // 3. An exchange close wins: Coinbase's candle is used, DefiLlama not asked.
  {
    const app = createApp(url => url.includes('/products/MOBILE-USD/candles')
      ? ok([[Date.UTC(2024, 2, 1) / 1000, 0.003, 0.004, 0.0035, 0.0033, 1]]) : missing());
    assert.equal(await app.fetchHistoricalPrice('MOBILE', '2024-03-01', 'USD', 'crypto'), 0.0033);
    assert.ok(!app.urls.some(u => u.includes('coins.llama.fi')));
  }

  // 4. Another fiat goes through the official fixing of that day.
  {
    const close = closeOf('2022-06-01');
    const app = createApp(url => {
      if (url.includes('coins.llama.fi')) return point('helium', 8.76, close);
      if (url.includes('frankfurter') && url.includes('date=2022-06-01')) return ok({ date: '2022-06-01', rate: 0.93 });
      return missing();
    });
    const eur = await app.fetchHistoricalPrice('HNT', '2022-06-01', 'EUR', 'crypto');
    assert.ok(Math.abs(eur - 8.76 * 0.93) < 1e-9, 'USD close times the fixing of the day (got ' + eur + ')');
  }

  // 5. Today is asked at the current time, never at a moment in the future.
  {
    const app = createApp(missing);
    const today = new Date().toISOString().slice(0, 10);
    await app.fetchLlamaHistory('COVAL', today, 'USD');
    const asked = Number((app.urls[0] || '').split('/historical/')[1].split('/')[0]);
    assert.ok(asked <= Math.ceil(Date.now() / 1000), 'no future timestamp');
  }

  // 6. A custom ticker, even one named like a built-in, is never asked.
  {
    const app = createApp(missing);
    for (const sym of ['NOPE', 'constructor', '__proto__']) assert.equal(await app.fetchLlamaHistory(sym, '2022-01-01', 'USD'), null);
    assert.equal(app.urls.length, 0);
  }

  // 7. The chart: two years with nothing but DefiLlama. At most 500 points a
  //    request, one point a day, no gap, and CoinGecko is not needed.
  {
    const start = Date.UTC(2022, 0, 1);
    const end = Date.UTC(2024, 0, 1);
    const spans = [];
    const app = createApp(url => {
      if (!url.startsWith('https://coins.llama.fi/chart/coingecko:kava?')) return missing();
      const q = new URL(url).searchParams;
      const from = Number(q.get('start'));
      const span = Number(q.get('span'));
      spans.push(span);
      const prices = [];
      // Real answers drift around the close, on both sides of midnight.
      for (let i = 0; i < span; i++) prices.push({ timestamp: from + i * DAY + (i % 2 ? 1800 : -1800), price: 2 + i / 1000 });
      return ok({ coins: { 'coingecko:kava': { symbol: 'KAVA', confidence: 0.99, prices } } });
    });
    const series = await app.fetchNetWorthHistorySeries('KAVA', 'crypto', 'USD', start, end);
    assert.equal(series.error || '', '');
    assert.ok(spans.length === 2 && spans.every(s => s <= 500), 'two requests within the limit: ' + spans);
    const days = Array.from(series.points, p => Math.round((p.at / 1000 - 86399) / DAY));
    assert.equal(new Set(days).size, days.length, 'one point a day');
    for (let i = 1; i < days.length; i++) assert.equal(days[i] - days[i - 1], 1, 'no day is skipped');
    assert.ok(!app.urls.some(u => u.includes('api.coingecko.com')));
  }

  // 8. The chart keeps every archive day and takes only the others.
  {
    const start = Date.UTC(2022, 11, 1);
    const end = Date.UTC(2023, 1, 28);
    const listed = Date.UTC(2023, 0, 19);
    const rows = [];
    for (let t = listed; t <= end; t += DAY * 1000) rows.push([t + DAY * 1000 - 1, 1, 2, ['coinbase', 'okx']]);
    const app = createApp(url => {
      if (url.endsWith('daily.json')) return ok({ schema: 1, quoteCurrency: 'USD', timeframe: '1d', assets: { KAVA: { points: rows } } });
      if (!url.startsWith('https://coins.llama.fi/chart/')) return missing();
      const q = new URL(url).searchParams;
      const prices = Array.from({ length: Number(q.get('span')) }, (_, i) => ({ timestamp: Number(q.get('start')) + i * DAY, price: 9 }));
      return ok({ coins: { 'coingecko:kava': { prices } } });
    });
    const series = await app.fetchNetWorthHistorySeries('KAVA', 'crypto', 'USD', start, end);
    const before = series.points.filter(p => p.at < listed);
    const after = series.points.filter(p => p.at >= listed && p.at < end);
    assert.ok(before.length >= 48 && before.every(p => p.price === 9), 'the days before the archive come from DefiLlama');
    assert.ok(after.length >= 39 && after.every(p => p.price === 1), 'the archive\'s days are untouched');
  }

  // 9. Days without a trade keep the last known price until the next one, in
  //    the chart and for a record; days before the first price stay unknown.
  {
    const start = Date.UTC(2026, 1, 1);
    const end = Date.UTC(2026, 3, 1);
    const quiet = new Set([20, 21, 22, 23, 24]);
    const feed = broken => url => {
      if (!url.startsWith('https://coins.llama.fi/chart/')) return missing();
      if (broken) return Promise.resolve({ ok: false, status: 500 });
      const q = new URL(url).searchParams;
      const from = Number(q.get('start'));
      const prices = [];
      for (let n = 0; n < Number(q.get('span')); n++) {
        const i = Math.floor((from + n * DAY - start / 1000) / DAY); // day of the range; earlier ones are negative
        if (!quiet.has(i)) prices.push({ timestamp: from + n * DAY, price: i < 20 ? 5 : 8 });
      }
      return ok({ coins: { 'coingecko:circuits-of-value': { prices } } });
    };
    const app = createApp(feed(false));
    const series = await app.fetchNetWorthHistorySeries('COVAL', 'crypto', 'USD', start, end);
    assert.equal(series.error || '', '', 'a quiet market is not an error');
    const at = day => app.netWorthHistorySeriesPrice(series, start + day * DAY * 1000 + 86399000, 'USD');
    for (const day of [19, 20, 22, 24]) assert.equal(await at(day), 5, 'day ' + day + ' keeps the last known price');
    assert.equal(await at(25), 8, 'the next real price ends the flat line');

    // A range that starts on quiet days carries the price from before it.
    const later = start + 21 * DAY * 1000;
    const inside = await createApp(feed(false)).fetchNetWorthHistorySeries('COVAL', 'crypto', 'USD', later, end);
    assert.equal(inside.error || '', '');
    assert.equal(await app.netWorthHistorySeriesPrice(inside, later + 3600000, 'USD'), 5, 'the first day has a price too');

    const down = await createApp(feed(true)).fetchNetWorthHistorySeries('COVAL', 'crypto', 'USD', start, end);
    assert.equal(down.points.length, 0, 'an outage draws no flat line');
    assert.ok(down.error, 'and is reported');
  }
  {
    const close = closeOf('2026-04-05');
    const list = prices => ok({ coins: { 'coingecko:circuits-of-value': { prices } } });
    const day = async answer => createApp(url => url.includes('coins.llama.fi/chart/') ? answer() : url.includes('coins.llama.fi')
      ? ok({ coins: {} }) : missing()).fetchHistoricalPrice('COVAL', '2026-04-05', 'USD', 'crypto');
    assert.equal(await day(() => list([{ timestamp: close - 4 * DAY, price: 4 }, { timestamp: close - 3 * DAY, price: 5 }])), 5, 'the last day with a price');
    assert.equal(await day(() => list([{ timestamp: close - 60 * DAY, price: 4 }])), null, 'too old stays unknown');
    assert.equal(await day(() => list([{ timestamp: close + 2 * DAY, price: 4 }])), null, 'a later price is never used');
    assert.equal(await day(() => list([])), null, 'nothing known stays unknown');
  }

  clearInterval(keepAlive);
  completed = true;
  console.log('DefiLlama history checks passed');
  process.exit(0);
}

let completed = false;
process.on('exit', code => {
  if (!completed && code === 0) {
    console.error('DefiLlama history test exited before completing');
    process.exitCode = 1;
  }
});

main().catch(error => {
  console.error(error);
  process.exit(1);
});
