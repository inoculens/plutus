#!/usr/bin/env node
'use strict';
// The balance guard and float rounding (js/ledger/holdings-timeline.js): the
// exact full balance of an 18-decimal coin can always be spent, however its
// buys add up as floats, and spending more than that is still refused. All
// figures are invented. Loads the app in a stubbed vm context.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('./app-source').appSource();
const store = new Map();
const noop = () => {};
const C = {
  console, setTimeout: noop, clearTimeout: noop, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date,
  localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
  document: { getElementById: () => null, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({ style: {}, setAttribute: noop, appendChild: noop, addEventListener: noop }), readyState: 'loading' },
  navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' }, addEventListener: noop,
  fetch: () => Promise.reject(new Error('no net')), matchMedia: () => ({ matches: false, addEventListener: noop }),
  requestAnimationFrame: noop, Event: function () {}, crypto: { getRandomValues: a => a, subtle: {} },
  history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
};
C.window = C; C.self = C; C.globalThis = C;
vm.createContext(C);
vm.runInContext(src, C, { filename: 'app-scripts.js' });

let n = 0;
const rec = (type, qty, date, symbol, more) => Object.assign({ id: 'r' + (++n), type, symbol: symbol || 'ETH', qty, accountId: 'A', date: date || '2025-01-01' }, more);
const refused = (list, draft, editId) => C.heldTimelineConflict(list, draft, editId || null);

// 0.2078 + 0.3879 + 0.2382 is 0.8338999999999999 as floats.
const buys = [0.2078, 0.3879, 0.2382].map(q => rec('buy', q));
assert.equal(refused(buys, rec('sell', 0.8339)), null, 'the full balance can be sold');
assert.ok(refused(buys, rec('sell', '0.8339000000001')), 'more than the balance cannot');
assert.ok(refused(buys, rec('sell', 0.834)));
assert.equal(refused(buys, rec('expense', 0.8339)), null);
assert.equal(refused(buys, rec('transfer', 0.8339, null, null, { networkFee: 0.0001, outputs: [{ label: 'x', qty: 0.8338 }] })), null);
const held = [0.2078, 0.3879, 0.2382].map(q => rec('custody-in', q));
assert.equal(refused(held, rec('custody-out', 0.8339)), null, 'third-party funds follow the same rule');
assert.ok(refused(held, rec('custody-out', 0.834)));

// Books already short by a real amount: unrelated records stay possible,
// making it worse does not.
const short = buys.concat([rec('sell', 5, '2025-03-01')]);
assert.equal(refused(short, rec('buy', 0.0001)), null);
assert.ok(refused(short, rec('sell', 0.1, '2025-02-01')));

// Any mix of amounts, and tiny ones next to a very large balance.
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let k = 0; k < 300; k++) {
  const scale = [1, 1e-6, 1e9][k % 3];
  const list = [];
  for (let j = 0; j < 2 + Math.floor(rnd() * 30); j++) list.push(rec('buy', Number((scale * (rnd() + 0.001)).toPrecision(6))));
  const all = C.exactQtyValue(C.exactQtyHeldString(list, 'A', 'ETH'), 'ETH');
  assert.equal(refused(list, rec('sell', all)), null, 'full balance ' + all);
  assert.ok(refused(list, rec('sell', Number(all) * (1 + 1e-9))), 'more than ' + all);
}
console.log('held-rounding: OK');
