#!/usr/bin/env node
'use strict';
// Lightning channels funded by several accounts, in a real browser: one
// physical channel bigger than either account's balance is opened from two
// accounts (each part lands in its own wallet), a payment beyond one
// account's share is refused, a splice adds to one share, the close splits
// by share with each part back to its own account, a node's routing income
// splits by share and is edited through its record card, and the open of a
// wallet funded from another account is moved home by editing its line.
// Network blocked; all figures invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-lightning-shared');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/' || p.indexOf('/account') === 0) p = '/index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
  res.end(fs.readFileSync(f));
});
const lock = { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false };
const buy = (id, acc, qty, date) => ({ id, type: 'buy', accountId: acc, symbol: 'BTC', qty, total: qty * 60000, currency: 'EUR', date, fee: 0, feeCurrency: 'EUR', fxLock: lock, execLock: { price: 60000, vs: 'EUR', source: 'manual' } });
const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo' },
  accounts: [{ id: 'spend', name: 'Spending', ticker: 'BTC', kind: 'crypto' }, { id: 'save', name: 'Savings', ticker: 'BTC', kind: 'crypto' }, { id: 'kids', name: 'Kids', ticker: 'BTC', kind: 'crypto' }],
  trades: [buy('b1', 'spend', 0.007, '2026-01-05'), buy('b2', 'save', 0.005, '2026-01-05'), buy('b3', 'kids', 0.004, '2026-01-05')],
  priceOverrides: { BTC: 80000 }
});
const TX = 'ab'.repeat(32), TX2 = 'cd'.repeat(32), TX3 = 'ef'.repeat(32);

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-lightning-shared');
  const page = await browser.newPage({ viewport: { width: 420, height: 1400 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
  await page.addInitScript((s) => {
    localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
    if (!localStorage.getItem('inoculens.v2')) localStorage.setItem('inoculens.v2', s);
  }, state);
  const go = async (route) => {
    await page.goto(base + route, { waitUntil: 'load' });
    await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted);
  };
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('inoculens.v2')));
  const setv = (id, v) => page.evaluate(([id, v]) => {
    const e = document.getElementById(id);
    if (!e) throw new Error('no field #' + id);
    e.value = v;
    e.dispatchEvent(new Event('input', { bubbles: true }));
    e.dispatchEvent(new Event('change', { bubbles: true }));
  }, [id, v]);
  const formError = () => page.$eval('#t-error', e => e.textContent).catch(() => '');
  const save = async () => {
    await page.click('#t-submit');
    await page.waitForFunction(() => !document.getElementById('trade-dialog').open || (document.getElementById('t-error').textContent || '') !== '', null, { timeout: 5000 });
  };
  const row = (container, n) => '#' + container + ' .ln-line:nth-child(' + n + ') ';
  const balSats = (id) => page.evaluate((id) => {
    const st = peekState();
    return btcToSatsText(exactToStringTrim(lightningBalanceAt(st.trades, id, null), 11));
  }, id);

  // --- One channel of 1,000,000 sats from two accounts ---
  // Neither Spending (700,000) nor Savings (500,000) could fund it alone.
  await go('/account/spend');
  // Pasting the transaction's amount fills the accounts: the one you are on
  // first (it pays the fee by default), then the next ones.
  await page.evaluate(() => openChannelForm('spend', { action: 'open' }));
  await setv('ln-date', '01/02/2026');
  await page.fill('#ln-chainfee', '1500');
  await page.fill('#ln-total', '1300000');
  const filled = () => page.$$eval('#ln-lines .ln-line', rs => rs.map(r => [r.querySelector('.ln-line-acc').value, r.querySelector('.ln-line-amt').value, r.querySelector('.ln-line-fee').value]));
  assert.deepEqual(await filled(), [['spend', '698500', '1500'], ['save', '500000', ''], ['kids', '101500', '']]);
  assert.equal(await page.textContent('#ln-preview'), 'Matches the transaction. 1,301,500 sats leave on-chain, 1,300,000 sats arrive in Lightning. Leaving: Spending 700,000 sats · Savings 500,000 sats · Kids 101,500 sats.',
    'the check line works the totals out');
  assert.match(await page.$eval('#ln-fee-mode', e => e.options[0].textContent), /^Spending \(the account you are on\)/);
  // A typed amount stays; the lines after it take the rest.
  await page.fill(row('ln-lines', 1) + '.ln-line-amt', '600000');
  assert.deepEqual(await filled(), [['spend', '600000', '1500'], ['save', '500000', ''], ['kids', '200000', '']]);
  // More than all accounts hold: the save is refused with what is missing.
  await page.fill('#ln-total', '1800000');
  assert.match(await page.textContent('#ln-preview'), /still need an account/);
  await page.fill('#ln-txid', TX3);
  await save();
  assert.match(await formError(), /have no account yet/);
  assert.equal((await stored()).trades.some(t => t.channel), false, 'nothing saved');
  await page.evaluate(() => closeDialog('trade-dialog'));

  // Typing each account's part (no amount pasted), fee split by the parts.
  await page.evaluate(() => openChannelForm('spend', { action: 'open' }));
  await page.fill(row('ln-lines', 1) + '.ln-line-amt', '600000');
  await page.click('#ln-add-line');
  assert.equal(await page.inputValue(row('ln-lines', 2) + '.ln-line-acc'), 'save', 'the next line offers the next account');
  await page.fill(row('ln-lines', 2) + '.ln-line-amt', '400000');
  await page.fill('#ln-chainfee', '1500');
  assert.deepEqual(await page.$$eval('#ln-lines .ln-line-fee', s => s.map(x => [x.value, x.readOnly])), [['1500', true], ['', true]], 'by default the account you are on pays the fee');
  await page.selectOption('#ln-fee-mode', 'share');
  assert.deepEqual(await page.$$eval('#ln-lines .ln-line-fee', s => s.map(x => [x.value, x.readOnly])), [['900', true], ['600', true]], 'the fee splits by the parts');
  await page.fill('#ln-peer', 'ACINQ');
  await page.fill('#ln-node', 'Home');
  await page.fill('#ln-txid', TX);
  await setv('ln-date', '01/02/2026');
  assert.match(await page.textContent('#ln-preview'), /Channel 1,000,000 sats from your side\. Leaving on-chain: Spending 600,900 sats · Savings 400,600 sats/);
  await save();
  assert.equal(await formError(), '');
  let st = await stored();
  const WS = st.accounts.find(a => a.lightning && a.lightning.parentId === 'spend');
  const WV = st.accounts.find(a => a.lightning && a.lightning.parentId === 'save');
  assert.ok(WS && WV, 'each funding account gets its own wallet');
  assert.equal(WV.name, 'Savings Lightning');
  const CH = WS.lightning.channels[0].id;
  assert.equal(WS.lightning.channels[0].node, 'Home');
  assert.equal(await balSats(WS.id), '600000');
  assert.equal(await balSats(WV.id), '400000');

  // --- Savings sees the channel and only its own share ---
  await go('/account/save');
  await page.waitForSelector('[data-lightning-of="save"]');
  assert.match(await page.textContent('[data-ln-split]'), /Lightning.*400,000 sats/, 'the Savings figures count its share only');
  await go('/account/' + WV.id);
  await page.waitForSelector('[data-ln-channel="' + CH + '"]');
  assert.match(await page.textContent('[data-ln-channel="' + CH + '"]'), /Capacity 1,000,000 sats/);
  assert.match(await page.textContent('[data-ln-share="' + WV.id + '"]'), /share 400,000 sats · with Spending 600,000 sats/);

  // --- A payment beyond Savings' share is refused ---
  await page.evaluate((w) => openPrefillTrade(w, true, 'expense'), WV.id);
  await page.fill('#t-qty', '400000.001');
  await setv('t-date', '05/02/2026');
  await save();
  assert.match(await formError(), /Not enough in Savings Lightning/);
  await page.fill('#t-qty', '1000');
  await save();
  assert.equal(await formError(), '');

  // --- Kids add to the channel: a splice from Savings' view, funded by Kids ---
  await go('/account/save');
  await page.evaluate((ch) => openChannelForm('save', { action: 'splice', channelId: ch }), CH);
  await page.selectOption(row('ln-sp-lines', 1) + '.ln-line-acc', 'kids');
  await page.fill(row('ln-sp-lines', 1) + '.ln-line-amt', '100000');
  await page.fill('#ln-sp-fee', '300');
  await setv('ln-date', '01/03/2026');
  await save();
  assert.equal(await formError(), '');
  st = await stored();
  const WK = st.accounts.find(a => a.lightning && a.lightning.parentId === 'kids');
  assert.ok(WK, 'the kids part lands in a wallet of their own');
  // Kids only backs the channel: one line, no wallet card, no home chip.
  await go('/account/kids');
  await page.waitForSelector('[data-ln-backing="' + WK.id + '"]');
  assert.equal(await page.textContent('[data-ln-backing="' + WK.id + '"]'), '100,000 sats backing Spending’s channel with ACINQ.');
  assert.equal(await page.$$eval('[data-ln-wallet]', els => els.length), 0, 'no wallet card for a quiet share');
  assert.match(await page.textContent('[data-ln-split]'), /Lightning.*100,000 sats/, 'its sats still count for Kids');
  assert.equal(await page.$$eval('button[aria-label^="Record routing income"]', b => b.length), 0);
  await go('/');
  assert.doesNotMatch(await page.textContent('#accounts .account-card[data-account="kids"]'), /Lightning ·/);
  assert.match(await page.textContent('#accounts .account-card[data-account="save"]'), /Lightning · 1/, 'Savings spent from its share: its wallet shows');
  await go('/account/' + WS.id);
  await page.waitForSelector('[data-ln-share="' + WS.id + '"]');
  assert.match(await page.textContent('[data-ln-share="' + WS.id + '"]'), /share 600,000 sats · with Savings 400,000 sats · backed by Kids 100,000 sats/);
  assert.equal(await balSats(WK.id), '100000');

  // --- Close: split by share, each part back to its own account ---
  await go('/account/' + WS.id);
  await page.waitForSelector('[data-ln-channel="' + CH + '"]');
  await page.click('button[aria-label="Close ACINQ"]');
  assert.equal(await page.inputValue('#ln-cl-leaves'), '1099000', 'every owner holds only this channel: all of it leaves');
  assert.equal(await page.$$eval('#ln-cl-lines .ln-line', r => r.length), 3);
  await page.fill('#ln-cl-arrives', '1098000');
  await setv('ln-date', '01/04/2026');
  const split = await page.$$eval('#ln-cl-lines .ln-line', rs => rs.map(r => [r.getAttribute('data-wallet'), r.querySelector('.ln-line-leaves').value, r.querySelector('.ln-line-arrives').value, r.querySelector('.ln-line-dest').value]));
  assert.deepEqual(split, [[WS.id, '600000', '599400', 'spend'], [WV.id, '399000', '398600', 'save'], [WK.id, '100000', '100000', 'kids']],
    'Kids only backs the channel: it gets back what it put in, the shares in use carry the cost');
  await save();
  assert.equal(await formError(), '');
  st = await stored();
  for (const id of [WS.id, WV.id, WK.id]) assert.equal(await balSats(id), '0', 'every share left Lightning');
  assert.equal(st.trades.filter(t => t.channel && t.channel.action === 'close').length, 3);
  // Editing the close (shared: the rows come back as saved).
  const closeRec = st.trades.find(t => t.channel && t.channel.action === 'close' && t.channel.walletId === WV.id);
  await go('/account/' + WV.id);
  await page.click('[data-trade="' + closeRec.id + '"] .trade-title'); // a phone card opens first
  await page.click('[data-edit="' + closeRec.id + '"]');
  assert.match(await page.textContent('#trade-dialog-title'), /Edit channel close/);
  assert.equal(await page.inputValue('[data-wallet="' + WV.id + '"] .ln-line-arrives'), '398600');
  await page.fill('[data-wallet="' + WV.id + '"] .ln-line-arrives', '398000');
  await page.dispatchEvent('[data-wallet="' + WV.id + '"] .ln-line-arrives', 'input');
  assert.equal(await page.inputValue('#ln-cl-arrives'), '1097400', 'the total follows the edited rows');
  await save();
  assert.equal(await formError(), '');

  // --- Routing income of the Home node, split by share ---
  await go('/account/spend');
  await page.evaluate(() => {
    // A second Home channel, Spending's alone, still open.
    const s = loadState();
    const r = lightningOpenChannel(s, { parentId: 'spend', funder: 'self', date: '2026-04-02', fundingTxid: 'ef'.repeat(32), node: 'Home', lines: [{ accountId: 'spend', amountSats: '50000' }] });
    if (r.error) throw new Error(r.error);
    const r2 = lightningOpenChannel(s, { parentId: 'save', funder: 'self', date: '2026-04-02', fundingTxid: '12'.repeat(32), node: 'Home', lines: [{ accountId: 'save', amountSats: '30000' }] });
    if (r2.error) throw new Error(r2.error);
    saveState(s);
  });
  await go('/account/spend');
  await page.click('button[aria-label^="Record routing income"]');
  assert.equal(await page.inputValue('#ln-nd-node'), 'Home');
  await setv('ln-date', '30/04/2026');
  await page.fill('#ln-nd-total', '800');
  await page.dispatchEvent('#ln-nd-total', 'input');
  const nodeSplit = await page.$$eval('#ln-nd-lines .ln-line', rs => rs.map(r => [r.getAttribute('data-wallet'), r.querySelector('.ln-line-amt').value]));
  assert.deepEqual(nodeSplit, [[WS.id, '500'], [WV.id, '300']], 'by share on the date: 50,000 / 30,000');
  await save();
  assert.equal(await formError(), '');
  st = await stored();
  const routing = st.trades.filter(t => t.lnGroup);
  assert.deepEqual(routing.map(t => [t.type, t.accountId, t.qty]), [['income', WS.id, 0.000005], ['income', WV.id, 0.000003]]);
  // Edit the entry through one share's record card: manual split.
  await go('/account/' + WV.id);
  await page.click('[data-trade="' + routing[1].id + '"] .trade-title');
  await page.click('[data-edit="' + routing[1].id + '"]');
  assert.match(await page.textContent('#trade-dialog-title'), /Edit routing entry/);
  assert.equal(await page.inputValue('[data-wallet="' + WV.id + '"] .ln-line-amt'), '300');
  await page.fill('[data-wallet="' + WV.id + '"] .ln-line-amt', '250');
  await page.dispatchEvent('[data-wallet="' + WV.id + '"] .ln-line-amt', 'input');
  assert.equal(await page.inputValue('#ln-nd-total'), '750');
  await save();
  assert.equal(await formError(), '');
  st = await stored();
  assert.deepEqual(st.trades.filter(t => t.lnGroup).map(t => t.qty), [0.000005, 0.0000025]);
  // Deleting one share's record deletes the whole entry.
  await page.evaluate(() => { window.confirmAction = () => Promise.resolve(true); });
  await page.evaluate((id) => deleteTrade(id), st.trades.find(t => t.lnGroup).id);
  await page.waitForFunction(() => !JSON.parse(localStorage.getItem('inoculens.v2')).trades.some(t => t.lnGroup));

  // --- A wallet of one account funded from another, moved home ---
  await page.evaluate(() => {
    const s = loadState();
    const node = lightningCreateWallet(s, 'spend', 'Node', false);
    const r = lightningOpenChannel(s, { parentId: 'spend', funder: 'self', date: '2026-05-01', fundingTxid: '34'.repeat(32), peer: 'LSP', lines: [{ accountId: 'kids', walletId: node.id, amountSats: '50000' }] });
    if (r.error) throw new Error(r.error);
    saveState(s);
  });
  st = await stored();
  const nodeW = st.accounts.find(a => a.name === 'Node');
  await go('/account/' + nodeW.id);
  await page.waitForSelector('[data-ln-channels]');
  await page.click('button[aria-label="Edit the open of LSP"]');
  assert.equal(await page.inputValue(row('ln-lines', 1) + '.ln-line-acc'), 'kids');
  assert.equal(await page.inputValue(row('ln-lines', 1) + '.ln-line-wallet'), nodeW.id, 'the old pairing loads as it is');
  await page.selectOption(row('ln-lines', 1) + '.ln-line-wallet', WK.id);
  await save();
  assert.equal(await formError(), '');
  st = await stored();
  assert.equal(st.accounts.some(a => a.id === nodeW.id), false, 'the emptied wallet went');
  assert.ok(st.accounts.find(a => a.id === WK.id).lightning.channels.some(c => c.peer === 'LSP'), 'the channel moved with the share');
  assert.equal(await balSats(WK.id), '50000');
  await page.waitForFunction((id) => location.pathname !== '/account/' + id, nodeW.id);
  assert.equal(new URL(page.url()).pathname, '/account/spend', 'the view leaves the removed wallet for its account');

  // --- A shared channel's owner cannot be deleted alone ---
  await page.evaluate(() => deleteAccount('save'));
  assert.ok((await stored()).accounts.some(a => a.id === 'save'), 'Savings shares channels with other accounts');

  assert.deepEqual(errors, []);
  console.log('browser-lightning-shared: OK');
  await browser.close();
  server.close();
})().catch(async (e) => {
  console.error(e);
  process.exit(1);
});
