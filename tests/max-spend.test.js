#!/usr/bin/env node
'use strict';
// Max (js/data/max-spend.js): the most a record can spend. It must always pass
// the save guards, and anything more must not, on any ledger: later records,
// edits, swaps, transfers from several accounts, funds held for others and
// money lent out. All figures are invented. Loads the app in a stubbed vm.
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
const rec = (type, accountId, symbol, qty, date, more) => Object.assign({ id: 'r' + (++n), type, symbol, qty, accountId, date }, more);
const accounts = [
  { id: 'A', name: 'Main', ticker: 'BTC', kind: 'crypto' }, { id: 'B', name: 'Second', ticker: 'BTC', kind: 'crypto' },
  { id: 'E', name: 'Ether', ticker: 'ETH', kind: 'crypto' }, { id: 'F', name: 'Ether 2', ticker: 'ETH', kind: 'crypto' },
  { id: 'S', name: 'Shares', ticker: 'VOO', kind: 'stock' }, { id: 'T', name: 'Shares 2', ticker: 'VOO', kind: 'stock' },
  { id: 'C', name: 'Bank', ticker: 'EUR', kind: 'cash' }, { id: 'D', name: 'Bank 2', ticker: 'EUR', kind: 'cash' }
];
const most = (trades, accountId, date, more, accs) => C.maxSpend({ accounts: accs || accounts, trades }, Object.assign({ accountId, date }, more));
const text = (...a) => C.maxSpendText(most(...a));

// --- Every kind of account, to the last digit ---------------------------------
assert.equal(text([rec('buy', 'S', 'VOO', 1.23456789, '2025-01-01'), rec('sell', 'S', 'VOO', 0.2, '2025-01-02')], 'S', '2025-01-03'), '1.03456789');
assert.equal(text([rec('income', 'C', 'EUR', 1000.1, '2025-01-01'), rec('expense', 'C', 'EUR', 0.2, '2025-01-02')], 'C', '2025-01-03'), '999.9');
assert.equal(text([rec('buy', 'E', 'ETH', '1.000000000000000001', '2025-01-01')], 'E', '2025-01-03'), '1.000000000000000001');
assert.equal(text([], 'E', '2025-01-03'), '');
assert.equal(most([], 'gone', '2025-01-03'), null);
// On-chain BTC spends whole satoshis even if the ledger holds a millisat rest.
assert.equal(text([rec('buy', 'A', 'BTC', '0.12345678901', '2025-01-01')], 'A', '2025-01-03'), '0.12345678');

// --- Backdated: later records keep their funds --------------------------------
const led = [rec('buy', 'A', 'BTC', 1, '2025-01-01'), rec('sell', 'A', 'BTC', 0.6, '2025-03-01', { id: 'late' }), rec('buy', 'A', 'BTC', 5, '2025-04-01')];
assert.equal(text(led, 'A', '2024-12-31'), '');
assert.equal(text(led, 'A', '2025-01-01'), '0.4', 'only what March leaves');
assert.equal(text(led, 'A', '2025-03-01'), '0.4', 'a new record runs last on its date');
assert.equal(text(led, 'A', '2025-04-01'), '5.4');
let r = most(led, 'A', '2025-02-01');
assert.deepEqual([r.held, r.later, r.lent, r.max].map(v => C.exactToStringTrim(v, r.dec)), ['1', '0.6', '0', '0.4']);
// Editing: the record's own spend is not counted against it.
assert.equal(text(led, 'A', '2025-03-01', { slotId: 'late' }), '1');
assert.equal(text(led, 'A', '2025-05-01', { slotId: 'late' }), '6');
// A record edited in place keeps its slot: an income booked after it that
// day is not there yet.
const day = [rec('buy', 'A', 'BTC', 1, '2025-01-01'), rec('sell', 'A', 'BTC', 0.1, '2025-01-02', { id: 'x' }), rec('income', 'A', 'BTC', 2, '2025-01-02')];
assert.equal(text(day, 'A', '2025-01-02', { slotId: 'x' }), '1');
assert.equal(text(day, 'A', '2025-01-02'), '2.9');
// A later transfer needs its whole amount up front, even what comes back.
const back = [rec('buy', 'A', 'BTC', 1, '2025-01-01'), rec('transfer', 'A', 'BTC', 0.9, '2025-02-01', { networkFee: 0.1, outputs: [{ toAccountId: 'B', qty: 0.2 }], selfQty: 0.6 })];
assert.equal(text(back, 'A', '2025-01-15'), '0.1');
assert.equal(text(back, 'A', '2025-02-02'), '0.7');

// --- Held for others: two separate pools --------------------------------------
const cust = [rec('buy', 'A', 'BTC', 1, '2025-01-01'), rec('custody-in', 'A', 'BTC', 0.5, '2025-01-02')];
assert.equal(text(cust, 'A', '2025-01-03'), '1', 'never someone else\'s funds');
assert.equal(text(cust, 'A', '2025-01-03', { custody: true }), '0.5');
assert.equal(text(cust.concat([rec('custody-out', 'A', 'BTC', 0.2, '2025-02-01', { networkFee: 0.01 })]), 'A', '2025-01-03', { custody: true }), '0.3');
assert.equal(text(cust.concat([rec('custody-out', 'A', 'BTC', 0.2, '2025-02-01', { networkFee: 0.01 })]), 'A', '2025-01-03'), '0.99', 'the later handover\'s fee stays funded');

// --- Lent out: in the records, not in the wallet ------------------------------
const lend = (id, principal, day, total) => ({ id, name: id, assetKind: 'cash', assetTicker: 'EUR', createdAt: day + 'T09:00:00.000Z', lent: true,
  pledge: [{ accountId: 'C', quantity: principal }],
  balanceSnapshots: [{ id: id + '1', amount: (total || principal) - principal, total: total || principal, pledged: principal, reportedAt: new Date(day + 'T12:00:00').toISOString(), enteredAt: day + 'T12:00:00.000Z' }] });
const bank = accounts.map(a => a.id === 'C' ? Object.assign({}, a, { stakeRewards: [lend('L', 300, '2025-02-10', 320)] }) : a);
const cash = [rec('income', 'C', 'EUR', 1000, '2025-01-01')];
assert.equal(text(cash, 'C', '2025-03-01', {}, bank), '700', 'interest is not lent money');
assert.equal(text(cash, 'C', '2025-01-05', {}, bank), '700', 'spending earlier must leave the money that was lent later');
assert.equal(text(cash, 'C', '2025-03-01', { exceptLendingId: 'L' }, bank), '1000');
assert.equal(text(cash.concat([rec('income', 'C', 'EUR', 5000, '2025-03-01')]), 'C', '2025-01-05', {}, bank), '700', 'later income did not fund the loan');
r = most(cash.concat([rec('expense', 'C', 'EUR', 100, '2025-04-01')]), 'C', '2025-03-01', {}, bank);
assert.deepEqual([r.held, r.later, r.lent, r.max].map(v => Number(C.exactToStringTrim(v, r.dec))), [1000, 100, 300, 600]);

// --- Any ledger: Max saves, more than Max does not ----------------------------
let seed = 11;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pick = l => l[Math.floor(rnd() * l.length)];
const q = max => Number((max * (rnd() * 0.98 + 0.01)).toFixed(6)) || 0.000001;
const dayOf = () => '2025-0' + (1 + Math.floor(rnd() * 6)) + '-1' + Math.floor(rnd() * 4);
let checked = 0, limited = 0, empty = 0;
for (let k = 0; k < 160; k++) {
  const [a, b, sym] = pick([['A', 'B', 'BTC'], ['E', 'F', 'ETH'], ['S', 'T', 'VOO'], ['C', 'D', 'EUR']]);
  const list = [];
  for (let i = 0; i < 24; i++) {
    const id = pick([a, b]), other = id === a ? b : a, date = dayOf(), v = q(3), kind = rnd();
    let t;
    if (kind < 0.4) t = rec(pick(['buy', 'income']), id, sym, v, date);
    else if (kind < 0.6) t = rec(pick(['sell', 'expense']), id, sym, v, date);
    else if (kind < 0.7) t = rec('custody-in', id, sym, v, date);
    else if (kind < 0.78) t = rec('custody-out', id, sym, v, date, { networkFee: 0.001 });
    else if (kind < 0.92) t = rec('transfer', id, sym, v + 0.003, date, { networkFee: 0.001, outputs: [{ toAccountId: other, qty: v }], selfQty: 0.002 });
    else t = rec('transfer', id, sym, C.exactQtyValue((v + 1).toFixed(6), sym), date, { networkFee: 0.002, sources: [{ accountId: id, qty: v, fee: 0 }, { accountId: other, qty: 1, fee: 0.002 }], outputs: [{ label: 'x', qty: Number((v + 0.998).toFixed(6)) }] });
    if (!C.heldTimelineConflict(list, t, null)) list.push(t);
  }
  const st = { accounts, trades: list };
  for (let j = 0; j < 8; j++) {
    const custody = rnd() < 0.2;
    const edited = rnd() < 0.4 ? pick(list) : null;
    const id = pick([a, b]), date = dayOf();
    // Moving an inflow away can leave other records short whatever is spent.
    const draft = amount => rec(custody ? 'custody-out' : pick(['sell', 'expense']), id, sym, amount, date);
    if (edited && C.heldTimelineConflict(list, draft(0), edited.id)) continue;
    const res = C.maxSpend(st, { accountId: id, date, custody, slotId: edited && edited.id });
    const max = C.maxSpendText(res);
    const editId = edited ? edited.id : null;
    const where = JSON.stringify([sym, id, date, custody, editId, max]);
    if (max) assert.equal(C.heldTimelineConflict(list, draft(C.exactQtyValue(max, sym)), editId), null, 'Max is accepted ' + where);
    else empty++;
    assert.ok(C.heldTimelineConflict(list, draft(Number(max || 0) + 0.00001), editId), 'more than Max is refused ' + where);
    checked++;
    if (max && res.later > 0n) limited++;
  }
}
assert.ok(checked > 900 && limited > 100 && empty > 50, [checked, limited, empty].join('/'));
console.log('max-spend: OK (' + checked + ' random cases, ' + limited + ' limited by later records, ' + empty + ' with nothing to spend)');
