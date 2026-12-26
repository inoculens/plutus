#!/usr/bin/env node
'use strict';
// The headline of a record card (js/ui/record-figure.js): the sign follows what
// the record did to the account in view, an arrival shows what landed, and the
// short amount never loses a digit without the … marker.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { appSource } = require('./app-source');

const noop = () => {};
const el = () => ({ style: {}, classList: { add: noop, remove: noop, toggle: noop, contains: () => false }, setAttribute: noop, getAttribute: () => null, addEventListener: noop, appendChild: noop, querySelector: () => null, querySelectorAll: () => [] });
const store = {};
const C = { console, Intl, Date, Math, JSON, URL, setTimeout: noop, clearTimeout: noop, setInterval: noop, clearInterval: noop,
  localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
  document: Object.assign(el(), { getElementById: () => null, createElement: el, documentElement: el(), body: el(), head: el(), readyState: 'loading' }),
  navigator: { language: 'en-US' }, location: { protocol: 'file:', pathname: '/', hash: '', search: '', hostname: '' }, addEventListener: noop, fetch: () => Promise.reject(new Error('offline')) };
C.window = C; C.self = C; C.globalThis = C;
vm.createContext(C);
vm.runInContext(appSource(), C);

const text = (q, s) => C.fmtQty(q, s) + ' ' + s;
const fig = (t, scope, kind, now) => { const f = C.recordFigures(Object.assign({ currency: 'EUR', fee: 0 }, t), kind || 'crypto', 'EUR', scope || ['a'], text, now || null); return [f.main, f.sub, f.pct]; };

// Short amounts: padding zeros go, digits only with the marker.
assert.equal(C.recordShortQty('1.00000000 BTC'), '1 BTC');
assert.equal(C.recordShortQty('0.03000000 BTC'), '0.03 BTC');
assert.equal(C.recordShortQty('100 ADA'), '100 ADA', 'whole amounts keep their zeros');
for (const t of ['1,000 sats', '1.000 sats', '12,500,000 sats', '1,000 ADA', '0.5 ETH']) assert.equal(C.recordShortQty(t), t, 'never touched: ' + t);
assert.equal(C.recordShortQty('1,250.00000000 BTC'), '1,250 BTC');
assert.equal(C.recordShortQty('0,10000000 BTC'), '0,1 BTC');
assert.equal(C.recordShortQty('0.000000001234 XMR'), '0.000000001234 XMR', 'tiny is not zero');
assert.equal(C.recordShortQty('1.452358452154525712 AAVE'), '1.45235845… AAVE');

// Buys arrive, sells leave; only a buy carries its percentage.
const up = { pct: 50, cls: 'trade-now-gain' };
assert.deepEqual(fig({ type: 'buy', symbol: 'BTC', qty: 1, total: 20000 }, ['a'], 'crypto', up), ['+1 BTC', '€20,000.00', '+50%']);
assert.deepEqual(fig({ type: 'sell', symbol: 'BTC', qty: 0.1, total: 3000 }, ['a'], 'crypto', up), ['−0.1 BTC', '€3,000.00', '']);
assert.deepEqual(fig({ type: 'income', symbol: 'ADA', qty: 5, total: 0 }), ['+5 ADA', '', ''], 'free income: no made-up value');

// Cash: the amount is money already, so it is not said twice.
assert.deepEqual(fig({ type: 'expense', symbol: 'EUR', qty: 10, total: 10 }, ['a'], 'cash'), ['−€10.00', '', '']);
assert.deepEqual(fig({ type: 'expense', symbol: 'BTC', qty: '', total: 12 }), ['−€12.00', '', ''], 'a fiat-only expense shows its money');

// Transfers, from each side.
const move = { type: 'transfer', symbol: 'BTC', qty: 0.03, networkFee: 0.0001, accountId: 'a', outputs: [{ toAccountId: 'b', qty: 0.02 }, { toAccountId: 'c', qty: 0.0099 }] };
assert.equal(fig(move, ['a'])[0], '−0.03 BTC');
assert.equal(fig(move, ['b'])[0], '+0.02 BTC', 'only what reached this account');
assert.equal(fig(move, ['b', 'c'])[0], '+0.0299 BTC', 'exact sum of both arrivals');
assert.equal(fig(move, ['a', 'b', 'c'])[0], '0.03 BTC', 'inside the view: neither in nor out');
const old = { type: 'transfer', symbol: 'BTC', qty: 0.5, networkFee: 0.001, accountId: 'a', toAccountId: 'b' };
assert.deepEqual([fig(old, ['a'])[0], fig(old, ['b'])[0]], ['−0.5 BTC', '+0.499 BTC']);
const swapFiat = { type: 'transfer', symbol: 'EUR', qty: 200, accountId: 'a', outputs: [{ toAccountId: 'b', qty: 200, toSymbol: 'RON', toQty: 995.3 }] };
assert.match(fig(swapFiat, ['b'], 'cash')[0], /^\+.*995\.30/, 'an exchange shows the money that arrived');
assert.match(fig(swapFiat, ['b'], 'cash')[0], /RON/);
const joint = { type: 'transfer', symbol: 'XMR', qty: 2.5, accountId: 'a', sources: [{ accountId: 'a', qty: 1, fee: '' }, { accountId: 'b', qty: 1.5, fee: '' }], outputs: [{ toAccountId: 'c', qty: 2.5 }] };
assert.equal(fig(joint, ['b'])[0], '−1.5 XMR', 'a shared transfer counts this account\'s part');

console.log('record-figure: OK');
