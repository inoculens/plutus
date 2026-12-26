#!/usr/bin/env node
'use strict';
// Lightning in a real browser: open a channel from an on-chain BTC account
// (the wallet is created), refuse a second open on the same id, pay in
// msat inside the wallet (typed in sats), splice in, force-close with an
// unlock date (pending funds), edit the close through its record, then
// check home folding and the delete cascade. Network blocked; all figures
// invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-lightning');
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
const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo' },
  accounts: [{ id: 'btc', name: 'Hot wallet', ticker: 'BTC', kind: 'crypto' }, { id: 'cold', name: 'Cold storage', ticker: 'BTC', kind: 'crypto' }, { id: 'eth', name: 'Ether', ticker: 'ETH', kind: 'crypto' }],
  trades: [{ id: 'b1', type: 'buy', accountId: 'btc', symbol: 'BTC', qty: 0.5, total: 30000, currency: 'EUR', date: '2026-01-05', fee: 0, feeCurrency: 'EUR', fxLock: lock, execLock: { price: 60000, vs: 'EUR', source: 'manual' } }],
  priceOverrides: { BTC: 80000 }
});
const TX = 'ab'.repeat(32);

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-lightning');
  const page = await browser.newPage({ viewport: { width: 1100, height: 1400 } });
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
  // Typed fields go through the app's own input events; date fields take
  // their DD/MM/YYYY text directly (the record-form tests do the same).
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
  const nativeVal = (id) => page.evaluate((id) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').get.call(document.getElementById(id)), id);

  // --- Open from the on-chain account: the type exists only there ---
  await go('/account/btc');
  await page.evaluate(() => openPrefillTrade('btc', true));
  assert.ok((await page.$$eval('#t-side option', os => os.map(o => o.value))).includes('channel'), 'on-chain BTC accounts offer the channel record');
  await page.selectOption('#t-side', 'channel');
  assert.equal(await page.$eval('#t-channel', el => el.hidden), false);
  assert.equal(await page.$eval('#t-qty-row', el => getComputedStyle(el).display), 'none', 'the regular fields give way to the channel panel');
  await page.fill('#ln-lines .ln-line-amt', '1000000');
  await page.fill('#ln-chainfee', '1500');
  await page.fill('#ln-peer', 'ACINQ');
  await page.fill('#ln-txid', TX);
  await page.fill('#ln-vout', '1');
  await setv('ln-date', '01/02/2026');
  assert.match(await page.textContent('#ln-preview'), /1,001,500 sats leave on-chain, 1,000,000 sats arrive in Lightning/);
  await save();
  assert.equal(await formError(), '');
  let st = await stored();
  const wallet = st.accounts.find(a => a.lightning);
  assert.ok(wallet, 'the first open creates the wallet');
  assert.equal(wallet.lightning.parentId, 'btc');
  assert.equal(wallet.lightning.channels[0].fundingVout, 1);
  const W = wallet.id;
  const open = st.trades.find(t => t.channel && t.channel.action === 'open');
  assert.deepEqual([open.type, open.accountId, open.qty, open.networkFee, open.outputs[0].toAccountId], ['transfer', 'btc', 0.010015, 0.000015, W]);

  // --- The same channel id twice is refused ---
  await page.click('button[aria-label="Open a Lightning channel from Hot wallet"]');
  await page.fill('#ln-lines .ln-line-amt', '1000');
  await page.fill('#ln-txid', TX);
  await page.fill('#ln-vout', '1');
  await save();
  assert.match(await formError(), /already used by a channel in Lightning/);
  assert.equal((await stored()).trades.length, st.trades.length, 'nothing saved');
  await page.evaluate(() => closeDialog('trade-dialog'));

  // --- The Lightning section on the on-chain account ---
  await go('/account/btc');
  await page.waitForSelector('[data-lightning-of="btc"]');
  const split = await page.textContent('[data-ln-split]');
  assert.match(split, /On-chain.*0\.48998500 BTC/);
  assert.match(split, /Lightning.*1,000,000 sats/);
  assert.match(await page.textContent('[data-ln-wallet="' + W + '"]'), /1 channel open/);

  // --- A payment inside the wallet, typed in sats with msat ---
  await go('/account/' + W);
  await page.waitForSelector('[data-ln-channels]');
  assert.match(await page.textContent('.detail-stats'), /Balance \(sats\)/);
  await page.evaluate((w) => openPrefillTrade(w, true, 'expense'), W);
  assert.match(await page.textContent('#t-qty-label'), /\(sats\)/);
  assert.ok((await page.$$eval('#t-side option', os => os.map(o => o.value))).indexOf('channel') === -1, 'wallets do not open channels themselves');
  await page.fill('#t-qty', '1234.5678');
  await setv('t-date', '10/02/2026');
  await save();
  assert.match(await formError(), /at most 3 decimals of a sat/);
  await page.fill('#t-qty', '1234.567');
  await save();
  assert.equal(await formError(), '');
  st = await stored();
  assert.equal(st.trades[st.trades.length - 1].qty, 0.00001234567, 'stored exactly in BTC');
  // Editing shows the amount back in sats.
  await page.evaluate((id) => openEditTrade(id), st.trades[st.trades.length - 1].id);
  assert.equal(await nativeVal('t-qty'), '1234.567');
  // The account picker tells the wallet apart from its on-chain parent,
  // even under the same name.
  const walletName = st.accounts.find(a => a.id === W).name;
  const opts = await page.$$eval('#t-account option', os => os.map(o => [o.value, o.textContent]));
  assert.equal(opts.find(o => o[0] === W)[1], walletName + ' · BTC (Lightning)');
  assert.equal(opts.find(o => o[0] === 'btc')[1], 'Hot wallet · BTC');
  // A payment hash on it has no explorer: copy only.
  await setv('t-txid', 'cd'.repeat(32));
  await save();
  assert.equal(await formError(), '');
  await go('/account/' + W);
  const payId = st.trades[st.trades.length - 1].id;
  const payTx = '[data-trade="' + payId + '"] .tx-row';
  await page.waitForSelector(payTx);
  assert.equal(await page.$$eval(payTx + ' a.tx-link', as => as.length), 0, 'no mempool link for a Lightning payment');
  assert.equal(await page.$$eval(payTx + ' .tx-copy', bs => bs.length), 1, 'the copy button stays');
  // The channel open is on-chain: it keeps its mempool link.
  await go('/account/btc');
  await page.waitForSelector('[data-trade="' + open.id + '"] .tx-row');
  assert.match(await page.$eval('[data-trade="' + open.id + '"] .tx-row a.tx-link', a => a.href), /mempool\.space\/tx\/(ab){32}/);
  await go('/account/' + W);
  await page.waitForSelector('[data-ln-channels]');
  // Sats typed as ".5" are half a sat, never half a bitcoin; other
  // spellings are not numbers.
  await page.evaluate((w) => openPrefillTrade(w, true, 'expense'), W);
  await page.fill('#t-qty', '.5');
  assert.equal(await page.evaluate(() => document.getElementById('t-qty').value), '0.000000005');
  await page.fill('#t-qty', '1e3');
  assert.equal(await page.evaluate(() => document.getElementById('t-qty').value), 'NaN');
  await page.evaluate(() => closeDialog('trade-dialog'));
  // A payment one msat larger than the balance is refused.
  await page.evaluate((w) => openPrefillTrade(w, true, 'expense'), W);
  await page.fill('#t-qty', '998765.434');
  await setv('t-date', '11/02/2026');
  await save();
  assert.match(await formError(), /Not enough in Lightning/);
  await page.evaluate(() => closeDialog('trade-dialog'));

  // --- Splice in from the same account (card button) ---
  st = await stored();
  st.trades.push({ id: 'c1', type: 'buy', accountId: 'cold', symbol: 'BTC', qty: 0.1, total: 6000, currency: 'EUR', date: '2026-01-06', fee: 0, feeCurrency: 'EUR', fxLock: lock });
  await page.evaluate((s) => localStorage.setItem('inoculens.v2', JSON.stringify(s)), st);
  await go('/account/' + W);
  await page.click('button[aria-label="Splice ACINQ"]');
  assert.equal(await page.inputValue('#ln-sp-lines .ln-line-acc'), 'btc', 'the splice starts on the wallet’s own account');
  await page.fill('#ln-sp-lines .ln-line-amt', '250000');
  await page.fill('#ln-sp-fee', '400');
  await setv('ln-date', '01/03/2026');
  await save();
  assert.equal(await formError(), '');

  // --- Force close into cold storage, funds locked until a date ---
  await page.click('button[aria-label="Close ACINQ"]');
  assert.equal(await page.inputValue('#ln-cl-leaves'), '1248765.433', 'the only open channel prefills the whole wallet');
  await page.selectOption('#ln-cl-kind', 'force');
  await setv('ln-cl-avail', '31/12/2099');
  await page.selectOption('#ln-cl-dest', 'cold');
  await page.fill('#ln-cl-arrives', '1247000');
  assert.equal(await page.inputValue('#ln-cl-cost'), '1765.433');
  await setv('ln-date', '25/11/2026');
  await save();
  assert.equal(await formError(), '');
  st = await stored();
  const close = st.trades.find(t => t.channel && t.channel.action === 'close');
  assert.deepEqual([close.accountId, close.outputs[0].toAccountId], [W, 'cold']);
  assert.equal(st.accounts.find(a => a.id === W).lightning.channels[0].close.availableAt, '2099-12-31');
  await go('/account/' + W);
  assert.match(await page.textContent('[data-ln-channel]'), /Closing/);
  await go('/account/cold');
  assert.match(await page.textContent('[data-ln-locked]'), /1,247,000 sats .* unlock on 31\/12\/2099/, 'the receiving account shows the locked funds');

  // --- Edit the close through its record ---
  await go('/account/' + W);
  await page.click('[data-edit="' + close.id + '"]');
  assert.match(await page.textContent('#trade-dialog-title'), /Edit channel close/);
  assert.equal(await page.inputValue('#ln-cl-arrives'), '1247000');
  await page.fill('#ln-cl-arrives', '1246000');
  await save();
  assert.equal(await formError(), '');
  st = await stored();
  assert.equal(st.trades.filter(t => t.channel && t.channel.action === 'close').length, 1, 'an edit replaces the close');
  assert.equal(st.trades.find(t => t.channel && t.channel.action === 'close').networkFee, 0.00002765433);

  // --- On-chain BTC keeps its 8 decimals, swaps included ---
  await page.evaluate(() => openPrefillTrade('btc', true, 'swap'));
  await setv('t-toaccount', 'eth');
  await page.fill('#t-qty', '0.000000011');
  await page.fill('#t-toqty', '1');
  await page.fill('#t-total', '1');
  await setv('t-date', '02/02/2026');
  await save();
  assert.match(await formError(), /BTC allows at most 8 decimals/);
  await page.evaluate(() => closeDialog('trade-dialog'));

  // --- Back climbs to the on-chain account ---
  await page.click('#acct-back');
  await page.waitForFunction(() => location.pathname === '/account/btc');

  // --- Home: the wallet folds into its account ---
  await go('/');
  const cards = await page.$$eval('#accounts .account-card', els => els.map(e => e.getAttribute('data-account')));
  assert.deepEqual(cards.sort(), ['btc', 'cold', 'eth'], 'wallets never get a home card');
  assert.match(await page.textContent('#accounts .account-card[data-account="btc"]'), /Lightning · 1/);

  // --- Archived wallets: no way to start a new record, one line instead; the
  // records stay, and Restore brings the buttons back ---
  const arch = await page.evaluate(() => {
    const st = loadState();
    const fxLock = { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false };
    const used = lightningCreateWallet(st, 'btc', 'Used wallet', true), empty = lightningCreateWallet(st, 'btc', 'Empty wallet', true);
    const move = (id, date, from, to) => ({ id, type: 'transfer', symbol: 'BTC', qty: 0.001, networkFee: 0, total: 0, currency: 'EUR', fee: 0, feeCurrency: 'EUR', note: '', date, accountId: from, outputs: [{ toAccountId: to, qty: 0.001 }], fxLock, createdAt: '2026-01-01T00:00:00.000Z' });
    st.trades.push(move('ain', '2026-01-10', 'btc', used.id), move('aout', '2026-01-11', used.id, 'btc'));
    // One that still has a debt, a pending reward and a ledger keeps their panels.
    const full = lightningCreateWallet(st, 'btc', 'Full wallet', true);
    const rep = (id) => ({ id, amount: 0.001, reportedAt: '2026-01-12T10:00:00.000Z', enteredAt: '2026-01-12T10:00:00.000Z' });
    full.debtPositions = [{ id: 'fd', name: 'Old debt', createdAt: '2026-01-12T10:00:00.000Z', collateral: [], balanceSnapshots: [rep('fs')] }];
    full.stakeRewards = [{ id: 'fr', name: 'Old reward', assetKind: 'crypto', assetTicker: 'BTC', createdAt: '2026-01-12T10:00:00.000Z', balanceSnapshots: [rep('rs')] },
      { id: 'fl', name: 'Old loan', assetKind: 'crypto', assetTicker: 'BTC', createdAt: '2026-01-12T10:00:00.000Z', lent: true, pledge: [{ accountId: full.id, quantity: 0.002 }], balanceSnapshots: [Object.assign(rep('ls'), { total: 0.003, pledged: 0.002 })] }];
    st.trades.push(move('fin', '2026-01-10', 'btc', full.id), { id: 'fx', type: 'expense', symbol: 'BTC', qty: 0.001, total: 0, currency: 'EUR', fee: 0, feeCurrency: 'EUR', note: '', date: '2026-01-11', accountId: full.id, ledger: '6000', ledgerLabel: 'Coffee', fxLock, createdAt: '2026-01-01T00:00:00.000Z' });
    for (const w of [used, empty, full]) { const r = lightningArchiveWallet(st, w.id, '2026-01-20'); if (r.error) throw new Error(r.error); }
    saveState(st);
    return { used: used.id, empty: empty.id, full: full.id };
  });
  const entry = () => page.evaluate(() => {
    const seen = (q) => Array.from(document.querySelectorAll(q)).filter(e => e.getClientRects().length).map(e => e.textContent.trim());
    return { add: seen('#account-detail button').filter(t => t.startsWith('+ ')).join(), panels: seen('.debt-positions-details > summary').length, dock: seen('#fab-trade').length, note: seen('.archived-note'), cards: seen('.trade-block').length };
  });
  const line = ['Archived. Restore it to add new records.'];
  for (const width of [1100, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await go('/account/' + arch.used);
    assert.deepEqual(await entry(), { add: '', panels: 0, dock: 0, note: line, cards: 2 }, 'archived, with records, ' + width);
    await go('/account/' + arch.empty);
    assert.deepEqual(await entry(), { add: '', panels: 0, dock: 0, note: line, cards: 0 }, 'archived, empty, ' + width);
    await go('/account/' + arch.full);
    assert.deepEqual(await entry(), { add: '', panels: 2, dock: 0, note: line, cards: 2 }, 'archived, with a debt, a reward and a ledger, ' + width);
    assert.match(await page.textContent('.ledgers-head'), /^Ledgers$/, 'the ledgers stay, without + Ledger');
    await go('/account/btc');
    assert.deepEqual((await entry()).note, [], 'other accounts are untouched');
    assert.match((await entry()).add, width > 1023 ? /\+ Add,\+ Position.*\+ Ledger.*\+ Record/ : /\+ Add,\+ Position.*\+ Ledger/, 'and keep their buttons, ' + width);
    assert.equal((await entry()).dock, width > 1023 ? 0 : 1);
  }
  // A copy of an old record is still refused once its date is past the archive.
  await go('/account/' + arch.used);
  const before = (await stored()).trades.length;
  await page.evaluate(() => openDuplicateTrade('ain'));
  await setv('t-date', '2026-01-25');
  await save();
  assert.equal(await formError(), 'Used wallet has a record on 25/01/2026, after it was archived on 20/01/2026. Restore the wallet to add newer records.');
  assert.equal((await stored()).trades.length, before);
  await page.evaluate(() => closeDialog('trade-dialog'));
  // Claims, repayments and write-offs write records too: the same refusal, and
  // neither the record nor the entry's own balance is touched.
  await go('/account/' + arch.full);
  await page.evaluate(() => document.querySelectorAll('.debt-positions-details').forEach(d => { d.open = true; }));
  const untouched = await page.evaluate(() => localStorage.getItem('inoculens.v2'));
  for (const [button, form] of [['Claim Old reward', 'stake-claim'], ['Record a repayment of Old loan', 'lending-settle'], ['Write off Old loan', 'lending-settle']]) {
    await page.click('button[aria-label="' + button + '"]');
    await page.click('#' + form + '-save');
    await page.waitForFunction((f) => document.getElementById(f + '-error').textContent.includes('after it was archived on 20/01/2026. Restore the wallet'), form);
    assert.equal(await page.evaluate(() => localStorage.getItem('inoculens.v2')), untouched, button + ': nothing is stored');
    await page.evaluate((f) => closeDialog(f + '-dialog'), form);
  }
  // Paid into the on-chain account instead, half of it goes through; the rest
  // lands in the wallet once it is restored.
  const claims = (id) => page.evaluate((id) => loadState().trades.filter(t => t.accountId === id && t.type === 'income').length, id);
  const claim = async (into, amount) => {
    await page.evaluate(() => document.querySelectorAll('.debt-positions-details').forEach(d => { d.open = true; }));
    await page.click('button[aria-label="Claim Old reward"]');
    await page.selectOption('#stake-claim-target', into);
    await page.fill('#stake-claim-amount', amount);
    await page.click('#stake-claim-save');
    await page.waitForFunction(() => !document.getElementById('stake-claim-dialog').open);
  };
  const paid = await claims('btc');
  await claim('btc', '0.0005');
  assert.deepEqual([await claims('btc'), await claims(arch.full)], [paid + 1, 0]);
  await page.click('button[aria-label="Restore Full wallet"]');
  await claim(arch.full, '0.0005');
  assert.deepEqual([await claims('btc'), await claims(arch.full)], [paid + 1, 1]);

  // The same on a wallet whose channels are all closed: nothing dated after
  // the last close, but the on-chain account can take the claim.
  const shut = await page.evaluate(() => {
    const st = loadState();
    const must = (r) => { if (r.error) throw new Error(r.error); return r; };
    // An account of its own: from Hot wallet it would join a wallet still in use.
    st.accounts.push({ id: 'spare', name: 'Spare', ticker: 'BTC', kind: 'crypto', createdAt: '2026-01-01T00:00:00.000Z' });
    st.trades.push({ id: 'sp', type: 'buy', accountId: 'spare', symbol: 'BTC', qty: 0.01, total: 600, currency: 'EUR', date: '2026-01-05', fee: 0, feeCurrency: 'EUR', note: '', fxLock: { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false }, createdAt: '2026-01-01T00:00:00.000Z' });
    const o = must(lightningOpenChannel(st, { parentId: 'spare', funder: 'self', date: '2026-01-12', amountSats: '100000', onchainFeeSats: '0', fundingTxid: '9'.repeat(64), fundingVout: '0', peer: 'Shut peer' }));
    must(lightningCloseChannel(st, { channelId: o.channelId, date: '2026-01-20', kind: 'coop', by: 'self', leavesSats: '100000', arrivesSats: '99000', destId: 'spare' }));
    const w = accountById(st, o.walletId), at = '2026-01-15T10:00:00.000Z';
    const rep = (id, more) => Object.assign({ id, amount: 0.001, reportedAt: at, enteredAt: at }, more);
    w.stakeRewards = [{ id: 'sr', name: 'Old reward', assetKind: 'crypto', assetTicker: 'BTC', createdAt: at, balanceSnapshots: [rep('s1')] },
      { id: 'sl', name: 'Old loan', assetKind: 'crypto', assetTicker: 'BTC', createdAt: at, lent: true, pledge: [{ accountId: w.id, quantity: 0.002 }], balanceSnapshots: [rep('s2', { total: 0.003, pledged: 0.002 })] }];
    saveState(st);
    return { id: w.id, status: lightningWalletStatus(w, null, st) };
  });
  assert.equal(shut.status, 'closed');
  await go('/account/' + shut.id);
  await page.evaluate(() => document.querySelectorAll('.debt-positions-details').forEach(d => { d.open = true; }));
  const asItWas = await page.evaluate(() => localStorage.getItem('inoculens.v2'));
  for (const [button, form] of [['Claim Old reward', 'stake-claim'], ['Record a repayment of Old loan', 'lending-settle'], ['Write off Old loan', 'lending-settle']]) {
    await page.click('button[aria-label="' + button + '"]');
    await page.click('#' + form + '-save');
    await page.waitForFunction((f) => document.getElementById(f + '-error').textContent.includes('after its last channel closed'), form);
    assert.equal(await page.evaluate(() => localStorage.getItem('inoculens.v2')), asItWas, button + ' on a closed wallet: nothing is stored');
    await page.evaluate((f) => closeDialog(f + '-dialog'), form);
  }
  await claim('btc', '0.0005');
  assert.deepEqual([await claims('btc'), await claims(shut.id)], [paid + 2, 0]);
  // Out of the way of the deletion checks below.
  await page.evaluate((id) => {
    const st = loadState();
    st.accounts = st.accounts.filter(a => a.id !== id && a.id !== 'spare');
    st.trades = st.trades.filter(t => ![id, 'spare'].some(x => transferInvolvesAccount(t, x)));
    saveState(st);
  }, shut.id);
  await go('/account/' + arch.used);
  await page.click('button[aria-label="Restore Used wallet"]');
  assert.deepEqual(await entry(), { add: '+ Add,+ Position,+ Ledger', panels: 2, dock: 1, note: [], cards: 2 }, 'restored: the buttons are back at once');
  await page.setViewportSize({ width: 1100, height: 1400 });
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.t-add')).some(e => e.getClientRects().length));
  // A debt protects its account from deletion: this one is settled.
  await page.evaluate((id) => { const st = loadState(); const w = accountById(st, id); delete w.debtPositions; delete w.stakeRewards; saveState(st); }, arch.full);

  // --- Deleting the account takes its wallet and channel records ---
  await page.evaluate(() => { window.confirmAction = () => Promise.resolve(true); });
  // Cold storage holds the channel's close: it cannot go alone.
  await page.evaluate(() => deleteAccount('cold'));
  assert.ok((await stored()).accounts.some(a => a.id === 'cold'), 'the close destination is protected');
  await page.evaluate(() => deleteAccount('btc'));
  await page.waitForFunction(() => !JSON.parse(localStorage.getItem('inoculens.v2')).accounts.some(a => a.id === 'btc'));
  st = await stored();
  assert.equal(st.accounts.some(a => a.lightning), false);
  assert.equal(st.trades.some(t => t.channel), false);
  // With the wallet gone, cold storage is an ordinary account again.
  await page.evaluate(() => deleteAccount('cold'));
  await page.waitForFunction(() => !JSON.parse(localStorage.getItem('inoculens.v2')).accounts.some(a => a.id === 'cold'));

  assert.deepEqual(errors, []);
  console.log('browser-lightning: OK');
  await browser.close();
  server.close();
})().catch(async (e) => {
  console.error(e);
  process.exit(1);
});
