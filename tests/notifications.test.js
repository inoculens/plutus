#!/usr/bin/env node
'use strict';
// Notification center rules: alerts add up and count, silent ones replace the
// previous one about the same thing and never pop up, and the price refresh
// files each problem in the right category.

const assert = require('node:assert/strict');
const vm = require('node:vm');

const src = require('./app-source').appSource();
const noop = () => {};

function createApp(fetchImpl, store) {
  store = store || new Map();
  const el = () => new Proxy(function () {}, {
    get: (target, key) => key === 'style' ? {} : key === 'classList'
      ? { add: noop, remove: noop, toggle: noop, contains: () => false }
      : key === 'querySelectorAll' ? () => [] : key === 'querySelector' ? () => null : noop,
    set: () => true,
    apply: () => el()
  });
  const C = {
    console, setTimeout: (f, ms) => setTimeout(f, Math.min(ms || 0, 20)), clearTimeout, setInterval: noop,
    Promise, Map, Set, BigInt, JSON, Math, Date,
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    document: {
      getElementById: () => null, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [],
      createElement: () => el(), body: el(), documentElement: el(), readyState: 'loading', hidden: true
    },
    navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' }, addEventListener: noop,
    fetch: url => fetchImpl(String(url)),
    matchMedia: () => ({ matches: false, addEventListener: noop }), requestAnimationFrame: noop, Event: function () {},
    crypto: { getRandomValues: v => v, subtle: {} }, history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
  };
  C.window = C; C.self = C; C.globalThis = C;
  vm.createContext(C);
  vm.runInContext(src, C, { filename: 'app-scripts.js' });
  C.store = store;
  return C;
}
const ok = body => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
const down = () => Promise.resolve({ ok: false, status: 451 });
const list = (C, silent) => Array.from(C.notifAll()).filter(n => n.silent === silent);

async function main() {
  const keepAlive = setInterval(noop, 50);

  // 1. Alerts add up; the same unread one raises its count; once read, the
  //    next one is a new entry.
  {
    const C = createApp(down);
    C.notifAlert('A failed', 'error', { title: 'A', lines: ['why'] });
    C.notifAlert('B failed', 'error', { lines: ['why'] });
    C.notifAlert('A failed', 'error', { title: 'A', lines: ['why now'] });
    assert.deepEqual(list(C, false).map(n => [n.msg, n.count]).sort(), [['A failed', 2], ['B failed', 1]]);
    assert.deepEqual(Array.from(list(C, false).find(n => n.msg === 'A failed').lines), ['why now'], 'the newest details');
    assert.equal(C.notifUnread(), 2);
    C.notifMarkRead();
    assert.equal(C.notifUnread(), 0);
    C.notifAlert('A failed', 'error', { lines: ['again'] });
    assert.equal(list(C, false).length, 3);
    assert.equal(C.notifUnread(), 1);
  }

  // 2. Silent: the same key replaces, never counts; kept across reloads.
  {
    const C = createApp(down);
    C.notifySilent('price-quiet:COVAL', 'first');
    C.notifySilent('price-quiet:MOBILE', 'other');
    C.notifySilent('price-quiet:COVAL', 'second');
    assert.deepEqual(list(C, true).map(n => n.msg).sort(), ['other', 'second']);
    assert.equal(C.notifUnread(), 0);
    const again = createApp(down, C.store);
    assert.equal(list(again, true).length, 2, 'survives a reload');
    again.notifClearAll();
    assert.equal(list(createApp(down, C.store), true).length, 0);
  }

  // 3. Damaged storage reads as empty; each category is capped on its own.
  {
    const store = new Map([['inoculens.notifications.v1', '{not json']]);
    const C = createApp(down, store);
    assert.equal(C.notifAll().length, 0);
    C.notifySilent('keep', 'kept');
    for (let i = 0; i < 80; i++) C.notifAlert('alert ' + i, 'error', { lines: ['x'] });
    assert.equal(list(C, false).length, 50);
    assert.equal(list(C, true).length, 1, 'alerts never push silent ones out');
    assert.equal(createApp(down, new Map([['inoculens.notifications.v1', '[null, 5, {"msg":"no date"}, {"msg":"ok","at":5}]']])).notifAll().length, 1);
  }

  // 4. The price refresh: a coin no longer held and a quiet held coin are
  //    silent; a held coin that cannot be priced is an alert.
  {
    const lock = { pair: 'USD/USD', rate: 1, source: '1:1', interpolated: false };
    const trade = (id, sym, type, date) => ({ id, type, symbol: sym, qty: '10', total: 100, currency: 'USD', date, fee: 0, feeCurrency: 'USD',
      note: '', fxLock: lock, accountId: sym, createdAt: '2025-01-01T00:00:00.000Z' });
    const C = createApp(url => url.startsWith('https://api.coingecko.com/api/v3/simple/price')
      ? ok({ 'circuits-of-value': { usd: 0.000014, last_updated_at: Math.floor(Date.now() / 1000) - 5 * 3600 } }) : down());
    const st = C.defaultState();
    st.settings.mainCurrency = 'USD';
    st.accounts = ['COVAL', 'KAVA', 'HNT'].map(t => ({ id: t, name: t, ticker: t, kind: 'crypto', createdAt: '2025-01-01T00:00:00.000Z' }));
    st.trades = [trade('1', 'COVAL', 'buy', '2025-01-02'), trade('2', 'KAVA', 'buy', '2025-01-02'), trade('3', 'KAVA', 'sell', '2025-01-03'),
      trade('4', 'HNT', 'buy', '2025-01-02')];
    C.saveState(st);
    const banners = [];
    C.showBanner = (msg, kind, details) => banners.push(details);
    await C.refreshPrices();
    assert.equal(C.livePrices.COVAL, 0.000014, 'the quiet coin is valued');
    assert.deepEqual(list(C, true).map(n => n.key).sort(), ['price-quiet:COVAL', 'price-unheld:KAVA']);
    assert.equal(banners.length, 1);
    assert.equal(banners[0].lines.length, 1);
    assert.match(banners[0].lines[0], /^HNT — /, 'only the held coin without a price is an alert');

    const s2 = C.loadState();
    s2.trades.push(trade('5', 'HNT', 'sell', '2025-01-04'));
    C.saveState(s2);
    await C.refreshPrices();
    assert.equal(banners.length, 1, 'sold: no more banner');
    assert.equal(list(C, true).length, 3);
  }

  clearInterval(keepAlive);
  completed = true;
  console.log('notification checks passed');
  process.exit(0);
}

let completed = false;
process.on('exit', code => {
  if (!completed && code === 0) { console.error('notification test exited before completing'); process.exitCode = 1; }
});
main().catch(error => { console.error(error); process.exit(1); });
