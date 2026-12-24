#!/usr/bin/env node
'use strict';
// Moving selected records to another account of the same asset
// (js/data/record-move.js): the selection is judged as one change, and a move that
// would leave any record of either account unfunded, break a ledger chart,
// split a Lightning event or drop a record is refused as a whole. All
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

const fx = { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false };
const rec = (id, type, accountId, symbol, qty, date, more) => Object.assign({
  id, type, symbol, qty, total: 10, currency: 'EUR', date, fee: 0, feeCurrency: 'EUR', note: '', fxLock: fx, accountId, createdAt: '2025-01-01T00:00:00Z'
}, more);
const acc = (id, ticker, kind, more) => Object.assign({ id, name: 'Acc ' + id, ticker, kind, createdAt: '2025-01-01T00:00:00Z' }, more);
const accounts = [
  acc('A', 'XMR', 'crypto'), acc('B', 'XMR', 'crypto'), acc('Z', 'XMR', 'crypto'), acc('S', 'XMR', 'stock'), acc('E', 'ETH', 'crypto'),
  acc('C1', 'EUR', 'cash'), acc('C2', 'EUR', 'cash')
];
const state = (trades, accs) => ({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo' },
  accounts: JSON.parse(JSON.stringify(accs || accounts)), trades: JSON.parse(JSON.stringify(trades)), priceOverrides: {}
});
// Runs a move; a refusal must leave the state exactly as it was, and an
// accepted one must survive the load-time validator in full.
function move(st, ids, from, to) {
  const before = JSON.stringify(st);
  const plan = C.planRecordMove(st, ids, from, to);
  assert.equal(JSON.stringify(st), before, 'planning never touches the state');
  if (plan.error) return { error: plan.error };
  C.applyRecordMove(st, plan, to);
  const known = st.accounts.map(a => a.id);
  assert.ok(st.trades.every(t => C.isValidImportTrade(t, known, st.accounts)), 'every record survives a reload');
  return { byId: Object.fromEntries(st.trades.map(t => [t.id, t])), plan };
}
const held = (st, id, sym) => Number(C.exactQtyHeldString(st.trades, id, sym || 'XMR') || 0);

// --- Targets: same ticker and same kind only --------------------------------
assert.deepEqual(Array.from(C.recordMoveTargets(state([]), 'A'), a => a.id), ['B', 'Z']);
assert.deepEqual(Array.from(C.recordMoveTargets(state([]), 'E')), []);
const base = [
  rec('b1', 'buy', 'A', 'XMR', 5, '2025-01-01'),
  rec('s1', 'sell', 'A', 'XMR', 3, '2025-01-05'),
  rec('b2', 'buy', 'A', 'XMR', 1, '2025-01-06')
];
assert.match(move(state(base), ['b1'], 'A', 'E').error, /same asset/);
assert.match(move(state(base), ['b1'], 'A', 'S').error, /same asset/);
assert.match(move(state(base), ['b1'], 'A', 'A').error, /same asset/);
assert.match(move(state(base), ['gone'], 'A', 'B').error, /no longer in this account/);

// --- Balances: judged together, in both accounts -----------------------------
let r = move(state(base), ['b1'], 'A', 'B');
assert.match(r.error, /^Cannot move: the Sell on .* in Acc A needs 3\S* XMR, but only 0\S* would be available/, 'what stays behind must stay funded');
r = move(state(base), ['s1'], 'A', 'B');
assert.match(r.error, /^Cannot move: the Sell on .* in Acc B needs 3\S* XMR, but only 0/, 'what arrives must be funded');
let st = state(base);
r = move(st, ['b1', 's1'], 'A', 'B');
assert.ok(!r.error, 'a buy and the sell it funds move together: ' + r.error);
assert.deepEqual(st.trades.map(t => t.id + ':' + t.accountId), ['b1:B', 's1:B', 'b2:A'], 'only the account changes, slots stay');
assert.deepEqual(Object.assign({}, r.byId.s1, { accountId: 'A' }), base[1], 'nothing else on the record changes');
assert.equal(held(st, 'A'), 1);
assert.equal(held(st, 'B'), 2);
// A sale moved in must not starve a later record of the new account.
r = move(state(base.concat([rec('t1', 'buy', 'B', 'XMR', 3, '2025-01-02'), rec('t2', 'sell', 'B', 'XMR', 3, '2025-02-01')])), ['s1'], 'A', 'B');
assert.match(r.error, /Sell on .* in Acc B needs 3\S* XMR, but only 0/);
// Books already short before the move do not block an unrelated one.
r = move(state(base.concat([rec('old', 'sell', 'Z', 'XMR', 9, '2024-01-01')])), ['b2'], 'A', 'B');
assert.ok(!r.error, r.error);

// --- Transfers: either side follows, never onto itself -----------------------
const tx = rec('tx', 'transfer', 'A', 'XMR', 2, '2025-01-04', { total: 0, networkFee: 0.1, outputs: [{ toAccountId: 'Z', qty: 1.9 }] });
st = state(base.concat([tx, rec('zs', 'sell', 'Z', 'XMR', 1, '2025-01-08')]));
r = move(st, ['tx', 'b1', 's1'], 'A', 'B');
assert.ok(!r.error, r.error);
assert.equal(r.byId.tx.accountId, 'B');
assert.equal(held(st, 'Z'), 0.9, 'the other side is untouched');
r = move(state(base.concat([tx])), ['tx'], 'Z', 'B');
assert.equal(r.byId.tx.outputs[0].toAccountId, 'B', 'an incoming transfer moves its recipient');
assert.equal(r.byId.tx.accountId, 'A');
r = move(state(base.concat([tx, rec('zs', 'sell', 'Z', 'XMR', 1, '2025-01-08')])), ['tx'], 'Z', 'B');
assert.match(r.error, /Sell on .* in Acc Z needs 1\S* XMR/, 'taking an arrival away is checked too');
assert.match(move(state(base.concat([tx])), ['tx'], 'A', 'Z').error, /already involves Acc Z/);
const legacy = rec('lg', 'transfer', 'A', 'XMR', 1, '2025-01-04', { total: 0, networkFee: 0, toAccountId: 'Z' });
assert.equal(move(state(base.concat([legacy])), ['lg'], 'Z', 'B').byId.lg.toAccountId, 'B', 'legacy single destination');
const multi = rec('ms', 'transfer', 'A', 'XMR', 2, '2025-01-07', {
  total: 0, networkFee: 0.2, sources: [{ accountId: 'A', qty: 1, fee: 0.1 }, { accountId: 'Z', qty: 1, fee: 0.1 }], outputs: [{ label: 'Shop', qty: 1.8 }]
});
const multiBase = base.concat([multi, rec('zb', 'buy', 'Z', 'XMR', 1, '2025-01-01'), rec('bb', 'buy', 'B', 'XMR', 1, '2025-01-01')]);
r = move(state(multiBase), ['ms'], 'Z', 'B');
assert.deepEqual(Array.from(r.byId.ms.sources, s => s.accountId), ['A', 'B'], 'a second source moves on its own');
assert.equal(r.byId.ms.accountId, 'A');
r = move(state(multiBase), ['ms'], 'A', 'B');
assert.deepEqual([r.byId.ms.accountId, r.byId.ms.sources[0].accountId], ['B', 'B'], 'the first source stays the record\'s anchor');
assert.match(move(state(multiBase), ['ms'], 'A', 'Z').error, /already involves/);

// --- Swaps: the leg in this account moves, the pair stays linked --------------
const swap = [rec('sw1', 'sell', 'A', 'XMR', 1, '2025-01-03', { swapId: 'sw' }), rec('sw2', 'buy', 'E', 'ETH', 1, '2025-01-03', { swapId: 'sw' })];
st = state(base.concat(swap, [rec('bb', 'buy', 'B', 'XMR', 1, '2025-01-01')]));
r = move(st, ['sw1'], 'A', 'B');
const pair = C.swapPairForTrade(st, r.byId.sw2);
assert.deepEqual([pair.sell.accountId, pair.buy.accountId], ['B', 'E']);

// --- Cash: same balance rule, ledgers join the new chart ---------------------
const cash = (id, type, a, qty, date, more) => rec(id, type, a, 'EUR', qty, date, Object.assign({ total: qty }, more));
const cashAccs = accounts.map(a => a.id === 'C2' ? Object.assign({}, a, { ledgers: { 4000: 'Rent', 5000: 'Parent', 5100: 'Child' } }) : a);
const cashBase = [
  cash('i1', 'income', 'C1', 100, '2025-01-01', { ledger: '1000', ledgerLabel: 'Salary' }),
  cash('e1', 'expense', 'C1', 40, '2025-01-02', { ledger: '4000', ledgerLabel: 'Housing' }),
  cash('e2', 'expense', 'C1', 10, '2025-01-03', { ledger: '5000', ledgerLabel: 'Food' })
];
assert.match(move(state(cashBase, cashAccs), ['e1'], 'C1', 'C2').error, /Expense on .* in Acc C2 needs 40/, 'cash never goes negative either');
st = state(cashBase, cashAccs);
r = move(st, ['i1', 'e1'], 'C1', 'C2');
assert.match(r.error, /Expense on .* in Acc C1 needs 10/);
st = state(cashBase.slice(0, 2), cashAccs);
r = move(st, ['i1', 'e1'], 'C1', 'C2');
assert.equal(r.byId.e1.ledgerLabel, 'Rent', 'the new account\'s name for a code wins');
assert.deepEqual(Array.from(r.plan.renamed), ['4000']);
assert.deepEqual([C.ledgerChartFor(st, 'C2')['4000'], C.ledgerChartFor(st, 'C2')['1000']], ['Rent', 'Salary'], 'its chart keeps its names and learns new codes');
assert.match(move(state(cashBase, cashAccs), ['i1', 'e1', 'e2'], 'C1', 'C2').error, /^In Acc C2, "5000" is an overview ledger/);
// Inside a group the chart is shared: nothing to check or rename.
const grouped = cashAccs.map(a => a.id === 'C1' ? Object.assign({}, a, { groupId: 'C2' }) : a);
r = move(state(cashBase, grouped), ['i1', 'e1', 'e2'], 'C1', 'C2');
assert.equal(r.byId.e1.ledgerLabel, 'Housing', 'no change inside a group: ' + r.error);

// --- Money lent out keeps its funds behind it --------------------------------
const t0 = '2025-01-02T00:00:00.000Z';
const lender = accounts.map(a => a.id === 'C1' ? Object.assign({}, a, { stakeRewards: [{
  id: 'loan', name: 'Loan', assetKind: 'cash', assetTicker: 'EUR', createdAt: t0, lent: true, pledge: [{ accountId: 'C1', quantity: 60 }],
  balanceSnapshots: [{ id: 'sn', amount: 0, total: 60, pledged: 60, reportedAt: t0, enteredAt: t0 }]
}] }) : a);
const lentBase = [cash('i1', 'income', 'C1', 60, '2025-01-01'), cash('i2', 'income', 'C1', 20, '2025-01-01')];
assert.equal(C.isValidStakeRewards(lender.find(a => a.id === 'C1'), lender), true);
assert.match(move(state(lentBase, lender), ['i1'], 'C1', 'C2').error, /Acc C1 has 60(\.00)? EUR lent out/);
assert.ok(!move(state(lentBase, lender), ['i2'], 'C1', 'C2').error, 'what is not lent moves');

// --- Lightning ---------------------------------------------------------------
const lnAccs = [acc('N', 'BTC', 'crypto'), acc('N2', 'BTC', 'crypto'), acc('W', 'BTC', 'crypto', { lightning: { parentId: 'N', custodial: true, channels: [] } }), acc('W2', 'BTC', 'crypto', { lightning: { parentId: 'N', custodial: true, channels: [] } })];
const lnBase = [
  rec('n1', 'buy', 'N', 'BTC', 0.01, '2025-01-01'),
  rec('w1', 'income', 'W', 'BTC', '0.00001000001', '2025-01-02'),
  rec('w2', 'expense', 'W', 'BTC', 0.00000500, '2025-01-03'),
  rec('ch', 'expense', 'W', 'BTC', 0.000001, '2025-01-04', { channel: { walletId: 'W', channelId: 'c1', action: 'fee' } })
];
assert.match(move(state(lnBase, lnAccs), ['w1', 'ch'], 'W', 'W2').error, /belongs to a Lightning channel or node entry/);
assert.match(move(state(lnBase.slice(0, 3), lnAccs), ['w1', 'w2'], 'W', 'N2').error, /whole sats/, 'on-chain accounts take no millisats');
assert.match(move(state(lnBase.slice(0, 3), lnAccs), ['w1'], 'W', 'W2').error, /Expense on .* in Acc W needs/);
assert.ok(!move(state(lnBase.slice(0, 3), lnAccs), ['w1', 'w2'], 'W', 'W2').error);

console.log('record move checks passed');
