#!/usr/bin/env node
'use strict';
// Phones: every control answers a thumb. Measured the way a finger meets the
// page: from the middle of each visible control outwards, for as long as the
// page still hits that control, so an invisible tap area counts and one that a
// neighbour covers does not. All screens and settings tabs, with debts, pending
// income, a lending and Lightning channels, and the dialogs they open, at
// 390px and 320px. Network blocked; all figures are invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-touch-targets');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/' || p.indexOf('/account') === 0) p = '/index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
  res.end(fs.readFileSync(f));
});

const at = '2025-01-01T00:00:00.000Z';
const lock = { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false };
const rec = (o) => Object.assign({ total: 0, currency: 'EUR', fee: 0, feeCurrency: 'EUR', note: '', fxLock: lock, createdAt: at }, o);
const acc = (id, name, ticker, kind, more) => Object.assign({ id, name, ticker, kind, createdAt: at }, more);
const snap = (id, amount, day, more) => Object.assign({ id, amount, reportedAt: day + 'T10:00:00.000Z', enteredAt: day + 'T10:00:00.000Z' }, more);
const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo', dateFormat: 'YYYY-MM-DD' },
  accounts: [acc('btc', 'BTC main', 'BTC', 'crypto'), acc('cold', 'Cold storage with a long name', 'BTC', 'crypto'), acc('kids', 'Kids savings', 'BTC', 'crypto'), acc('cash', 'Bank', 'EUR', 'cash'),
    acc('eth', 'ETH staking wallet', 'ETH', 'crypto', {
      debtPositions: [{ id: 'd1', name: 'Aave variable borrow position', createdAt: at, collateral: [{ accountId: 'btc', quantity: 0.1 }],
        balanceSnapshots: [snap('ds1', 1, '2025-05-01'), snap('ds2', 1.123456789012, '2025-06-01', { note: 'After the rate went up' })] }],
      stakeRewards: [
        { id: 'r1', name: 'Validator rewards', assetKind: 'crypto', assetTicker: 'ETH', createdAt: at, balanceSnapshots: [snap('rs1', 0.5, '2025-05-01'), snap('rs2', 0.75, '2025-06-01', { note: 'Dashboard total' })] },
        { id: 'r2', name: 'Loan to a friend with a long name', assetKind: 'crypto', assetTicker: 'ETH', createdAt: at, lent: true, pledge: [{ accountId: 'eth', quantity: 1 }],
          balanceSnapshots: [snap('ls1', 0.05, '2025-05-01', { total: 1.05, pledged: 1 })] }] })],
  trades: [
    rec({ id: 'b1', type: 'buy', symbol: 'BTC', qty: 1, total: 20000, date: '2025-04-10', accountId: 'btc', txid: 'a1'.repeat(32) }),
    rec({ id: 's1', type: 'sell', symbol: 'BTC', qty: 0.1, total: 3000, date: '2025-04-12', accountId: 'btc' }),
    rec({ id: 'b2', type: 'buy', symbol: 'BTC', qty: 0.5, total: 10000, date: '2025-04-10', accountId: 'cold' }),
    rec({ id: 'b3', type: 'buy', symbol: 'BTC', qty: 0.5, total: 10000, date: '2025-04-10', accountId: 'kids' }),
    rec({ id: 'e1', type: 'buy', symbol: 'ETH', qty: 10, total: 20000, date: '2025-04-11', accountId: 'eth' }),
    rec({ id: 'c1', type: 'income', symbol: 'EUR', qty: 1000, total: 1000, date: '2025-04-15', accountId: 'cash' })
  ],
  priceOverrides: { BTC: { price: 30000, vs: 'EUR' }, ETH: { price: 2000, vs: 'EUR' } }
});

function measure() {
  const small = [];
  const scope = document.querySelector('dialog[open]') || document;
  scope.querySelectorAll('button, a[href], summary, select, label.sync-check').forEach(e => {
    const s = getComputedStyle(e);
    if (e.disabled || s.visibility !== 'visible' || (e.checkVisibility && !e.checkVisibility())) return;
    // Links inside a sentence, the skip link, and a value line's own links.
    if (e.matches('p a, .skip-link, .tx-link, .lot-link, #app-ver')) return;
    e.scrollIntoView({ block: 'center', inline: 'center' });
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    // A disclosure row holds its own add button: meet it at its left end.
    const x = e.matches('summary') ? r.left + 24 : r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = (a, b) => { const t = document.elementFromPoint(a, b); return !!t && (t === e || e.contains(t)); };
    const reach = (dx, dy) => { let n = 0; while (n < 50 && hit(x + dx * (n + 1), y + dy * (n + 1))) n++; return n; };
    const name = (e.id ? '#' + e.id : e.className || e.tagName) + ' "' + (e.textContent.trim() || e.getAttribute('aria-label') || '').slice(0, 20) + '"';
    if (!hit(x, y)) { small.push('covered: ' + name); return; }
    const w = reach(-1, 0) + reach(1, 0) + 1, h = reach(0, -1) + reach(0, 1) + 1;
    // Nine ranges share one row, and the two chart handles stand side by side.
    const minW = e.matches('.history-periods button, .history-range-thumb') ? 23 : (e.matches('.trade-more, .tx-copy, .tx-dup-mark') ? 16 : 36);
    if (h < 36 || w < minW) small.push(w + 'x' + h + ' ' + name);
  });
  // An icon sits in the middle of its button, and nothing hangs out of it: a
  // stronger rule elsewhere (padding, usually) can push it aside.
  scope.querySelectorAll('button').forEach(b => {
    if (!b.checkVisibility() || !b.children.length) return;
    const r = b.getBoundingClientRect(), name = b.className + ' "' + (b.getAttribute('aria-label') || b.textContent).slice(0, 24) + '"';
    Array.from(b.children).filter(k => k.getClientRects().length && !k.matches('.notif-count')).forEach(k => {
      const q = k.getBoundingClientRect();
      if (q.left < r.left - 1 || q.right > r.right + 1 || q.top < r.top - 1 || q.bottom > r.bottom + 1) small.push('content outside: ' + name);
    });
    const icon = b.textContent.trim() === '' && b.querySelector('svg'), q = icon && icon.getBoundingClientRect();
    if (q && (Math.abs(q.left + q.right - r.left - r.right) > 2 || Math.abs(q.top + q.bottom - r.top - r.bottom) > 3)) small.push('icon off centre: ' + name);
  });
  window.scrollTo(0, 0);
  // A card's name and amount are never cut, and its actions stand below them.
  document.querySelectorAll('.debt-position-card').forEach(c => {
    if (!c.checkVisibility()) return;
    const amount = c.querySelector('.debt-position-amount'), act = c.querySelector('.debt-position-top button');
    [c.querySelector('strong'), amount].forEach(e => { if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') small.push('cut: ' + e.textContent); });
    if (act && act.getBoundingClientRect().top < amount.getBoundingClientRect().bottom) small.push('actions beside the figures: ' + c.querySelector('strong').textContent);
  });
  if (document.documentElement.scrollWidth > innerWidth) small.push('the page scrolls sideways');
  return small;
}

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-touch-targets');
  const errors = [];
  const bad = [];
  for (const width of [390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true });
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
    await page.addInitScript((s) => {
      localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
      if (!sessionStorage.getItem('seeded')) { localStorage.setItem('inoculens.v2', s); sessionStorage.setItem('seeded', '1'); }
    }, state);
    const check = async (name) => {
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, width + '-' + name.replace(/[^a-z]+/gi, '-') + '.png'), fullPage: !(await page.$('dialog[open]')) });
      (await page.evaluate(measure)).forEach(x => bad.push(width + 'px, ' + name + ': ' + x));
    };
    // A dialog, opened by the app's own function, measured and closed again.
    const dialog = async (name, fn, arg) => {
      await page.evaluate(fn, arg);
      await page.waitForSelector('dialog[open]');
      await page.waitForTimeout(300);
      assert.notEqual(await page.evaluate(() => { const t = document.getElementById('t-side'); return t && t.closest('dialog').open ? t.value : 'none'; }), '', name + ': a real form');
      await check(name);
      await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(d => d.close()));
    };
    const open = async (url) => {
      await page.goto(base + url, { waitUntil: 'load' });
      await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted);
      await page.waitForSelector('#app-loader', { state: 'hidden' }).catch(() => {});
      // The dock and a notice float over the page and move with it.
      await page.addStyleTag({ content: '#dock, #banner { display: none !important; }' });
    };
    await open('/');
    await page.waitForSelector('.history-periods button');
    await check('home');
    await open('/account/btc');
    await page.waitForSelector('.trade-block');
    await check('account');
    await page.evaluate(() => document.querySelectorAll('.trade-block').forEach(c => setTradeCardOpen(c, true)));
    await check('account, cards open');
    await open('/account/cash');
    await page.waitForSelector('.trade-block');
    await check('cash account');
    await page.evaluate(() => { openPrefillTrade('btc', true, 'buy'); });
    await page.waitForTimeout(350);
    await check('record form');
    await page.evaluate(() => { closeDialog('trade-dialog'); openDialog('settings-dialog'); });
    await page.waitForTimeout(350);
    for (const tab of await page.$$('.set-tabs button')) {
      await tab.click();
      await check('settings, ' + (await tab.textContent()).trim());
    }
    await page.evaluate(() => closeDialog('settings-dialog'));

    // --- Debts, pending income and a lending, with their history open ---
    await open('/account/eth');
    await page.evaluate(() => document.querySelectorAll('#account-detail details').forEach(d => { if (!d.closest('.menu, .filter-wrap')) d.open = true; }));
    assert.equal(await page.$$eval('.debt-snapshot-item', els => els.filter(e => e.checkVisibility()).length >= 4), true, 'the reports are shown');
    await check('debts and pending income');
    await dialog('new debt', () => openDebtPositionDialog('eth'));
    await dialog('update debt', () => openDebtPositionDialog('eth', 'd1'));
    await dialog('edit debt report', () => openDebtSnapshotDialog('eth', 'd1', 'ds2'));
    await dialog('new pending income', () => openStakeRewardDialog('eth'));
    await dialog('update reward', () => openStakeRewardDialog('eth', 'r1'));
    await dialog('claim', () => openStakeRewardClaimDialog('eth', 'r1'));
    await dialog('edit reward report', () => openStakeRewardSnapshotDialog('eth', 'r1', 'rs2'));
    await dialog('update lending', () => openStakeRewardDialog('eth', 'r2'));
    await dialog('repayment', () => openLendingSettleDialog('eth', 'r2', 'repay'));
    await dialog('write-off', () => openLendingSettleDialog('eth', 'r2', 'writeoff'));

    // --- Lightning: an open and a closed channel, and the forms ---
    const ln = await page.evaluate(() => {
      const st = loadState();
      const must = (r) => { if (r.error) throw new Error(r.error); return r; };
      const o1 = must(lightningOpenChannel(st, { parentId: 'btc', funder: 'self', date: '2025-07-01', amountSats: '1000000', onchainFeeSats: '1500', lnFeeSats: '100', fundingTxid: '1'.repeat(64), fundingVout: '0', peer: 'ACINQ', node: 'home', note: 'first' }));
      const o2 = must(lightningOpenChannel(st, { parentId: 'btc', funder: 'self', date: '2025-07-02', amountSats: '500000', onchainFeeSats: '500', fundingTxid: '2'.repeat(64), fundingVout: '0', peer: 'A peer with a rather long name', node: 'laptop', walletId: o1.walletId }));
      must(lightningCloseChannel(st, { channelId: o2.channelId, date: '2025-07-05', kind: 'coop', by: 'self', leavesSats: '400000', arrivesSats: '399000', destId: 'btc' }));
      saveState(st);
      return { wallet: o1.walletId, ch: o1.channelId };
    });
    await open('/account/btc');
    await page.waitForSelector('.ln-wallet-card');
    await check('Lightning on the Bitcoin account');
    await open('/account/' + ln.wallet);
    await page.waitForSelector('.ln-channel-card');
    await check('Lightning wallet');
    for (const action of ['open', 'splice', 'close', 'node']) {
      await dialog('channel form, ' + action, ([w, ch, a]) => openChannelForm('btc', { action: a, walletId: w, channelId: a === 'open' ? undefined : ch }), [ln.wallet, ln.ch, action]);
    }

    // --- Lightning: a channel three accounts share (one only backs it), force
    // closes before and after their funds unlock, custodial wallets ---
    const more = await page.evaluate(() => {
      const st = loadState();
      const must = (r) => { if (r.error) throw new Error(r.error); return r; };
      const open = (o) => must(lightningOpenChannel(st, Object.assign({ parentId: 'btc', funder: 'self', date: '2025-08-01', node: 'home', fundingVout: '0' }, o)));
      const shared = open({ peer: 'A shared peer with a long name', fundingTxid: '3'.repeat(64), note: 'Opened together for the shop, to be closed next year',
        lines: [{ accountId: 'btc', amountSats: '600000', feeSats: '1500' }, { accountId: 'cold', amountSats: '400000' }, { accountId: 'kids', amountSats: '100000' }] });
      const share = (parent) => st.accounts.find(a => a.lightning && a.lightning.parentId === parent).id;
      // Cold storage spends from its share, so its wallet is a card of its own; Kids only backs the channel.
      st.trades.push({ id: 'lx', type: 'expense', symbol: 'BTC', qty: 0.0001, total: 0, currency: 'EUR', fee: 0, feeCurrency: 'EUR', note: 'Coffee', date: '2025-08-03', accountId: share('cold'), fxLock: { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false }, createdAt: '2025-01-01T00:00:00.000Z' });
      const w = shared.walletId;
      const locked = open({ peer: 'Locked peer', fundingTxid: '4'.repeat(64), amountSats: '300000', onchainFeeSats: '300', walletId: w });
      must(lightningCloseChannel(st, { channelId: locked.channelId, date: '2025-08-10', kind: 'force', by: 'peer', availableAt: '2099-01-01', leavesSats: '300000', arrivesSats: '298000', destId: 'btc' }));
      const free = open({ peer: 'Unlocked peer', fundingTxid: '5'.repeat(64), amountSats: '200000', onchainFeeSats: '300', walletId: w });
      must(lightningCloseChannel(st, { channelId: free.channelId, date: '2025-08-10', kind: 'force', by: 'self', availableAt: '2025-08-20', leavesSats: '200000', arrivesSats: '197500', destId: 'btc' }));
      const cust = must(lightningCreateWallet(st, 'btc', 'Phone wallet with a long name', true));
      st.trades.push({ id: 'cd', type: 'transfer', symbol: 'BTC', qty: 0.002, networkFee: 0.00001, total: 0, currency: 'EUR', fee: 0, feeCurrency: 'EUR', note: '', date: '2025-08-05', accountId: 'btc', outputs: [{ toAccountId: cust.id, qty: 0.00199 }], fxLock: { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false }, createdAt: '2025-01-01T00:00:00.000Z' });
      const empty = must(lightningCreateWallet(st, 'btc', 'Empty wallet', true));
      const gone = must(lightningCreateWallet(st, 'btc', 'Old wallet', true));
      must(lightningArchiveWallet(st, gone.id, '2025-08-09'));
      saveState(st);
      return { host: w, cold: share('cold'), kids: share('kids'), cust: cust.id, empty: empty.id, gone: gone.id, shared: shared.channelId, locked: locked.channelId };
    });
    const texts = (sel) => page.$$eval(sel, els => els.map(e => e.textContent).join(' | '));
    await open('/account/btc');
    await page.waitForSelector('.ln-wallet-card');
    assert.match(await texts('.ln-locked'), /unlock on 2099-01-01/, 'the time-locked funds are named');
    assert.match(await texts('.ln-wallet-card'), /Custodial.*Archived/, 'custodial and archived wallets are shown');
    await check('Lightning section, everything');
    await open('/account/' + more.host);
    await page.waitForSelector('.ln-channel-card');
    assert.match(await texts('.ln-channel-card'), /Shared/);
    assert.match(await texts('.ln-channel-card'), /Closing.*force-closed by the peer · 298,000 sats coming back.*Funds unlock on 2099-01-01/);
    assert.match(await texts('.ln-channel-card'), /force-closed by you · 197,500 sats came back/);
    await check('shared and force-closed channels');
    await open('/account/' + more.cold);
    await page.waitForSelector('.ln-share');
    await check('a share in another account');
    await open('/account/kids');
    await page.waitForSelector('.ln-backing');
    await check('an account that only backs a channel');
    for (const k of ['cust', 'empty', 'gone']) {
      await open('/account/' + more[k]);
      await page.waitForSelector('.ln-wallet-note');
      await check('custodial wallet, ' + k);
    }
    await dialog('close a shared channel', (ch) => openChannelForm('btc', { action: 'close', channelId: ch }), more.shared);
    await dialog('splice a shared channel', (ch) => openChannelForm('btc', { action: 'splice', channelId: ch }), more.shared);
    await dialog('edit a shared open', (ch) => openChannelForm('btc', { edit: { action: 'open', channelId: ch } }), more.shared);
    await dialog('edit a force close', (ch) => openChannelForm('btc', { edit: { action: 'close', channelId: ch } }), more.locked);
    await page.close();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(bad, []);
  await browser.close();
  server.close();
  console.log('browser-touch-targets: OK');
})().catch(e => { console.error(e); process.exit(1); });
