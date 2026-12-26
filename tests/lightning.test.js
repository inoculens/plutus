#!/usr/bin/env node
'use strict';
// Lightning: msat precision (BTC's exact grid is 11 decimals; on-chain entry
// stays at satoshis), sats units for Lightning wallets.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('./app-source').appSource();
const noop = () => {};
function createApp() {
  const store = new Map();
  const C = {
    console, setTimeout: noop, clearTimeout: noop, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date, Intl,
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
  return C;
}
const C = createApp();
const acc = (id, ticker, extra) => Object.assign({ id, name: id, ticker, kind: 'crypto', createdAt: '2026-01-01T00:00:00.000Z' }, extra || {});
const J = x => JSON.parse(JSON.stringify(x));
const onchain = acc('btc', 'BTC');
const ln = acc('ln', 'BTC', { lightning: { parentId: 'btc' } });

// --- Precision: grid vs entry ---
assert.equal(C.qtyDecimals('BTC'), 11, 'BTC balances run on a msat grid');
assert.equal(C.qtyEntryDecimals('BTC'), 8, 'on-chain BTC entry stays at satoshis');
assert.equal(C.qtyEntryDecimals('BTC', onchain), 8);
assert.equal(C.qtyEntryDecimals('BTC', ln), 11, 'Lightning wallets accept msat');
assert.equal(C.qtyEntryDecimals('ETH', ln), 18, 'the Lightning widening is BTC-only');
assert.equal(C.isLightningAccount(ln), true);
assert.equal(C.isLightningAccount(onchain), false);
assert.equal(C.isLightningAccount(acc('x', 'ETH', { lightning: { parentId: 'btc' } })), false, 'only BTC accounts are Lightning wallets');
assert.equal(C.qtyOverPrecise('0.123456789', 'BTC'), true, 'on-chain BTC still rejects sub-satoshi');
assert.equal(C.qtyOverPrecise('0.123456789', 'BTC', onchain), true);
assert.equal(C.qtyOverPrecise('0.12345678901', 'BTC', ln), false, 'msat fits a Lightning wallet');
assert.equal(C.qtyOverPrecise('0.123456789012', 'BTC', ln), true, 'below a msat is still too precise');
assert.match(C.qtyPrecisionError('BTC'), /BTC allows at most 8 decimals/);
assert.match(C.qtyPrecisionError('BTC', ln), /millisats/);
assert.equal(C.qtyOffGrid('0.12345678901', 'BTC'), false, 'stored msat amounts are on the grid');
assert.equal(C.qtyOffGrid('0.123456789012', 'BTC'), true);

// Every 8-decimal amount sits on the 11-decimal grid exactly.
assert.equal(C.exactScaledOf('0.00001726', 11), 1726000n);
assert.equal(C.exactQtyValue('0.1', 'BTC'), 0.1, 'stored shapes stay numbers when they round-trip');
assert.equal(C.exactQtyValue('0.00012345678', 'BTC'), 0.00012345678);

// --- Display: satoshis, msat only when present ---
assert.equal(C.qtyDisplayTrim('0.10000000000', 'BTC'), '0.10000000');
assert.equal(C.qtyDisplayTrim('0.10000000', 'BTC'), '0.10000000');
assert.equal(C.qtyDisplayTrim('0.00012345678', 'BTC'), '0.00012345678');
assert.equal(C.btcFixedText(1), '1.00000000');
assert.equal(C.btcFixedText('-0.00000000001'), '-0.00000000001');
assert.equal(C.fmtQty(0.1, 'BTC').replace(/[^0-9.]/g, ''), '0.10000000');
assert.equal(C.fmtQty(0.00012345678, 'BTC').replace(/[^0-9.]/g, ''), '0.00012345678');
assert.equal(C.fmtQty('0.00012345678', 'BTC').replace(/[^0-9.]/g, ''), '0.00012345678');

// --- Sats units ---
assert.equal(C.satsToBtc('1234.567'), 0.00001234567);
assert.equal(C.satsToBtc('100000000'), 1);
assert.equal(C.satsToBtc('1'), 1e-8);
assert.equal(C.satsToBtc('abc'), null);
assert.equal(C.satsOverPrecise('1.234'), false);
assert.equal(C.satsOverPrecise('1.2345'), true);
assert.equal(C.satsOverPrecise('1.2340'), false, 'trailing zeros are not precision');
assert.equal(C.btcToSatsText(0.00001234567), '1234.567');
assert.equal(C.btcToSatsText('0.00001'), '1000');
assert.equal(C.btcToMsat(0.00001234567), 1234567n);
const plain = s => s.replace(/[\s  ,]/g, '');
assert.equal(plain(C.fmtSats(0.00001234567)), '1234.567sats');
assert.equal(plain(C.fmtSats(0.0001)), '10000sats', 'whole sats print without decimals');
assert.equal(plain(C.fmtSats('0.000000015')), '1.5sats', 'msat digits are trimmed');
assert.equal(plain(C.fmtSats(-0.00000001)), '-1sats');
assert.equal(plain(C.fmtSats(0.00001, true)), '1000');
assert.equal(C.fmtSats('x'), '—');
// Round trip: sats text -> BTC -> sats text is exact at every msat.
for (const s of ['0.001', '1', '21.5', '999999.999', '2100000000000000']) {
  assert.equal(C.btcToSatsText(C.satsToBtc(s)), s.replace(/\.?0+$/, m => m.includes('.') ? '' : m));
}

// --- Data model: wallets and channels ---
const TX = 'a'.repeat(64);
const TX2 = 'b'.repeat(64);
const chan = (id, extra) => Object.assign({ id, funder: 'self', openedAt: '2026-03-01', fundingTxid: TX, fundingVout: 0, peer: 'ACINQ' }, extra || {});
const wallet = (id, channels, extra) => acc(id, 'BTC', Object.assign({ lightning: Object.assign({ parentId: 'btc', channels }, extra || {}) }));
const accts = (...ws) => [onchain, acc('eth', 'ETH'), ...ws];
const okWallet = wallet('w1', [chan('c1')]);
assert.equal(C.isValidLightningBlock(okWallet, accts(okWallet)), true);
assert.equal(C.isValidLightningBlock(wallet('w0', []), accts()), true, 'a wallet may have no channel yet');
assert.equal(C.isValidLightningBlock(wallet('w0', [], { custodial: true }), accts()), true);
assert.equal(C.isValidLightningChannel(chan('c', { fundingTxid: undefined, fundingVout: undefined, scid: '834567x1234x1' })), true, 'a short channel id alone identifies a channel');
assert.equal(C.isValidLightningChannel(chan('c', { scid: '834567x1234x1' })), true);
assert.equal(C.isValidLightningChannel(chan('c', { fundingVout: undefined })), true, 'the output index is optional');
assert.equal(C.isValidLightningChannel(chan('c', { funder: 'peer', peerAmount: 0.01 })), true);
assert.equal(C.isValidLightningChannel(chan('c', {
  splices: [{ id: 's1', at: '2026-04-01', direction: 'in', fundingTxid: TX2, fundingVout: 1 }],
  close: { at: '2026-05-01', kind: 'force', by: 'peer', availableAt: '2026-05-08', txid: 'c'.repeat(64) }
})), true);
for (const [bad, why] of [
  [wallet('w', [], { parentId: 'eth' }), 'the parent is a BTC account'],
  [wallet('w', [], { parentId: 'nope' }), 'the parent exists'],
  [wallet('w', [], { parentId: 'w' }), 'not its own parent'],
  [Object.assign(wallet('w', []), { ticker: 'ETH' }), 'wallets hold BTC'],
  [Object.assign(wallet('w', []), { groupId: 'btc' }), 'wallets never join a group'],
  [wallet('w', [], { custodial: 'yes' }), 'custodial is a strict flag'],
  [wallet('w', [], { archivedAt: 'soon' }), 'archive dates are dates'],
  [wallet('w', [chan('c1'), chan('c1', { fundingVout: 1 })]), 'channel ids are unique'],
  [wallet('w', [chan('c1'), chan('c2')]), 'two channels on one funding outpoint'],
  [wallet('w', [chan('c1', { fundingVout: undefined }), chan('c2', { fundingVout: 3 })]), 'a bare txid clashes with any output of it'],
  [wallet('w', [chan('c1', { scid: '1x2x3' }), chan('c2', { fundingTxid: TX2, scid: '1x2x3' })]), 'short channel ids are unique'],
  [wallet('w', [chan('c1', { funder: 'bank' })]), 'funder is self, peer or dual'],
  [wallet('w', [chan('c1', { fundingTxid: 'xyz' })]), 'funding txids are 64 hex'],
  [wallet('w', [chan('c1', { fundingTxid: undefined, fundingVout: undefined })]), 'a channel needs an id'],
  [wallet('w', [chan('c1', { scid: '12-34-5' })]), 'short channel ids are block x tx x output'],
  [wallet('w', [chan('c1', { fundingVout: -1 })]), 'output indexes are non-negative integers'],
  [wallet('w', [chan('c1', { openedAt: '2026-02-30' })]), 'opened on a real date'],
  [wallet('w', [chan('c1', { close: { at: '2026-02-01', kind: 'coop', by: 'self' } })]), 'a close never precedes the open'],
  [wallet('w', [chan('c1', { close: { at: '2026-04-01', kind: 'coop', by: 'self', availableAt: '2026-04-09' } })]), 'only force closes lock funds'],
  [wallet('w', [chan('c1', { close: { at: '2026-04-01', kind: 'force', by: 'self', availableAt: '2026-03-20' } })]), 'funds unlock after the close'],
  [wallet('w', [chan('c1', { close: { at: '2026-04-01', kind: 'rage', by: 'self' } })]), 'close kinds are coop or force'],
  [wallet('w', [chan('c1', { splices: [{ id: 's', at: '2026-04-01', direction: 'in' }], close: { at: '2026-03-15', kind: 'coop', by: 'self' } })]), 'a close never precedes a splice'],
  [wallet('w', [chan('c1', { splices: [{ id: 's', at: '2026-02-01', direction: 'in' }] })]), 'a splice never precedes the open'],
  [wallet('w', [chan('c1', { splices: [{ id: 's', at: '2026-04-01', direction: 'in', fundingTxid: TX, fundingVout: 0 }] })]), 'a splice gets a new outpoint'],
  [wallet('w', [chan('c1', { splices: [{ id: 's', at: '2026-04-01', direction: 'sideways' }] })]), 'splices go in or out'],
  [wallet('w', [chan('c1', { peerAmount: -1 })]), 'peer amounts are non-negative'],
  [wallet('w', [chan('c1', { peer: 'x'.repeat(121) })]), 'peer names are capped']
]) {
  assert.equal(C.isValidLightningBlock(bad, accts(bad)), false, why);
}
const nested = wallet('w2', [], { parentId: 'w1' });
assert.equal(C.isValidLightningBlock(nested, accts(okWallet, nested)), false, 'wallets never nest');

// Normalization: through storage, ids lower-cased, junk dropped, groups refused.
const stored = {
  settings: {}, priceOverrides: {}, trades: [],
  accounts: [onchain, wallet('w1', [chan('c1', { fundingTxid: 'A'.repeat(64), peer: '  Peer  ' })]),
    acc('sub', 'BTC', { groupId: 'w1' }), Object.assign(wallet('bad', [chan('c9', { funder: 'bank' })]), {})]
};
C.localStorage.setItem(C.STORAGE_KEY, JSON.stringify(stored));
const loaded = C.loadState();
const w1 = loaded.accounts.find(a => a.id === 'w1');
assert.equal(w1.lightning.parentId, 'btc');
assert.equal(w1.lightning.channels[0].fundingTxid, 'a'.repeat(64));
assert.equal(w1.lightning.channels[0].peer, 'Peer');
assert.equal(loaded.accounts.find(a => a.id === 'sub').groupId, undefined, 'nothing groups under a wallet');
assert.equal(loaded.accounts.find(a => a.id === 'bad').lightning, undefined, 'an invalid block leaves a plain BTC account');

// Lookups
assert.deepEqual(J(C.lightningWalletsOf(loaded, 'btc').map(a => a.id)), ['w1']);
assert.equal(C.lightningParentOf(loaded, 'w1').id, 'btc');
assert.equal(C.lightningParentOf(loaded, 'btc'), null);
assert.deepEqual(J(C.lightningFoldIds(loaded, onchain)), ['w1']);
assert.deepEqual(J(C.lightningFoldIds(loaded, w1)), []);
assert.equal(C.lightningIdOwner(loaded, ['op:' + 'a'.repeat(64) + ':0']).channel.id, 'c1');
assert.equal(C.lightningIdOwner(loaded, ['tx:' + 'a'.repeat(64)]).channel.id, 'c1', 'a bare txid finds its outpoints');
assert.equal(C.lightningIdOwner(loaded, ['op:' + 'a'.repeat(64) + ':1']), null, 'another output of a batch is free');
assert.equal(C.lightningIdOwner(loaded, ['op:' + 'a'.repeat(64) + ':0'], 'c1'), null, 'the edited channel itself does not count');

// Status
const closing = chan('c', { close: { at: '2026-05-01', kind: 'force', by: 'self', availableAt: '2026-05-08' } });
assert.equal(C.lightningChannelStatus(chan('c'), '2026-06-01'), 'open');
assert.equal(C.lightningChannelStatus(closing, '2026-05-03'), 'closing');
assert.equal(C.lightningChannelStatus(closing, '2026-05-08'), 'closed');
assert.equal(C.lightningWalletStatus(wallet('w', [closing]), '2026-05-03'), 'active');
assert.equal(C.lightningWalletStatus(wallet('w', [closing]), '2026-05-09'), 'closed');
assert.equal(C.lightningWalletStatus(wallet('w', [closing], { custodial: true }), '2026-05-09'), 'active');
assert.equal(C.lightningWalletStatus(wallet('w', [], { archivedAt: '2026-05-09' })), 'archived');
assert.equal(C.lightningWalletEndDate(wallet('w', [closing, chan('d', { fundingVout: 1 })])), null);
assert.equal(C.lightningWalletEndDate(wallet('w', [closing])), '2026-05-01');
assert.equal(C.lightningWalletStartDate(wallet('w', [closing, chan('d', { fundingVout: 1, openedAt: '2026-01-05' })])), '2026-01-05');
const spliced = chan('c', { scid: '1x1x1', splices: [{ id: 's', at: '2026-04-01', direction: 'in', fundingTxid: TX2, fundingVout: 2 }] });
assert.deepEqual(J(C.lightningChannelCurrentIds(spliced)), { fundingTxid: TX2, fundingVout: 2 });

// Record links
assert.equal(C.isValidChannelLink(undefined), true);
assert.equal(C.isValidChannelLink({ walletId: 'w1', channelId: 'c1', action: 'open' }), true);
assert.equal(C.isValidChannelLink({ walletId: 'w1', channelId: 'c1', action: 'splice-in', spliceId: 's' }), true);
assert.equal(C.isValidChannelLink({ walletId: 'w1', channelId: 'c1', action: 'splice-in' }), false, 'splice links name their splice');
assert.equal(C.isValidChannelLink({ walletId: 'w1', channelId: 'c1', action: 'open', spliceId: 's' }), false);
assert.equal(C.isValidChannelLink({ walletId: 'w1', channelId: 'c1', action: 'teleport' }), false);
assert.equal(C.isValidChannelLink('c1'), false);
const tr = { type: 'transfer', symbol: 'BTC', date: '2026-03-01', qty: 0.0101, networkFee: 0.0001, accountId: 'btc', toAccountId: 'w1', txid: TX,
  channel: { walletId: 'w1', channelId: 'c1', action: 'open' } };
assert.equal(C.isValidImportTrade(tr, ['btc', 'w1'], loaded.accounts), true);
assert.equal(C.isValidImportTrade(Object.assign({}, tr, { channel: { walletId: 'w1' } }), ['btc', 'w1'], loaded.accounts), false);
assert.equal(C.isValidImportTrade({ type: 'buy', symbol: 'BTC', date: '2026-03-01', qty: 1, total: 100, currency: 'EUR', accountId: 'btc' }, ['btc']), true, 'plain buys still validate');

// Node labels and node-share tags.
assert.equal(C.isValidLightningChannel(chan('c', { node: 'Home node' })), true);
assert.equal(C.isValidLightningChannel(chan('c', { node: 'x'.repeat(81) })), false, 'node labels are capped');
assert.equal(C.normalizeLightningChannel(chan('c', { node: '  Home  ' })).node, 'Home');
assert.equal(C.normalizeLightningChannel(chan('c', { node: '  ' })).node, undefined, 'a blank node label is dropped');
const grp = { id: 'g1', kind: 'routing', node: 'Home', from: '2026-03-01', to: '2026-03-31' };
assert.equal(C.isValidLnGroup(undefined), true);
assert.equal(C.isValidLnGroup(grp, 'income'), true);
assert.equal(C.isValidLnGroup(grp, 'expense'), false, 'routing shares are income');
assert.equal(C.isValidLnGroup({ id: 'g', kind: 'rebalance', node: '' }, 'expense'), true);
assert.equal(C.isValidLnGroup({ id: 'g', kind: 'tips' }), false);
assert.equal(C.isValidLnGroup({ id: '', kind: 'routing' }), false);
assert.equal(C.isValidLnGroup(Object.assign({}, grp, { from: '2026-04-01' })), false, 'a period runs forward');
const rout = { type: 'income', symbol: 'BTC', date: '2026-03-31', qty: 0.00000905, total: 0, currency: 'EUR', accountId: 'w1', lnGroup: grp };
assert.equal(C.isValidImportTrade(rout, ['btc', 'w1'], loaded.accounts), true);
assert.equal(C.isValidImportTrade(Object.assign({}, rout, { type: 'expense' }), ['btc', 'w1'], loaded.accounts), false);
assert.equal(C.isValidImportTrade(Object.assign({}, rout, { symbol: 'ETH' }), ['btc', 'w1'], loaded.accounts), false, 'node shares are BTC');
assert.equal(C.isValidImportTrade(Object.assign({}, rout, { channel: { walletId: 'w1', channelId: 'c1', action: 'fee' } }), ['btc', 'w1'], loaded.accounts), false);

// Shared channels: the host keeps the entry, members take part through
// the records linked to it.
{
  const host = wallet('wa', [chan('cs', { node: 'Home' }), chan('co', { fundingVout: 5, close: { at: '2026-04-01', kind: 'coop', by: 'self' } })]);
  const member = acc('wb', 'BTC', { lightning: { parentId: 'cold', channels: [] } });
  const sst = {
    accounts: [onchain, acc('cold', 'BTC'), host, member],
    trades: [
      { id: 'o1', type: 'transfer', symbol: 'BTC', date: '2026-03-01', qty: 0.006, accountId: 'btc', toAccountId: 'wa', channel: { walletId: 'wa', channelId: 'cs', action: 'open' } },
      { id: 'o2', type: 'transfer', symbol: 'BTC', date: '2026-03-02', qty: 0.004, accountId: 'cold', toAccountId: 'wb', channel: { walletId: 'wb', channelId: 'cs', action: 'open' } }
    ]
  };
  assert.deepEqual(J(C.lightningChannelWalletIds(sst, 'wa', 'cs')), ['wa', 'wb']);
  assert.deepEqual(J(C.lightningWalletChannels(sst, member).map(e => [e.host.id, e.channel.id, e.since])), [['wa', 'cs', '2026-03-02']]);
  assert.equal(C.lightningWalletChannels(sst, host).length, 2);
  assert.equal(C.lightningWalletStartDate(member, sst), '2026-03-02', 'a member takes part from its first record');
  assert.equal(C.lightningWalletStartDate(member), null, 'without the state only hosted channels count');
  assert.equal(C.lightningWalletStatus(member, '2026-05-01', sst), 'active');
  assert.equal(C.lightningWalletEndDate(member, sst), null);
  host.lightning.channels[0].close = { at: '2026-05-01', kind: 'coop', by: 'peer' };
  assert.equal(C.lightningWalletStatus(member, '2026-05-02', sst), 'closed', 'the shared channel closed');
  assert.equal(C.lightningWalletEndDate(member, sst), '2026-05-01');
  assert.deepEqual(J(C.lightningNodes(sst)).sort(), ['', 'Home']);
}

// Splits: proportional, rounded down to the unit, the rest to the largest.
assert.deepEqual(J(C.lightningSplit(1500000n, [600n, 400n], 1000n).map(String)), ['900000', '600000'], '1500 sats fee, 60/40');
assert.deepEqual(J(C.lightningSplit(1001000n, [1n, 1n], 1000n).map(String)), ['501000', '500000'], 'the odd sat goes to the first of equal shares');
assert.deepEqual(J(C.lightningSplit(1234000n, [1100n, 400n], 1000n).map(String)), ['905000', '329000'], 'routing example: 1,234 sats over 1.1M / 400k');
assert.deepEqual(J(C.lightningSplit(1000n, [1n, 1n, 1n], 1n).map(String)), ['334', '333', '333'], 'msat split');
assert.deepEqual(J(C.lightningSplit(1000n, [0n, 5n], 1000n).map(String)), ['0', '1000']);
assert.deepEqual(J(C.lightningSplit(3000n, [0n, 0n, 0n], 1000n).map(String)), ['1000', '1000', '1000'], 'no weights: even');
assert.deepEqual(J(C.lightningSplit(1500n, [1n, 3n], 1000n).map(String)), ['0', '1500'], 'a sub-unit rest stays with the largest');
assert.deepEqual(J(C.lightningSplit(0n, [1n, 3n], 1000n).map(String)), ['0', '0']);
assert.deepEqual(J(C.lightningSplit(5n, [], 1n)), []);
for (let k = 0; k < 200; k++) {
  const ws = Array.from({ length: 1 + (k % 5) }, (_, i) => BigInt((k * 7919 + i * 104729) % 1000003));
  const tot = BigInt(k * 1000 * 37 + 1000);
  const parts = C.lightningSplit(tot, ws, 1000n);
  assert.equal(parts.reduce((a, b) => a + b, 0n), tot, 'parts always add up');
  assert.ok(parts.every(p => p >= 0n && p % 1000n === 0n), 'whole sats, never negative');
}

// --- Channel bookkeeping ---
function freshState() {
  return {
    settings: { mainCurrency: 'EUR', costMethod: 'fifo' }, priceOverrides: {},
    accounts: [acc('btc', 'BTC'), acc('cold', 'BTC'), acc('eth', 'ETH')],
    trades: [{ id: 'seed', type: 'buy', symbol: 'BTC', qty: 1, total: 50000, currency: 'EUR', date: '2026-01-01', accountId: 'btc', fee: 0, feeCurrency: 'EUR' }]
  };
}
const bal = (st, id, date) => C.lightningBalanceAt(st.trades, id, date || null);
const sats = n => BigInt(Math.round(n * 1000)); // sats -> msat for expectations
let st = freshState();
let r = C.lightningOpenChannel(st, { parentId: 'btc', funder: 'self', date: '2026-02-01', amountSats: '1000000', onchainFeeSats: '1500',
  peer: 'ACINQ', fundingTxid: TX, fundingVout: '1', newWalletName: '' });
assert.equal(r.error, undefined, r.error);
const W = r.walletId, CH = r.channelId;
assert.equal(r.walletCreated, true);
let wa = st.accounts.find(a => a.id === W);
assert.equal(wa.name, 'Lightning');
assert.equal(wa.lightning.parentId, 'btc');
assert.equal(wa.lightning.channels[0].fundingVout, 1);
assert.equal(bal(st, W), sats(1000000), 'the contribution lands in the wallet');
assert.equal(bal(st, 'btc'), sats(100000000 - 1001500), 'contribution + on-chain fee leave on-chain');
const openRec = st.trades.find(t => t.channel && t.channel.action === 'open');
assert.equal(openRec.type, 'transfer');
assert.equal(openRec.txid, TX);
assert.equal(openRec.networkFee, 0.000015);
assert.equal(C.isValidImportTrade(openRec, st.accounts.map(a => a.id), st.accounts), true, 'channel records are ordinary valid records');

// Duplicate open: same outpoint anywhere -> error; same txid other output -> fine (batch).
// (A failed operation leaves its copy half-done: callers never save it.)
const copy = x => JSON.parse(JSON.stringify(x));
let st2 = copy(st);
r = C.lightningOpenChannel(st2, { parentId: 'btc', funder: 'self', date: '2026-02-02', amountSats: '1000', fundingTxid: TX, fundingVout: '1', walletId: W });
assert.match(r.error, /already used/);
r = C.lightningOpenChannel(copy(st), { parentId: 'btc', funder: 'self', date: '2026-02-02', amountSats: '1000', fundingTxid: TX, newWalletName: 'Other' });
assert.match(r.error, /already used|do not fit/, 'a bare txid clashes with a known outpoint of it');
r = C.lightningOpenChannel(st, { parentId: 'btc', funder: 'self', date: '2026-02-02', amountSats: '1000', fundingTxid: TX, fundingVout: '2', walletId: W });
assert.equal(r.error, undefined, 'batch open: another output of the same tx');

// Input errors
for (const [inp, re] of [
  [{ funder: 'self', amountSats: '0' }, /how many sats/],
  [{ funder: 'self', amountSats: '1000.5' }, /whole sats/],
  [{ funder: 'self', amountSats: '1000', onchainFeeSats: 'x' }, /in sats/],
  [{ funder: 'self', amountSats: '1000', fundingTxid: undefined }, /transaction id or the channel id/],
  [{ funder: 'self', amountSats: '1000', fundingTxid: 'zz' }, /64 hexadecimal/],
  [{ funder: 'self', amountSats: '1000', scid: '1-2-3' }, /834567x1234x1/],
  [{ funder: 'peer', amountSats: '1000', peerAmountSats: '5000' }, /moves nothing/],
  [{ funder: 'peer', peerAmountSats: '' }, /peer funded/],
  [{ funder: 'self', amountSats: '200000000' }, /Not enough in btc/],
  [{ funder: 'self', amountSats: '1000', date: '2999-01-01' }, /valid date/],
  [{ funder: 'bank', amountSats: '1000' }, /who funded/],
  [{ funder: 'self', amountSats: '1000', sourceId: 'eth' }, /on-chain BTC account/],
  [{ funder: 'self', amountSats: '1000', walletId: 'btc' }, /Lightning wallets/]
]) {
  const s3 = freshState();
  const res = C.lightningOpenChannel(s3, Object.assign({ parentId: 'btc', date: '2026-02-01', fundingTxid: TX2 }, inp));
  assert.match(String(res.error), re, JSON.stringify(inp));
}

// Payments inside the wallet carry msat.
st.trades.push({ id: 'pay1', type: 'expense', symbol: 'BTC', qty: C.satsToBtc('1234.567'), total: 0, currency: 'EUR', date: '2026-02-10', accountId: W });
assert.equal(bal(st, W), sats(1001000) - 1234567n, 'the batch channel added 1000 sats');

// Splice in from cold storage, splice out paid to someone.
st.trades.push({ id: 'coldbuy', type: 'buy', symbol: 'BTC', qty: 0.5, total: 20000, currency: 'EUR', date: '2026-01-02', accountId: 'cold', fee: 0, feeCurrency: 'EUR' });
r = C.lightningSpliceChannel(st, { channelId: CH, date: '2026-03-01', direction: 'in', amountSats: '500000', onchainFeeSats: '700', accountId: 'btc', fundingTxid: TX2, fundingVout: '0' });
assert.equal(r.error, undefined, r.error);
const SP1 = r.spliceId;
assert.equal(bal(st, W), sats(1501000) - 1234567n, 'the host account splices into its own wallet');
assert.equal(bal(st, 'btc'), sats(100000000 - 1001500 - 1000 - 500700));
r = C.lightningSpliceChannel(st, { channelId: CH, date: '2026-03-05', direction: 'out', amountSats: '100000', onchainFeeSats: '300', accountId: '', payee: 'Bob' });
assert.equal(r.error, undefined, r.error);
const SP2 = r.spliceId;
assert.equal(bal(st, W), sats(1501000 - 100300) - 1234567n);
r = C.lightningSpliceChannel(copy(st), { channelId: CH, date: '2026-01-15', direction: 'in', amountSats: '1', accountId: 'cold' });
assert.match(r.error, /do not fit/, 'a splice never lands before the open');
r = C.lightningSpliceChannel(copy(st), { channelId: CH, date: '2026-02-15', direction: 'in', amountSats: '1', accountId: 'cold' });
assert.equal(r.error, undefined, 'a backdated splice slots in by date');
r = C.lightningSpliceChannel(copy(st), { channelId: CH, date: '2026-03-06', direction: 'in', amountSats: '1', accountId: 'cold', fundingTxid: TX, fundingVout: '1' });
assert.match(r.error, /already used|do not fit/, 'a splice never reuses an id');
wa = st.accounts.find(a => a.id === W);
const chNow = wa.lightning.channels.find(c => c.id === CH);
assert.equal(C.lightningChannelCapacity(st, wa, chNow), sats(1500000 - 100300));

// Close: whole wallet balance leaves, whole sats arrive, the rest is close cost.
const leaves = C.btcToSatsText(C.exactToStringTrim(bal(st, W), 11)); // all of it (the batch channel holds 1000 sats too)
r = C.lightningCloseChannel(st, { channelId: CH, date: '2026-04-01', kind: 'coop', by: 'self', leavesSats: '1398465.433', arrivesSats: '1397800', destId: 'cold', txid: 'c'.repeat(64) });
assert.equal(r.error, undefined, r.error);
assert.equal(bal(st, 'cold'), sats(50000000 + 1397800));
const closeRec = st.trades.find(t => t.channel && t.channel.action === 'close');
assert.equal(closeRec.networkFee, C.satsToBtc('665.433'), 'close cost = what left - what arrived');
assert.equal(bal(st, W), sats(1000), 'the batch channel keeps its sats');
r = C.lightningCloseChannel(st, { channelId: CH, date: '2026-04-02', kind: 'coop', by: 'self', leavesSats: '1', arrivesSats: '0' });
assert.match(r.error, /already closed/);
// The other (batch) channel is still open: the wallet keeps accepting records.
assert.equal(C.lightningWalletStatus(wa, '2026-05-01'), 'active');
assert.equal(leaves, '1399465.433');

// Arrivals on-chain are whole sats; leaving more than the wallet holds fails.
let s4 = JSON.parse(JSON.stringify(st));
const ch2 = s4.accounts.find(a => a.id === W).lightning.channels.find(c => c.id !== CH).id;
assert.match(C.lightningCloseChannel(s4, { channelId: ch2, date: '2026-04-05', kind: 'coop', by: 'peer', leavesSats: '1000', arrivesSats: '900.5', destId: 'btc' }).error, /whole sats/);
s4 = JSON.parse(JSON.stringify(st));
assert.match(C.lightningCloseChannel(s4, { channelId: ch2, date: '2026-04-05', kind: 'coop', by: 'peer', leavesSats: '5000', arrivesSats: '4000', destId: 'btc' }).error, /Not enough in Lightning/);

// Force close: funds locked until a date, shown for the destination.
s4 = JSON.parse(JSON.stringify(st));
r = C.lightningCloseChannel(s4, { channelId: ch2, date: '2026-04-05', kind: 'force', by: 'peer', availableAt: '2026-04-12', leavesSats: '1000', arrivesSats: '800', destId: 'btc' });
assert.equal(r.error, undefined, r.error);
let w4 = s4.accounts.find(a => a.id === W);
assert.equal(C.lightningChannelStatus(w4.lightning.channels.find(c => c.id === ch2), '2026-04-08'), 'closing');
const locked = C.lightningLockedCloses(s4, ['btc'], '2026-04-08');
assert.equal(locked.length, 1);
assert.equal(locked[0].amount, sats(800));
assert.equal(C.lightningLockedCloses(s4, ['btc'], '2026-04-12').length, 0);
// All channels closed: nothing may be dated after the last close.
assert.equal(C.lightningWalletStatus(w4, '2026-04-20'), 'closed');
assert.equal(C.lightningWalletEndDate(w4), '2026-04-05');
s4.trades.push({ id: 'late', type: 'income', symbol: 'BTC', qty: 0.00001, total: 0, currency: 'EUR', date: '2026-04-06', accountId: W });
assert.match(C.lightningCheck(s4, [W], []), /after its last channel closed/);

// Lost funds (nothing came back) and a penalty gain (more came back).
let s5 = JSON.parse(JSON.stringify(st));
r = C.lightningCloseChannel(s5, { channelId: ch2, date: '2026-04-05', kind: 'force', by: 'peer', leavesSats: '1000', arrivesSats: '0' });
assert.equal(r.error, undefined, r.error);
assert.equal(s5.trades.find(t => t.channel && t.channel.channelId === ch2 && t.channel.action === 'close').type, 'expense');
s5 = JSON.parse(JSON.stringify(st));
s5.trades.push({ id: 'tip', type: 'income', symbol: 'BTC', qty: C.satsToBtc('0.5'), total: 0, currency: 'EUR', date: '2026-04-04', accountId: W });
r = C.lightningCloseChannel(s5, { channelId: ch2, date: '2026-04-05', kind: 'force', by: 'self', leavesSats: '1000.5', arrivesSats: '3000', destId: 'btc' });
assert.equal(r.error, undefined, r.error);
const before = bal(st, 'btc');
assert.equal(bal(s5, 'btc') - before, sats(3000), 'exactly what came back lands on-chain');
assert.equal(bal(s5, W), 0n, 'the channel balance (msat included) left the wallet');
assert.equal(s5.trades.filter(t => t.channel && t.channel.action === 'close-surplus').length, 1);

// Deleting events: later events first; the close reopens the channel.
let s6 = JSON.parse(JSON.stringify(st));
assert.match(C.lightningDeleteEvent(s6, CH, 'open').error, /later events/);
assert.match(C.lightningDeleteEvent(s6, CH, 'splice-in', SP1).error, /later events/);
assert.equal(C.lightningDeleteEvent(s6, CH, 'close').error, undefined);
assert.equal(s6.accounts.find(a => a.id === W).lightning.channels.find(c => c.id === CH).close, undefined);
assert.equal(C.lightningDeleteEvent(s6, CH, 'splice-out', SP2).error, undefined);
assert.equal(C.lightningDeleteEvent(s6, CH, 'splice-in', SP1).error, undefined);
assert.match(String(C.lightningDeleteEvent(s6, CH, 'open').error), /too little in Lightning/, 'the wallet payment would be unfunded');
s6.trades = s6.trades.filter(t => t.id !== 'pay1');
assert.equal(C.lightningDeleteEvent(s6, CH, 'open').error, undefined);
assert.equal(C.lightningDeleteEvent(s6, ch2, 'open').walletDeleted, true, 'an empty auto-created wallet goes with its last channel');
assert.equal(s6.accounts.some(a => a.id === W), false);
assert.equal(s6.trades.some(t => t.channel), false);
assert.equal(bal(s6, 'btc'), sats(100000000));

// Editing an open keeps the channel, its id and later events.
let s7 = JSON.parse(JSON.stringify(st));
r = C.lightningOpenChannel(s7, { parentId: 'btc', channelId: CH, funder: 'self', date: '2026-02-01', amountSats: '1100000', onchainFeeSats: '1500', peer: 'ACINQ 2', fundingTxid: TX, fundingVout: '1' });
assert.equal(r.error, undefined, r.error);
assert.equal(r.channelId, CH);
assert.equal(s7.accounts.find(a => a.id === W).lightning.channels.find(c => c.id === CH).peer, 'ACINQ 2');
assert.equal(s7.trades.filter(t => t.channel && t.channel.channelId === CH && t.channel.action === 'open').length, 1);
r = C.lightningOpenChannel(JSON.parse(JSON.stringify(st)), { parentId: 'btc', channelId: CH, funder: 'self', date: '2026-03-02', amountSats: '1100000', fundingTxid: TX, fundingVout: '1' });
assert.ok(r.error, 'an open may not move after its splices');

// Peer-funded channel with LSP fees: no on-chain move; fees need a balance.
let s8 = freshState();
r = C.lightningOpenChannel(s8, { parentId: 'btc', funder: 'peer', date: '2026-02-01', peerAmountSats: '2000000', lnFeeSats: '2500', scid: '850000x10x0' });
assert.match(r.error, /Record the payment that funded those fees first/);
s8 = freshState();
r = C.lightningOpenChannel(s8, { parentId: 'btc', funder: 'peer', date: '2026-02-01', peerAmountSats: '2000000', scid: '850000x10x0' });
assert.equal(r.error, undefined, r.error);
assert.equal(bal(s8, r.walletId), 0n);
assert.equal(bal(s8, 'btc'), sats(100000000));
const pw = s8.accounts.find(a => a.id === r.walletId);
assert.equal(C.lightningChannelCapacity(s8, pw, pw.lightning.channels[0]), sats(2000000));

// Custodial wallet and archive.
let s9 = freshState();
const cw = C.lightningCreateWallet(s9, 'btc', 'Wallet of Satoshi', true);
assert.equal(cw.lightning.custodial, true);
assert.equal(C.lightningCreateWallet(s9, 'btc', 'Wallet of Satoshi', true).name, 'Wallet of Satoshi 2');
assert.match(C.lightningCreateWallet(s9, 'eth', '', true).error, /on-chain BTC/);
assert.equal(C.lightningArchiveWallet(s9, cw.id, '2026-03-01').error, undefined);
assert.equal(C.lightningWalletStatus(s9.accounts.find(a => a.id === cw.id)), 'archived');
// A later record is refused for the archive, not for channels it never had.
{
  const late = { id: 'late', type: 'income', symbol: 'BTC', qty: 0.0001, total: 0, currency: 'EUR', date: '2026-03-02', accountId: cw.id };
  assert.match(C.lightningDraftError(s9, late), /^Wallet of Satoshi has a record on 02\/03\/2026, after it was archived on 01\/03\/2026\. Restore the wallet/);
}
assert.equal(C.lightningArchiveWallet(s9, cw.id, null).error, undefined);
s9.trades.push({ id: 'dep', type: 'income', symbol: 'BTC', qty: 0.0001, total: 0, currency: 'EUR', date: '2026-02-01', accountId: cw.id });
assert.match(C.lightningArchiveWallet(s9, cw.id, '2026-03-01').error, /empty wallet/);

// Exact deltas for a multi-output transfer.
const d = C.lightningTradeDeltas({ type: 'transfer', symbol: 'BTC', date: '2026-01-01', accountId: 'a', qty: '0.00001000001', networkFee: '0.00000000001', outputs: [{ toAccountId: 'b', qty: '0.00001' }] });
assert.equal(d.get('a'), -1000001n);
assert.equal(d.get('b'), 1000000n);

// --- Views: folding and merged positions ---
{
  const s10 = freshState();
  s10.accounts.push(acc('member', 'BTC', { groupId: 'btc' }));
  const w10 = C.lightningCreateWallet(s10, 'btc', 'LN', true);
  const wm = C.lightningCreateWallet(s10, 'member', 'LN member', true);
  assert.deepEqual(J(C.foldMembers(s10, 'btc').map(a => a.id)).sort(), ['member', w10.id, wm.id].sort(), 'members and every wallet fold into the main');
  assert.equal(C.isFoldedAway(s10, w10.id), true);
  assert.equal(C.isFoldedAway(s10, 'member'), true);
  assert.equal(C.isFoldedAway(s10, 'btc'), false);
  assert.deepEqual(J(C.expandDeleteIds(s10, ['member'])).sort(), ['member', wm.id].sort(), 'deleting an account takes its wallets');
  const merged = C.mergePositionRows([
    { symbol: 'BTC', qtyHeld: 0.5, avgEntry: 60000, livePrice: 80000, marketValue: 40000, unrealized: 10000, realized: -1, totalPL: 9999, income: 0, fees: 2, lots: [] },
    { symbol: 'BTC', qtyHeld: 0.01, avgEntry: 70000, livePrice: 80000, marketValue: 800, unrealized: 100, realized: 0, totalPL: 100, income: 5, fees: 0, lots: [] }
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].qtyHeld, 0.51);
  assert.equal(Math.round(merged[0].avgEntry * 100) / 100, Math.round(((0.5 * 60000 + 0.01 * 70000) / 0.51) * 100) / 100);
  assert.equal(merged[0].marketValue, 40800);
  assert.equal(merged[0].totalPL, 10099);
  assert.equal(C.mergePositionRows([{ symbol: 'BTC', qtyHeld: 1, avgEntry: 1, marketValue: null, unrealized: null, realized: 2, lots: [] }])[0].totalPL, 2, 'an unknown price stays unknown');
}

// --- Regular records touching a wallet ---
{
  const s11 = freshState();
  const o = C.lightningOpenChannel(s11, { parentId: 'btc', funder: 'self', date: '2026-02-01', amountSats: '10000', fundingTxid: TX });
  const W11 = o.walletId;
  const mk = (extra) => Object.assign({ id: 'd' + Math.random(), symbol: 'BTC', total: 0, currency: 'EUR', fee: 0, feeCurrency: 'EUR', date: '2026-02-05' }, extra);
  assert.equal(C.lightningDraftError(s11, mk({ type: 'expense', accountId: W11, qty: C.satsToBtc('9999.999') })), null, 'msat payments fit the balance');
  assert.match(String(C.lightningDraftError(s11, mk({ type: 'expense', accountId: W11, qty: C.satsToBtc('10000.001') }))), /Not enough in Lightning/, 'one msat over is refused');
  assert.match(String(C.lightningDraftError(s11, mk({ type: 'income', accountId: W11, qty: 0.0001, date: '2026-01-15' }))), /before its first channel opened/);
  assert.match(String(C.lightningDraftError(s11, mk({ type: 'transfer', accountId: W11, qty: C.satsToBtc('5000.5'), networkFee: 0, outputs: [{ toAccountId: 'cold', qty: C.satsToBtc('5000.5') }] }))), /whole sats/);
  assert.equal(C.lightningDraftError(s11, mk({ type: 'transfer', accountId: W11, qty: C.satsToBtc('5000.5'), networkFee: C.satsToBtc('0.5'), outputs: [{ toAccountId: 'cold', qty: C.satsToBtc('5000') }] })), null, 'the msat part as fee: fine');
  assert.equal(C.lightningDraftError(s11, mk({ type: 'buy', accountId: 'btc', qty: 1, total: 1 })), null, 'records away from Lightning are not checked here');
  // A shortfall that predates the change never blocks it.
  s11.trades.push(mk({ id: 'old', type: 'sell', accountId: 'btc', qty: 5, total: 1, date: '2026-01-02' }));
  assert.equal(C.lightningDraftError(s11, mk({ type: 'expense', accountId: W11, qty: C.satsToBtc('1') })), null);
}

// --- Review regressions ---
{
  // On-chain multi-source transfers keep whole sats when the remainder
  // received back is split (the msat grid must not leave sub-sat dust).
  const T = [
    { id: 'a', type: 'buy', symbol: 'BTC', qty: 1, total: 1, currency: 'EUR', date: '2026-01-01', accountId: 's1' },
    { id: 'b', type: 'buy', symbol: 'BTC', qty: 1, total: 1, currency: 'EUR', date: '2026-01-01', accountId: 's2' },
    { id: 'x', type: 'transfer', symbol: 'BTC', date: '2026-01-02', accountId: 's1', qty: '0.00000006', networkFee: '0.00000001',
      sources: [{ accountId: 's1', qty: '0.00000003' }, { accountId: 's2', qty: '0.00000003', fee: '0.00000001' }],
      outputs: [{ toAccountId: 'd', qty: '0.00000004' }], selfQty: '0.00000001' }
  ];
  const held = id => C.exactQtyHeldString(T, id, 'BTC');
  for (const id of ['s1', 's2', 'd']) assert.match(held(id), /^\d+\.\d{8}$/, id + ' stays on whole sats: ' + held(id));
  assert.equal(C.exactScaledOf(held('s1'), 8) + C.exactScaledOf(held('s2'), 8) + C.exactScaledOf(held('d'), 8), 200000000n - 1n, 'only the fee left');
  // A msat transfer keeps its msat.
  assert.equal(C.exactSatUnit('BTC', 11, { qty: '0.00000001001', networkFee: 0 }, [{ qty: 1001n, fee: 0n }]), 1n);
  assert.equal(C.exactSatUnit('BTC', 11, { qty: '0.00000001', networkFee: 0 }, [{ qty: 1000n, fee: 0n }]), 1000n);

  // Display: float noise never shows as msat on on-chain amounts.
  assert.equal(C.fmtQty(0.1 / 3, 'BTC').replace(/[^0-9.]/g, ''), '0.03333333');
  assert.equal(C.fmtQty(0.012487654330000001, 'BTC').replace(/[^0-9.]/g, ''), '0.01248765433', 'a msat amount with float noise keeps its msat');
  assert.equal(C.fmtQty(5e-9, 'BTC').replace(/[^0-9.]/g, ''), '0.00000000500');

  // Deleting an account that holds another wallet's channel records.
  const s12 = freshState();
  s12.trades.push({ id: 'cb', type: 'buy', symbol: 'BTC', qty: 0.1, total: 1, currency: 'EUR', date: '2026-01-02', accountId: 'cold' });
  const o12 = C.lightningOpenChannel(s12, { parentId: 'btc', sourceId: 'cold', funder: 'self', date: '2026-02-01', amountSats: '10000', fundingTxid: TX });
  assert.equal(o12.error, undefined, o12.error);
  assert.equal(s12.accounts.find(a => a.id === o12.walletId).lightning.parentId, 'cold', 'the share lands in the funding account’s own wallet');
  assert.equal(C.lightningAccountDeleteBlock(s12, C.expandDeleteIds(s12, ['cold'])), null, 'deleting the account takes its wallet and channel');
  // A wallet of another account funded from cold (picked explicitly).
  const node12 = C.lightningCreateWallet(s12, 'btc', 'Node', false);
  const o12b = C.lightningOpenChannel(s12, { parentId: 'btc', funder: 'self', date: '2026-02-02', fundingTxid: TX2,
    lines: [{ accountId: 'cold', walletId: node12.id, amountSats: '10000' }] });
  assert.equal(o12b.error, undefined, o12b.error);
  assert.match(String(C.lightningAccountDeleteBlock(s12, C.expandDeleteIds(s12, ['cold']))), /cold holds records of a Lightning channel in Node/);
  assert.equal(C.lightningAccountDeleteBlock(s12, C.expandDeleteIds(s12, ['btc']).concat(C.expandDeleteIds(s12, ['cold']))), null, 'deleting the wallet too is fine');
  assert.equal(C.lightningAccountDeleteBlock(s12, ['eth']), null);
}

// --- Shared channels: one physical channel, several funding accounts ---
{
  const TX3 = 'c'.repeat(64), TX4 = 'd'.repeat(64), TX5 = 'e'.repeat(64);
  const base = () => {
    const s = freshState();
    s.trades.push({ id: 'coldbuy', type: 'buy', symbol: 'BTC', qty: 0.005, total: 300, currency: 'EUR', date: '2026-01-02', accountId: 'cold', fee: 0, feeCurrency: 'EUR' });
    return s;
  };
  const wOf = (s, parent) => s.accounts.filter(a => a.lightning && a.lightning.parentId === parent);
  const lines = (a, b) => [{ accountId: 'btc', amountSats: a }, { accountId: 'cold', amountSats: b }];

  // Bigger than cold's balance on its own: each account covers only its part.
  let s = base();
  let r = C.lightningOpenChannel(s, { parentId: 'btc', funder: 'self', date: '2026-02-01', fundingTxid: TX3, fundingVout: '0', peer: 'ACINQ', node: 'Home',
    lines: lines('600000', '400000'), onchainFeeSats: '1500', lnFeeSats: '1000' });
  assert.equal(r.error, undefined, r.error);
  const SH = r.channelId;
  const WA = wOf(s, 'btc')[0], WB = wOf(s, 'cold')[0];
  assert.equal(WA.name, 'Lightning');
  assert.equal(WB.name, 'cold Lightning', 'the second account gets its own wallet');
  assert.equal(r.walletId, WA.id, 'the first funding wallet hosts the channel');
  assert.deepEqual(J(r.walletIds), [WA.id, WB.id]);
  assert.equal(WB.lightning.channels.length, 0, 'members hold no channel entry');
  assert.equal(WA.lightning.channels[0].node, 'Home');
  assert.equal(bal(s, WA.id), sats(600000 - 600), 'A: its part, less its share of the Lightning fee');
  assert.equal(bal(s, WB.id), sats(400000 - 400));
  assert.equal(bal(s, 'btc'), sats(100000000 - 600000 - 900), 'A pays 60% of the on-chain fee');
  assert.equal(bal(s, 'cold'), sats(500000 - 400000 - 600));
  const opens = s.trades.filter(t => t.channel && t.channel.channelId === SH && t.channel.action === 'open');
  assert.equal(opens.length, 2);
  assert.ok(opens.every(t => t.txid === TX3), 'both parts carry the funding txid');
  assert.equal(C.lightningChannelCapacity(s, WA, WA.lightning.channels[0]), sats(1000000));
  assert.deepEqual(J(C.lightningChannelShares(s, WA.id, WA.lightning.channels[0]).map(x => [x.walletId, String(x.contributed)])),
    [[WA.id, String(sats(600000 - 600))], [WB.id, String(sats(400000 - 400))]]);
  assert.equal(C.lightningWalletStartDate(WB, s), '2026-02-01');
  assert.equal(C.lightningWalletStatus(WB, '2026-03-01', s), 'active');

  // Spending stays within each account's own share.
  const pay = (acc, satsTxt, date) => ({ id: 'p' + Math.random(), type: 'expense', symbol: 'BTC', qty: C.satsToBtc(satsTxt), total: 0, currency: 'EUR', fee: 0, feeCurrency: 'EUR', date: date || '2026-02-05', accountId: acc });
  assert.equal(C.lightningDraftError(s, pay(WB.id, '399600')), null, 'B can spend all of its share');
  assert.match(String(C.lightningDraftError(s, pay(WB.id, '399600.001'))), /Not enough in cold Lightning/, 'but not one msat more, even though the channel holds more');
  assert.match(String(C.lightningDraftError(s, pay(WB.id, '1', '2026-01-20'))), /before its first channel opened/);

  // Line errors.
  for (const [inp, re] of [
    [{ lines: lines('600000', '600000') }, /Not enough in cold/],
    [{ lines: [{ accountId: 'cold', amountSats: '1000' }, { accountId: 'cold', amountSats: '1000' }] }, /listed twice/],
    [{ lines: [{ accountId: 'eth', amountSats: '1000' }] }, /on-chain BTC account/],
    [{ lines: [{ accountId: 'btc', amountSats: '0' }] }, /how many sats btc put in/],
    [{ lines: [] }, /Add the on-chain account/],
    [{ funder: 'peer', peerAmountSats: '100', lines: lines('1', '1') }, /moves nothing/],
    [{ lines: lines('1000', '1000'), node: 'n'.repeat(81) }, /node name/]
  ]) {
    const res = C.lightningOpenChannel(base(), Object.assign({ parentId: 'btc', funder: 'self', date: '2026-02-01', fundingTxid: TX4 }, inp));
    assert.match(String(res.error), re, JSON.stringify(inp));
  }

  {
    const sw = base();
    const one = C.lightningCreateWallet(sw, 'btc', 'One', false);
    assert.match(String(C.lightningOpenChannel(sw, { parentId: 'btc', funder: 'self', date: '2026-02-01', fundingTxid: TX4,
      lines: [{ accountId: 'btc', amountSats: '1000', walletId: one.id }, { accountId: 'cold', amountSats: '1000', walletId: one.id }] }).error), /gets two parts/);
    const cust = C.lightningCreateWallet(sw, 'cold', 'WoS', true);
    assert.match(String(C.lightningOpenChannel(sw, { parentId: 'btc', funder: 'self', date: '2026-02-01', fundingTxid: TX4,
      lines: [{ accountId: 'cold', amountSats: '1000', walletId: cust.id }] }).error), /custodial/);
  }

  // Manual fee split.
  let sm = base();
  r = C.lightningOpenChannel(sm, { parentId: 'btc', funder: 'self', date: '2026-02-01', fundingTxid: TX4, feeSplit: 'manual',
    lines: [{ accountId: 'btc', amountSats: '600000', feeSats: '1500', lnFeeSats: '10.5' }, { accountId: 'cold', amountSats: '400000' }] });
  assert.equal(r.error, undefined, r.error);
  assert.equal(bal(sm, 'cold'), sats(500000 - 400000), 'the manual split charged cold nothing');
  assert.equal(bal(sm, wOf(sm, 'btc')[0].id), sats(600000) - 10500n);
  assert.match(String(C.lightningOpenChannel(base(), { parentId: 'btc', funder: 'self', date: '2026-02-01', fundingTxid: TX4, feeSplit: 'manual',
    lines: [{ accountId: 'btc', amountSats: '1000', feeSats: '1.5' }] }).error), /whole sats/);

  // The opener pays the whole fee ('first').
  let sfirst = base();
  r = C.lightningOpenChannel(sfirst, { parentId: 'btc', funder: 'self', date: '2026-02-01', fundingTxid: TX4, feeSplit: 'first',
    lines: lines('600000', '400000'), onchainFeeSats: '1500', lnFeeSats: '1000' });
  assert.equal(r.error, undefined, r.error);
  assert.equal(bal(sfirst, 'cold'), sats(100000), 'cold pays no fee');
  assert.equal(bal(sfirst, 'btc'), sats(100000000 - 601500));
  assert.equal(bal(sfirst, wOf(sfirst, 'cold')[0].id), sats(400000));
  assert.equal(bal(sfirst, wOf(sfirst, 'btc')[0].id), sats(599000));

  // What an account can still put in on a date: its lowest balance from then on.
  {
    const T = [
      { id: 'x1', type: 'buy', symbol: 'BTC', qty: 0.01, total: 1, currency: 'EUR', date: '2026-01-01', accountId: 'a' },
      { id: 'x2', type: 'sell', symbol: 'BTC', qty: 0.004, total: 1, currency: 'EUR', date: '2026-03-01', accountId: 'a' },
      { id: 'x3', type: 'buy', symbol: 'BTC', qty: 0.002, total: 1, currency: 'EUR', date: '2026-04-01', accountId: 'a' }
    ];
    assert.equal(C.lightningAvailableAt(T, 'a', '2026-02-01'), sats(600000), 'a later sale holds part of today’s balance back');
    assert.equal(C.lightningAvailableAt(T, 'a', '2026-03-15'), sats(600000));
    assert.equal(C.lightningAvailableAt(T, 'a', '2026-05-01'), sats(800000));
    assert.equal(C.lightningAvailableAt(T, 'a', '2025-12-01'), 0n);
    assert.equal(C.lightningAvailableAt(T, 'a', '2026-02-01', t => t.id === 'x2'), sats(1000000), 'skipped records do not count');
  }

  // Splice in from cold: into cold's existing share; splice out from it.
  r = C.lightningSpliceChannel(s, { channelId: SH, date: '2026-03-01', direction: 'in', fundingTxid: TX4, fundingVout: '0',
    lines: [{ accountId: 'cold', amountSats: '50000' }], onchainFeeSats: '500' });
  assert.equal(r.error, undefined, r.error);
  assert.deepEqual(J(r.walletIds), [WB.id], 'the splice lands in cold’s own wallet');
  assert.equal(bal(s, WB.id), sats(449600));
  const SPI = r.spliceId;
  r = C.lightningSpliceChannel(s, { channelId: SH, date: '2026-03-05', direction: 'out', onchainFeeSats: '300',
    lines: [{ walletId: WB.id, accountId: 'cold', amountSats: '20000' }, { walletId: WA.id, accountId: '', amountSats: '30000' }], payee: 'Shop' });
  assert.equal(r.error, undefined, r.error);
  assert.equal(bal(s, WB.id), sats(449600 - 20000 - 120), 'the fee splits by the amounts moved');
  assert.equal(bal(s, WA.id), sats(599400 - 30000 - 180));
  assert.equal(s.trades.filter(t => t.channel && t.channel.spliceId === r.spliceId).length, 2);
  assert.match(String(C.lightningSpliceChannel(JSON.parse(JSON.stringify(s)), { channelId: SH, date: '2026-03-06', direction: 'out',
    lines: [{ walletId: 'btc', accountId: 'cold', amountSats: '1000' }] }).error), /owns a share/);
  assert.match(String(C.lightningSpliceChannel(JSON.parse(JSON.stringify(s)), { channelId: SH, date: '2026-03-06', direction: 'out',
    lines: [{ walletId: WB.id, accountId: 'cold', amountSats: '500000' }] }).error), /Not enough in cold Lightning/, 'a splice out never takes another account’s share');
  const SPO = r.spliceId;

  // Close with totals: split by share, each part back to its own account.
  const sc = JSON.parse(JSON.stringify(s));
  const leaveA = bal(sc, WA.id), leaveB = bal(sc, WB.id);
  const defs = C.lightningCloseDefaults(sc, SH, '2026-04-01', leaveA + leaveB, 980000n * 1000n);
  assert.deepEqual(J(defs.map(d => [d.walletId, d.destId])), [[WA.id, 'btc'], [WB.id, 'cold']]);
  assert.equal(defs[0].leaves, leaveA, 'a wallet whose only channel this is: all of it leaves');
  assert.equal(defs[1].leaves, leaveB);
  assert.equal(defs[0].arrives + defs[1].arrives, 980000000n);
  r = C.lightningCloseChannel(sc, { channelId: SH, date: '2026-04-01', kind: 'coop', by: 'self',
    leavesSats: C.btcToSatsText(C.exactToStringTrim(leaveA + leaveB, 11)), arrivesSats: '980000' });
  assert.equal(r.error, undefined, r.error);
  assert.equal(bal(sc, WA.id), 0n);
  assert.equal(bal(sc, WB.id), 0n);
  assert.equal(bal(sc, 'btc') + bal(sc, 'cold') - bal(s, 'btc') - bal(s, 'cold'), sats(980000), 'exactly what came back lands on-chain');
  assert.equal(C.lightningWalletStatus(WB, '2026-04-02', sc), 'closed');
  assert.equal(C.lightningWalletEndDate(sc.accounts.find(a => a.id === WB.id), sc), '2026-04-01');

  // Close with explicit lines (force close: pending on both accounts).
  const sf = JSON.parse(JSON.stringify(s));
  r = C.lightningCloseChannel(sf, { channelId: SH, date: '2026-04-01', kind: 'force', by: 'peer', availableAt: '2026-04-10', lines: [
    { walletId: WA.id, leavesSats: '569220', arrivesSats: '568000', destId: 'btc' },
    { walletId: WB.id, leavesSats: '429480', arrivesSats: '429000', destId: 'cold' }] });
  assert.equal(r.error, undefined, r.error);
  assert.equal(C.lightningLockedCloses(sf, ['cold'], '2026-04-05').map(l => String(l.amount)).join(), String(sats(429000)), 'cold sees its own pending part');
  assert.equal(C.lightningLockedCloses(sf, ['btc'], '2026-04-05').length, 1);
  assert.match(String(C.lightningCloseChannel(JSON.parse(JSON.stringify(s)), { channelId: SH, date: '2026-04-01', kind: 'coop', by: 'self',
    lines: [{ walletId: WB.id, leavesSats: '500000', arrivesSats: '0' }] }).error), /Not enough in cold Lightning/);
  assert.match(String(C.lightningCloseChannel(JSON.parse(JSON.stringify(s)), { channelId: SH, date: '2026-04-01', kind: 'coop', by: 'self',
    lines: [{ walletId: 'btc', leavesSats: '1', arrivesSats: '0' }] }).error), /owns a share/);

  // Deleting accounts: a shared channel never loses one owner alone.
  assert.match(String(C.lightningAccountDeleteBlock(s, C.expandDeleteIds(s, ['cold']))), /cold Lightning shares the channel ACINQ with Lightning/);
  assert.equal(C.lightningAccountDeleteBlock(s, C.expandDeleteIds(s, ['cold']).concat(C.expandDeleteIds(s, ['btc']))), null);

  // Deleting the events: splices, then the open; both wallets go.
  const sd = JSON.parse(JSON.stringify(s));
  assert.equal(C.lightningDeleteEvent(sd, SH, 'splice', SPO).error, undefined);
  assert.equal(C.lightningDeleteEvent(sd, SH, 'splice', SPI).error, undefined);
  r = C.lightningDeleteEvent(sd, SH, 'open');
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.walletDeleted, true);
  assert.deepEqual(J(r.droppedWalletIds).sort(), [WA.id, WB.id].sort());
  assert.equal(wOf(sd, 'btc').length + wOf(sd, 'cold').length, 0);
  assert.equal(bal(sd, 'cold'), sats(500000));

  // The original problem: a wallet of one account funded from another.
  // Editing the open's line moves the share (and the channel) home.
  const sl = base();
  const node = C.lightningCreateWallet(sl, 'btc', 'Node', false);
  r = C.lightningOpenChannel(sl, { parentId: 'btc', funder: 'self', date: '2026-02-01', fundingTxid: TX5, lines: [{ accountId: 'cold', walletId: node.id, amountSats: '300000' }] });
  assert.equal(r.error, undefined, r.error);
  const LC = r.channelId;
  assert.equal(bal(sl, node.id), sats(300000), 'cold’s sats sat in the btc account’s wallet');
  r = C.lightningOpenChannel(sl, { parentId: 'cold', channelId: LC, funder: 'self', date: '2026-02-01', fundingTxid: TX5, lines: [{ accountId: 'cold', amountSats: '300000' }] });
  assert.equal(r.error, undefined, r.error);
  const home = wOf(sl, 'cold')[0];
  assert.ok(home, 'cold got its own wallet');
  assert.equal(r.walletId, home.id, 'the channel moved with the share');
  assert.equal(home.lightning.channels[0].id, LC);
  assert.equal(bal(sl, home.id), sats(300000));
  assert.equal(sl.accounts.some(a => a.id === node.id), false, 'the emptied wallet went');
  assert.deepEqual(J(r.droppedWalletIds), [node.id]);
  // Not when the old wallet already spent those sats.
  const sl2 = base();
  const node2 = C.lightningCreateWallet(sl2, 'btc', 'Node', false);
  r = C.lightningOpenChannel(sl2, { parentId: 'btc', funder: 'self', date: '2026-02-01', fundingTxid: TX5, lines: [{ accountId: 'cold', walletId: node2.id, amountSats: '300000' }] });
  sl2.trades.push(pay(node2.id, '1000', '2026-02-03'));
  r = C.lightningOpenChannel(sl2, { parentId: 'cold', channelId: r.channelId, funder: 'self', date: '2026-02-01', fundingTxid: TX5, lines: [{ accountId: 'cold', amountSats: '300000' }] });
  assert.match(String(r.error), /Not enough in Node/);
  assert.ok(sl2.accounts.some(a => a.id === node2.id), 'a refused edit changes nothing');
  // Adding a second funder to an existing open.
  const sa = base();
  r = C.lightningOpenChannel(sa, { parentId: 'btc', funder: 'self', date: '2026-02-01', fundingTxid: TX5, lines: [{ accountId: 'btc', amountSats: '700000' }], onchainFeeSats: '1000' });
  const AC = r.channelId;
  r = C.lightningOpenChannel(sa, { parentId: 'btc', channelId: AC, funder: 'self', date: '2026-02-01', fundingTxid: TX5, lines: lines('400000', '300000'), onchainFeeSats: '1000' });
  assert.equal(r.error, undefined, r.error);
  assert.equal(bal(sa, wOf(sa, 'btc')[0].id), sats(400000));
  assert.equal(bal(sa, wOf(sa, 'cold')[0].id), sats(300000));
  assert.equal(bal(sa, 'cold'), sats(500000 - 300000 - 428), 'cold pays its share of the fee (3/7 of 1000, rounded down)');

  // One shared open is one transaction: its legs are no duplicate.
  assert.equal(C.txidDupStatus(s, opens[0].id), null, 'the legs of one channel event share their txid without a warning');
  const twin = Object.assign(JSON.parse(JSON.stringify(opens[0])), { id: 'twin', channel: undefined });
  const sdup = JSON.parse(JSON.stringify(s));
  sdup.trades.push(twin);
  assert.ok(C.txidDupStatus(sdup, 'twin'), 'a separate record on that txid still warns');

  // Quiet shares: cold only backs btc's channel.
  {
    const sq = base();
    r = C.lightningOpenChannel(sq, { parentId: 'btc', funder: 'self', date: '2026-02-01', fundingTxid: TX5, node: 'Home', feeSplit: 'first',
      lines: lines('600000', '400000'), onchainFeeSats: '1000' });
    assert.equal(r.error, undefined, r.error);
    const QA = wOf(sq, 'btc')[0].id, QB = wOf(sq, 'cold')[0].id, QC = r.channelId;
    assert.equal(C.lightningWalletIsQuiet(sq, QB), true, 'a share that only backs another account’s channel is quiet');
    assert.equal(C.lightningWalletIsQuiet(sq, QA), false, 'the opening account’s wallet never is');
    assert.deepEqual(J(C.lightningChannelShares(sq, QA, sq.accounts.find(a => a.id === QA).lightning.channels[0]).map(x => x.quiet)), [false, true]);
    assert.deepEqual(J(C.lightningNodeWalletIds(sq, 'Home', '2026-03-01')), [QA], 'quiet shares take no routing income');
    // The close gives the quiet share back what it put in; btc carries the cost.
    const cd = C.lightningCloseDefaults(sq, QC, '2026-04-01', sats(1000000), sats(998000));
    assert.deepEqual(J(cd.map(d => [d.walletId, String(d.leaves), String(d.arrives), d.quiet])),
      [[QA, String(sats(600000)), String(sats(598000)), false], [QB, String(sats(400000)), String(sats(400000)), true]]);
    // A spend from it (or a move out) makes it an ordinary wallet.
    const used = JSON.parse(JSON.stringify(sq));
    used.trades.push({ id: 'mv', type: 'transfer', symbol: 'BTC', qty: C.satsToBtc('5000'), networkFee: 0, total: 0, currency: 'EUR', date: '2026-02-10', accountId: QB, outputs: [{ toAccountId: QA, qty: C.satsToBtc('5000') }] });
    assert.equal(C.lightningWalletIsQuiet(used, QB), false);
    assert.deepEqual(J(C.lightningNodeWalletIds(used, 'Home', '2026-03-01')), [QA, QB]);
    const cd2 = C.lightningCloseDefaults(used, QC, '2026-04-01', sats(1000000), sats(998000));
    assert.equal(cd2[0].arrives + cd2[1].arrives, sats(998000), 'in use, both shares carry the cost by share');
    assert.ok(cd2[1].arrives < sats(395000));
    // Only channel records left: quiet again.
    used.trades = used.trades.filter(t => t.id !== 'mv');
    assert.equal(C.lightningWalletIsQuiet(used, QB), true);
  }

  // --- Node shares: routing income and rebalancing fees ---
  const sn = base();
  sn.trades.push({ id: 'more', type: 'buy', symbol: 'BTC', qty: 0.01, total: 600, currency: 'EUR', date: '2026-01-03', accountId: 'cold', fee: 0, feeCurrency: 'EUR' });
  r = C.lightningOpenChannel(sn, { parentId: 'btc', funder: 'self', date: '2026-02-01', fundingTxid: TX3, node: 'Home', lines: lines('600000', '400000') });
  assert.equal(r.error, undefined, r.error);
  r = C.lightningOpenChannel(sn, { parentId: 'btc', funder: 'self', date: '2026-02-02', fundingTxid: TX4, node: 'Home', lines: [{ accountId: 'btc', amountSats: '500000' }] });
  assert.equal(r.error, undefined, r.error);
  r = C.lightningOpenChannel(sn, { parentId: 'cold', funder: 'self', date: '2026-02-02', fundingTxid: TX5, node: 'Phone', lines: [{ accountId: 'cold', amountSats: '400000' }] });
  assert.equal(r.error, undefined, r.error);
  const NA = wOf(sn, 'btc')[0].id, NB = wOf(sn, 'cold')[0].id;
  assert.deepEqual(J(C.lightningNodes(sn)).sort(), ['Home', 'Phone']);
  assert.deepEqual(J(C.lightningNodeWalletIds(sn, 'Home', '2026-03-31')), [NA, NB]);
  const nd = C.lightningNodeDefaults(sn, 'Home', '2026-03-31', 1234000n);
  assert.deepEqual(J(nd.map(d => [d.walletId, String(d.amount)])), [[NA, '905000'], [NB, '329000']],
    'the 1,234 sats split 1.1M / 400k: cold’s other node does not count');
  r = C.lightningNodeRecord(sn, { kind: 'routing', node: 'Home', date: '2026-03-31', from: '2026-03-01', to: '2026-03-31', totalSats: '1234' });
  assert.equal(r.error, undefined, r.error);
  const G = r.groupId;
  const grpRecs = C.lightningNodeGroupRecords(sn.trades, G);
  assert.deepEqual(J(grpRecs.map(t => [t.type, t.accountId, C.btcToSatsText(t.qty)])), [['income', NA, '905'], ['income', NB, '329']]);
  assert.ok(grpRecs.every(t => C.isValidImportTrade(t, sn.accounts.map(a => a.id), sn.accounts)), 'node shares are valid records');
  assert.equal(grpRecs[0].note, 'Routing income · Home');
  // Edit with explicit lines, keeping the group and its place.
  const at = sn.trades.indexOf(grpRecs[0]);
  r = C.lightningNodeRecord(sn, { groupId: G, kind: 'routing', node: 'Home', date: '2026-03-31', lines: [{ walletId: NA, amountSats: '1000.5' }, { walletId: NB, amountSats: '0' }] });
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.groupId, G);
  assert.equal(C.lightningNodeGroupRecords(sn.trades, G).length, 1, 'a zero share is left out');
  assert.equal(sn.trades.indexOf(C.lightningNodeGroupRecords(sn.trades, G)[0]), at);
  // Rebalancing fee: an expense, checked against each share.
  r = C.lightningNodeRecord(sn, { kind: 'rebalance', node: 'Home', date: '2026-04-01', totalSats: '150' });
  assert.equal(r.error, undefined, r.error);
  assert.deepEqual(J(C.lightningNodeGroupRecords(sn.trades, r.groupId).map(t => [t.type, C.btcToSatsText(t.qty)])), [['expense', '111'], ['expense', '39']]);
  assert.match(String(C.lightningNodeRecord(JSON.parse(JSON.stringify(sn)), { kind: 'rebalance', node: 'Home', date: '2026-04-01',
    lines: [{ walletId: NB, amountSats: '900000' }] }).error), /Not enough in cold Lightning/);
  for (const [inp, re] of [
    [{ kind: 'tips' }, /routing income or rebalancing/],
    [{ kind: 'routing', node: 'Nowhere', totalSats: '10' }, /No channel on Nowhere/],
    [{ kind: 'routing', node: '', totalSats: '10' }, /without a node name/],
    [{ kind: 'routing', node: 'Home', totalSats: '0' }, /how many sats/],
    [{ kind: 'routing', node: 'Home', totalSats: '10', from: '2026-03-02', to: '2026-03-01' }, /ends after it starts/],
    [{ kind: 'routing', node: 'Home', totalSats: '10', date: '2026-01-01' }, /No channel on Home/],
    [{ kind: 'routing', groupId: 'nope', node: 'Home', totalSats: '10' }, /no longer exists/]
  ]) {
    const res = C.lightningNodeRecord(JSON.parse(JSON.stringify(sn)), Object.assign({ date: '2026-03-31' }, inp));
    assert.match(String(res.error), re, JSON.stringify(inp));
  }
  // Delete the entry.
  assert.equal(C.lightningDeleteNodeRecord(sn, G).error, undefined);
  assert.equal(C.lightningNodeGroupRecords(sn.trades, G).length, 0);
  assert.match(String(C.lightningDeleteNodeRecord(sn, G).error), /no longer exists/);
}

// --- Record hashes: mempool.space only for on-chain BTC ---
{
  C.localStorage.setItem(C.STORAGE_KEY, JSON.stringify({
    settings: {}, priceOverrides: {}, trades: [],
    accounts: [onchain, acc('ln', 'BTC', { lightning: { parentId: 'btc', channels: [], custodial: true } }), acc('eth', 'ETH')]
  }));
  assert.ok(C.isLightningAccount(C.accountById(C.peekState(), 'ln')), 'the wallet survives storage');
  const L = (rec, sym) => C.txidLinksToExplorer(rec, sym || 'BTC');
  assert.equal(L({ type: 'buy', accountId: 'btc' }), true, 'on-chain BTC links to mempool');
  assert.equal(L({ type: 'expense', accountId: 'ln' }), false, 'a Lightning payment hash has no explorer');
  assert.equal(L({ type: 'income', accountId: 'ln' }), false);
  assert.equal(L({ type: 'transfer', accountId: 'btc', toAccountId: 'ln', qty: 0.1 }), false, 'a move into a wallet without a channel is a Lightning payment');
  assert.equal(L({ type: 'transfer', accountId: 'ln', toAccountId: 'btc', qty: 0.1 }), false);
  assert.equal(L({ type: 'transfer', accountId: 'btc', toAccountId: 'ln', qty: 0.1, channel: { walletId: 'ln', channelId: 'c1', action: 'open' } }), true,
    'channel records carry the on-chain funding / closing hash');
  assert.equal(L({ type: 'buy', accountId: 'eth' }, 'ETH'), false, 'other assets never link');
  assert.equal(L(null), true, 'a BTC hash with no record context keeps the link');
}

// --- Pickers: a Lightning wallet named like its parent stays distinguishable ---
assert.equal(C.accountPickLabel(acc('a', 'BTC', { name: 'Spending' })), 'Spending · BTC');
assert.equal(C.accountPickLabel(acc('b', 'BTC', { name: 'Spending', lightning: { parentId: 'a' } })), 'Spending · BTC (Lightning)');
assert.equal(C.accountPickLabel(acc('c', 'eth', { name: 'Hot' })), 'Hot · ETH');
assert.equal(C.accountPickLabel(null), '');

console.log('lightning tests passed');
