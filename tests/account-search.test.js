#!/usr/bin/env node
'use strict';
// Account search (home Accounts header): accounts match by name, ticker or
// the transaction IDs of their records; transfers match on both sides;
// accounts folded into a card (group members, Lightning wallets) surface that
// card; other record fields never match, and short pieces of a transaction ID
// never do (a ticker such as ADA is valid hex).
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('./app-source').appSource();
const noop = () => {};
const store = new Map();
const C = {
  console, setTimeout: noop, clearTimeout: noop, setInterval: noop, Promise, Map, Set, WeakMap, BigInt, JSON, Math, Date,
  localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
  document: { getElementById: () => null, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({}), body: {}, documentElement: {}, readyState: 'loading' },
  navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' }, addEventListener: noop,
  fetch: () => Promise.reject(new Error('no net')), matchMedia: () => ({ matches: false, addEventListener: noop }),
  requestAnimationFrame: noop, Event: function () {}, crypto: { getRandomValues: a => a, subtle: {} },
  history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
};
C.window = C; C.self = C; C.globalThis = C;
vm.createContext(C);
vm.runInContext(src, C, { filename: 'app-scripts.js' });

const hex = c => c.repeat(64);
const st = {
  settings: { mainCurrency: 'EUR', costMethod: 'average' },
  accounts: [
    { id: 'btc', name: 'Main stack', ticker: 'BTC', kind: 'crypto' },
    { id: 'cold', name: 'Cold wallet', ticker: 'BTC', kind: 'crypto' },
    { id: 'ada', name: 'Cardano stake', ticker: 'ADA', kind: 'crypto' },
    { id: 'eur', name: 'Bank', ticker: 'EUR', kind: 'cash' },
    { id: 'ln', name: 'Phone LN', ticker: 'BTC', kind: 'crypto', lightning: { parentId: 'cold', channels: [{ id: 'c1', funder: 'peer', openedAt: '2025-01-01', fundingTxid: hex('1'), splices: [{ id: 's1', at: '2025-02-01', direction: 'in', fundingTxid: hex('2') }], close: { at: '2025-03-01', kind: 'coop', by: 'self', txid: hex('3') } }] } },
    { id: 'constructor', name: 'Odd id', ticker: 'ETH', kind: 'crypto' }
  ],
  trades: [
    { id: 't1', type: 'buy', accountId: 'btc', symbol: 'BTC', qty: 1, total: 1200.5, currency: 'EUR', date: '2025-01-02', txid: 'F00DCAFE' + 'ada'.repeat(10), note: 'birthday gift' },
    { id: 't2', type: 'transfer', accountId: 'btc', symbol: 'BTC', qty: 0.3, date: '2025-01-03', outputs: [{ toAccountId: 'cold', qty: 0.3 }], txid: 'beefbeef01' },
    { id: 't3', type: 'income', accountId: 'eur', symbol: 'EUR', qty: 10, date: '2025-01-04', txid: 'REF 12 A' },
    { id: 't4', type: 'buy', accountId: 'ada', symbol: 'ADA', qty: 5, total: 5, currency: 'EUR', date: '2025-01-05', txid: 4711 },
    { id: 't5', type: 'buy', accountId: 'constructor', symbol: 'ETH', qty: 5, total: 5, currency: 'EUR', date: '2025-01-05' }
  ]
};
assert.equal(C.isLightningAccount(st.accounts[4]), true, 'fixture: the Lightning wallet is one');
const ids = (q, s) => Array.from(C.filterAccountsBySearch(s || st, C.homeAccounts(s || st), q)).map(a => a.id).join(',');
const all = 'btc,cold,ada,eur,constructor';

assert.equal(ids(''), all, 'an empty query keeps every card; folded wallets have none');
assert.equal(ids('   '), all);
assert.equal(ids('COLD'), 'cold', 'name, any case');
assert.equal(ids('btc'), 'btc,cold', 'ticker');
assert.equal(ids('btc cold'), 'cold', 'every word must match');
assert.equal(ids('ada'), 'ada', 'a ticker that is also a piece of a transaction ID finds only the ticker');
assert.equal(ids('f00dcafe'), 'btc', 'part of a transaction ID, any case');
assert.equal(ids('f00d'), '', 'too short a part of a transaction ID');
assert.equal(ids(' beefbeef01 '), 'btc,cold', 'a transfer finds both of its accounts');
assert.equal(ids('cold beefbeef01'), 'cold', 'transaction ID and name combine');
assert.equal(ids('4711'), 'ada', 'a complete ID matches at any length, numbers too');
assert.equal(ids('471'), '');
assert.equal(ids('ref 12 a'), 'eur', 'an ID with spaces');
assert.equal(ids(C.tradeDisplayId(st.trades[3])), 'ada', 'the #code of a record card');
assert.equal(ids('phone'), 'cold', 'a folded Lightning wallet surfaces its parent card');
for (const c of ['1', '2', '3']) assert.equal(ids(hex(c)), 'cold', 'funding, splice and closing transactions of a channel');
assert.equal(ids('birthday'), '', 'notes are not searched');
assert.equal(ids('1200.5'), '', 'amounts are not searched');
assert.equal(ids('zzzzzz'), '', 'no match (an account id named like a built-in included)');

// The asset filter still applies, and dragging pages over the same cards.
const filtered = Object.assign({}, st, { settings: Object.assign({}, st.settings, { accountFilter: ['ADA'] }) });
assert.equal(ids('beefbeef01', filtered), '', 'the search stays within the asset filter');
C.accountSearchQuery = 'btc';
assert.equal(Array.from(C.visibleAccountIds(st)).join(','), 'btc,cold');
C.clearAccountSearch();
assert.equal(Array.from(C.visibleAccountIds(st)).join(','), all);

console.log('account-search: ok');
