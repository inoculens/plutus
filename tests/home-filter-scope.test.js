#!/usr/bin/env node
'use strict';
// The home asset filter scopes every hero figure, not only the cards: with
// BTC selected, Invested, Spent, P&L, the totals line and the Holdings line
// all cover the BTC accounts alone, and Holdings sums their native amounts
// exactly. Without a filter the hero stays as it was (no Holdings line,
// every record counted). All figures are invented. Loads the app in a
// stubbed vm context with a minimal fake DOM.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('./app-source').appSource();
const store = new Map();
const noop = () => {};

function fakeEl(tag) {
  const t = { tag, children: [], className: '', attrs: {}, style: {}, dataset: {}, textContent: '', hidden: false, parentNode: null };
  t.classList = { add: noop, remove: noop, toggle: noop, contains: () => false };
  t.appendChild = c => { t.children.push(c); try { c.parentNode = t; } catch (e) { /* ignore */ } return c; };
  t.append = (...cs) => cs.forEach(c => t.appendChild(c));
  t.insertBefore = c => t.appendChild(c);
  t.removeChild = c => c;
  t.setAttribute = (k, v) => { t.attrs[k] = String(v); };
  t.getAttribute = k => (k in t.attrs ? t.attrs[k] : null);
  t.removeAttribute = k => { delete t.attrs[k]; };
  t.hasAttribute = k => k in t.attrs;
  t.querySelector = () => fakeEl('div');
  t.querySelectorAll = () => [];
  t.cloneNode = () => fakeEl(tag);
  return new Proxy(t, { get: (o, k) => (k in o ? o[k] : (typeof k === 'symbol' ? undefined : noop)), set: (o, k, v) => { o[k] = v; return true; } });
}

const C = {
  console, setTimeout: noop, clearTimeout: noop, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date,
  localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
  document: { getElementById: () => null, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], createElement: fakeEl, createElementNS: (ns, tag) => fakeEl(tag), createTextNode: s => ({ textContent: String(s) }), body: fakeEl('body'), documentElement: fakeEl('html'), readyState: 'loading' },
  navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' }, addEventListener: noop,
  fetch: () => Promise.reject(new Error('no net')), matchMedia: () => ({ matches: false, addEventListener: noop }),
  requestAnimationFrame: noop, Event: function () {}, crypto: { getRandomValues: a => a, subtle: {} },
  history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
};
C.window = C; C.self = C; C.globalThis = C;
vm.createContext(C);
vm.runInContext(src, C, { filename: 'app-scripts.js' });
C.render = noop;
C.updateNetWorthHistory = noop;
C.isPriceLoading = () => false;
C.anyPriceLoading = () => false;

const fx = { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false };
const mk = o => Object.assign({ total: 0, currency: 'EUR', fee: 0, feeCurrency: 'EUR', note: '', fxLock: fx, createdAt: '2025-01-01T00:00:00Z' }, o);
const accounts = [
  { id: 'btcA', name: 'Cold', ticker: 'BTC', kind: 'crypto' },
  { id: 'btcB', name: 'Exchange', ticker: 'BTC', kind: 'crypto' },
  { id: 'ethC', name: 'Ether', ticker: 'ETH', kind: 'crypto' },
  { id: 'eurD', name: 'Bank', ticker: 'EUR', kind: 'cash' }
];
const trades = [
  mk({ id: 'b1', type: 'buy', symbol: 'BTC', qty: 0.1, total: 3000, date: '2025-02-01', accountId: 'btcA' }),
  mk({ id: 'b2', type: 'buy', symbol: 'BTC', qty: 0.2, total: 7000, date: '2025-02-02', accountId: 'btcB' }),
  mk({ id: 'b3', type: 'buy', symbol: 'ETH', qty: 2, total: 5000, date: '2025-02-03', accountId: 'ethC' }),
  mk({ id: 'e1', type: 'expense', symbol: 'BTC', total: 40, date: '2025-02-04', accountId: 'btcB' }),
  mk({ id: 'e2', type: 'expense', symbol: 'ETH', total: 900, date: '2025-02-05', accountId: 'ethC' }),
  mk({ id: 'i1', type: 'income', symbol: 'EUR', qty: 1000, total: 1000, date: '2025-02-06', accountId: 'eurD' })
];

function paintHome(filter) {
  const els = {};
  ['accounts', 'summary-cards', 'hero', 'overview', 'networth-history', 'fab-trade', 'landing',
    'hero-value', 'hero-value-num', 'hero-networth', 'hero-networth-value', 'hero-networth-note',
    'hero-holdings', 'hero-holdings-value', 'hero-entry', 'hero-entry-value', 'hero-metrics', 'hero-invested', 'hero-spent', 'hero-pl', 'tb-totals'
  ].forEach(id => { els[id] = fakeEl(id); });
  els['hero-holdings'].hidden = true;
  els['hero-entry'].hidden = true;
  C.document.getElementById = id => els[id] || null;
  const settings = { mainCurrency: 'EUR', costMethod: 'average' };
  if (filter) settings.accountFilter = filter;
  C.livePrices = { BTC: 40000, ETH: 3000 };
  C.renderAccounts({ accounts: accounts.map(a => Object.assign({}, a)), trades: trades.map(t => JSON.parse(JSON.stringify(t))), settings });
  return els;
}
const num = el => Number(el.getAttribute('data-value'));

// --- Unfiltered: every record counts, no Holdings line ---------------------
let h = paintHome(null);
assert.equal(num(h['hero-invested']), 15000, 'unfiltered Invested covers every buy');
assert.equal(num(h['hero-spent']), 940, 'unfiltered Spent covers every expense');
assert.equal(h['hero-holdings'].hidden, true, 'no Holdings line without a filter');
assert.equal(h['hero-entry'].hidden, true, 'no Avg entry without a filter');
assert.match(String(h['tb-totals'].textContent), /^4 accounts · /, 'unfiltered totals line counts every account');

// --- BTC only: every hero figure covers the BTC accounts alone --------------
h = paintHome(['BTC']);
assert.equal(num(h['hero-invested']), 10000, 'filtered Invested: BTC buys only');
assert.equal(num(h['hero-spent']), 40, 'filtered Spent: BTC expenses only');
// 0.3 BTC at 40 000 = 12 000 on a 10 000 cost; the 40 expense is a loss.
assert.equal(num(h['hero-networth-value']), 12000, 'filtered net worth: BTC holdings only');
assert.ok(Math.abs(num(h['hero-pl']) - 1960) < 1e-6, 'filtered P&L: BTC positions only (gain minus the BTC account expense)');
assert.equal(h['hero-holdings'].hidden, false, 'Holdings line shows with a filter');
assert.equal(String(h['hero-holdings-value'].textContent), C.fmtQty(0.3, 'BTC') + ' BTC', 'Holdings: exact native sum (0.1 + 0.2, no float dust)');
assert.match(String(h['tb-totals'].textContent), /^2 of 4 accounts · /, 'filtered totals line says how many accounts it covers');
// Avg entry across both BTC accounts: (3 000 + 7 000) / 0.3 BTC.
assert.equal(h['hero-entry'].hidden, false, 'Avg entry shows when one asset is filtered');
assert.ok(Math.abs(num(h['hero-entry-value']) - 10000 / 0.3) < 1e-6, 'Avg entry is cost-weighted over the filtered accounts');
assert.equal(String(h['hero-entry-value'].textContent), C.fmtMoney(10000 / 0.3, 'EUR'));

// --- Several assets: one entry each, cash in its own fiat ------------------
h = paintHome(['BTC', 'EUR']);
assert.equal(String(h['hero-holdings-value'].textContent),
  C.fmtQty(0.3, 'BTC') + ' BTC · ' + C.fmtQty(1000, 'EUR') + ' EUR', 'Holdings lists each filtered asset, cash included');
assert.equal(num(h['hero-invested']), 10000, 'cash stays out of Invested');
assert.equal(num(h['hero-networth-value']), 13000, 'cash balance counts toward net worth');
assert.equal(h['hero-entry'].hidden, true, 'no Avg entry when several assets are filtered');

// --- Cash alone has no entry price ----------------------------------------
h = paintHome(['EUR']);
assert.equal(h['hero-entry'].hidden, true, 'no Avg entry for a fiat-only filter');

// --- A sold-out filtered asset reads 0, not nothing -------------------------
assert.deepEqual(JSON.parse(JSON.stringify(C.summaryNativeHoldings([], [], ['ETH']).map(x => x.symbol))), ['ETH']);

console.log('home-filter-scope: ok');
