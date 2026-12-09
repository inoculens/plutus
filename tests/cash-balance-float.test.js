#!/usr/bin/env node
'use strict';
// A fiat account's Value is what it holds now: balance x today's rate. An
// emptied account is worth exactly 0, whatever rates its records were booked
// at. Regression: income floats at today's rate, but money that left by
// transfer or exchange stayed on its own day's lock, so an emptied USD
// account kept a phantom Value (the FX drift between the two days).
// All figures are invented. Loads the app in a stubbed vm context.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('./app-source').appSource();
const noop = () => {};
const C = {
  console, setTimeout: noop, clearTimeout: noop, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date,
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  document: { getElementById: () => null, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({}), body: {}, documentElement: {}, readyState: 'loading' },
  navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' }, addEventListener: noop,
  fetch: () => Promise.reject(new Error('no net')), matchMedia: () => ({ matches: false, addEventListener: noop }),
  requestAnimationFrame: noop, Event: function () {}, crypto: { getRandomValues: a => a, subtle: {} },
  history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
};
C.window = C; C.self = C; C.globalThis = C;
vm.createContext(C);
vm.runInContext(src, C, { filename: 'app-scripts.js' });

// Today's USD->EUR fixing; null = not fetched yet.
let today = 0.86;
vm.runInContext('getCachedRate = function (d, f, t) { f = String(f).toUpperCase(); t = String(t).toUpperCase(); if (f === t) return { rate: 1, source: "1:1" }; return (globalThis.__today && f === "USD" && t === "EUR") ? { rate: globalThis.__today, source: "test" } : null; };', C);
const setToday = r => { today = r; C.__today = r; };
setToday(0.86);

const fx = rate => ({ pair: 'USD/EUR', rate, source: 'test', interpolated: false });
let n = 0;
const income = (date, qty, rate) => ({ id: 't' + (++n), type: 'income', symbol: 'USD', qty, total: qty * rate, currency: 'EUR', date, accountId: 'usd', fxLock: fx(rate) });
const expense = (date, qty, rate) => ({ id: 't' + (++n), type: 'expense', symbol: 'USD', qty, total: qty * rate, currency: 'EUR', date, accountId: 'usd', fxLock: fx(rate) });
// USD -> EUR exchange (stored as a cross-fiat transfer).
const exchange = (date, qty, rate) => ({
  id: 't' + (++n), type: 'transfer', symbol: 'USD', qty, networkFee: 0, total: 0, currency: 'EUR', date, accountId: 'usd',
  fxLock: fx(rate), fromFxLock: fx(rate),
  outputs: [{ toAccountId: 'eur', qty, toQty: Number((qty * rate).toFixed(2)), toSymbol: 'EUR' }]
});
const bal = trades => C.cashBalance(trades, 'usd', 'EUR');

// Emptied by an exchange on a day with another rate: worth exactly 0.
{
  const b = bal([income('2025-01-10', 100, 0.85), exchange('2025-06-01', 100, 0.8583)]);
  assert.equal(b.native, 0);
  assert.equal(b.main, 0, 'an empty account has no value, got ' + b.main);
}
// Same with no current rate cached yet: still 0.
{
  setToday(null);
  const b = bal([income('2025-01-10', 100, 0.85), exchange('2025-06-01', 100, 0.8583)]);
  assert.equal(b.main, 0);
  setToday(0.86);
}
// Emptied by income, expense and exchange mixed: 0.
{
  const b = bal([income('2025-01-10', 100, 0.85), expense('2025-02-01', 30, 0.9), exchange('2025-06-01', 70, 0.8583)]);
  assert.equal(b.native, 0);
  assert.equal(b.main, 0);
}
// Partly held: the remainder is worth balance x today's rate.
{
  const b = bal([income('2025-01-10', 100, 0.85), exchange('2025-06-01', 40, 0.8583)]);
  assert.equal(b.native, 60);
  assert.equal(b.main, 51.6, '60 USD x 0.86');
}
// No current rate yet: the per-record fallback stays as before.
{
  setToday(null);
  const b = bal([income('2025-01-10', 100, 0.85), exchange('2025-06-01', 40, 0.8583)]);
  assert.equal(b.main, Math.round((85 - 40 * 0.8583) * 100) / 100);
  setToday(0.86);
}
// Main-fiat account: value is the balance itself.
{
  const t = { id: 'e1', type: 'income', symbol: 'EUR', qty: 120, total: 120, currency: 'EUR', date: '2025-01-01', accountId: 'eur', fxLock: { pair: 'EUR/EUR', rate: 1 } };
  const b = C.cashBalance([t], 'eur', 'EUR');
  assert.equal(b.main, 120);
}
// The net worth chart's frozen mode (floatIncome false) keeps booked rates.
{
  const b = C.cashBalance([income('2025-01-10', 100, 0.85), exchange('2025-06-01', 40, 0.8583)], 'usd', 'EUR', false);
  assert.equal(b.main, Math.round((85 - 40 * 0.8583) * 100) / 100);
}
console.log('cash-balance-float: ok');
