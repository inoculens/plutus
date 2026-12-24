#!/usr/bin/env node
'use strict';
// ETH amounts carry 18 decimals (1 wei). Typed through the real form they are
// stored digit for digit, and every place that shows or exports them prints
// the stored digits, never a float copy that drops the last ones: account
// Quantity, home row, group member row, record rows (a number cut to fit its
// box opens in full on tap) and the CSV. Network blocked; invented figures.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-exact-decimals');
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

const acc = (id, name, extra) => Object.assign({ id, name, ticker: 'ETH', kind: 'crypto', createdAt: '2025-01-01T00:00:00.000Z' }, extra);
const lock = { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false };
const rec = (id, type, accountId, qty, date, extra) => Object.assign({ id, type, symbol: 'ETH', qty, total: type === 'buy' ? 100 : 0, currency: 'EUR', date, fee: 0, feeCurrency: 'EUR', note: '', fxLock: lock, accountId, createdAt: '2025-01-01T00:00:00.000Z' }, extra);
const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo', dateFormat: 'YYYY-MM-DD' },
  accounts: [acc('hot', 'Hot'), acc('cold', 'Cold'), acc('old', 'Old')],
  trades: [
    rec('o1', 'buy', 'old', '5.000000000000000009', '2025-01-02'),
    // Older shape: one destination, received = sent - fee.
    rec('o2', 'transfer', 'old', '3.123456789012345678', '2025-01-03', { networkFee: '0.000021000000000001', toAccountId: 'cold' }),
    // Two sources pay one outside recipient, part comes back.
    rec('o3', 'transfer', 'old', '1.300000000000000009', '2025-01-04', {
      networkFee: '0.000000000000000003',
      sources: [{ accountId: 'old', qty: '1.100000000000000005', fee: '0.000000000000000001' }, { accountId: 'cold', qty: '0.200000000000000004', fee: '0.000000000000000002' }],
      outputs: [{ label: 'shop', qty: '1.200000000000000005', spend: true }], selfQty: '0.100000000000000001'
    })
  ],
  priceOverrides: { ETH: { price: 2000, vs: 'EUR' } }
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-exact-decimals');
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
  await page.addInitScript((s) => {
    localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
    if (!sessionStorage.getItem('seeded')) { localStorage.setItem('inoculens.v2', s); sessionStorage.setItem('seeded', '1'); }
  }, state);
  const open = async (url) => {
    await page.goto(base + url, { waitUntil: 'load' });
    await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted);
    await page.waitForSelector('#app-loader', { state: 'hidden' }).catch(() => {});
  };
  const submit = async (type, qty, recipient) => {
    const before = await page.evaluate(() => loadState().trades.length);
    await page.evaluate(({ type, qty, recipient }) => {
      openPrefillTrade('hot', true, type);
      const set = (e, v) => { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); };
      set(document.getElementById('t-date'), recipient ? '2025-02-02' : '2025-02-01');
      if (recipient) {
        addRecipientRow({ kind: 'internal', accountId: 'cold', qty: recipient });
        set(document.querySelector('#t-source-list .src-row .src-qty'), qty);
      } else {
        set(document.getElementById('t-qty'), qty);
        set(document.getElementById('t-total'), '100');
      }
      document.getElementById('t-submit').click();
    }, { type, qty, recipient });
    await page.waitForFunction((n) => !tradeSubmitBusy && loadState().trades.length > n, before, { timeout: 20000 });
  };

  await open('/');
  await submit('buy', '12.123456789012345678');
  await submit('transfer', '2.123456789012345678', '2.123435789012345555');
  const stored = await page.evaluate(() => loadState().trades.filter(t => t.accountId === 'hot').map(t => [t.type, String(t.qty), t.outputs ? t.outputs[0].qty : null]));
  assert.deepEqual(stored, [['buy', '12.123456789012345678', null], ['transfer', '2.123456789012345678', '2.123435789012345555']]);

  // Home rows: hot is 12.123456789012345678 - 2.123456789012345678 = 10.
  await open('/');
  const homeRow = (id) => page.textContent('.account-card[data-account="' + id + '"] .acct-hold');
  const exact = (id) => page.evaluate((i) => exactToStringTrim(exactScaledOf(exactQtyHeldString(loadState().trades, i, 'ETH'), 18), 18), id);
  assert.equal(await homeRow('hot'), '10');
  for (const id of ['cold', 'old']) {
    const want = await exact(id);
    assert.match(want, /\.\d{18}$/, id + ' needs every decimal: ' + want);
    assert.equal(await homeRow(id), want, id + ' on home');
    assert.equal(await page.getAttribute('.account-card[data-account="' + id + '"] .acct-hold', 'title'), want);
  }
  const total = (await Promise.all(['hot', 'cold', 'old'].map(exact))).reduce((s, v) => {
    const [i, f = ''] = v.split('.');
    return s + BigInt(i + f.padEnd(18, '0'));
  }, 0n);
  // 12.123456789012345678 + 5.000000000000000009 bought, minus everything
  // that left: fees 0.000021000000000123 + 0.000021000000000001 +
  // 0.000000000000000003 and the 1.200000000000000005 paid to the shop.
  assert.equal(total, 12123456789012345678n + 5000000000000000009n - 21000000000123n - 21000000000001n - 3n - 1200000000000000005n);

  // Account pages: Quantity in full, and the record rows' stored digits.
  const facts = (id, label) => page.evaluate(({ id, label }) => {
    const row = [...document.querySelectorAll('[data-trade="' + id + '"] .stat-row')].find(r => r.querySelector('.stat-label').textContent.trim().indexOf(label) === 0);
    const v = row && row.querySelector('.stat-val');
    return v && (v.getAttribute('data-full') || v.textContent);
  }, { id, label });
  const hotIds = await page.evaluate(() => loadState().trades.filter(t => t.accountId === 'hot').map(t => t.id));
  await open('/account/cold');
  await page.waitForSelector('.trade-block');
  const cards = await page.$$eval('.card-value', els => els.map(e => e.textContent));
  assert.ok(cards.includes(await exact('cold') + ' ETH'), 'Quantity in full: ' + cards.join(' | '));
  assert.equal(await facts(hotIds[1], 'Received'), '2.123435789012345555 ETH → Cold');
  assert.equal(await facts('o2', 'Received'), '3.123435789012345677 ETH → Cold');
  assert.equal(await facts('o3', 'From this account'), '0.200000000000000004 ETH · fee 0.000000000000000002 ETH');
  assert.equal(await facts('o3', 'Received'), '1.200000000000000005 ETH → shop (external), 0.100000000000000001 ETH → same account (received back)');

  // Cut to fit the phone card, whole on tap.
  await open('/account/hot');
  await page.waitForSelector('.trade-block');
  const amount = page.locator('[data-trade="' + hotIds[0] + '"] .stat-val.num[data-full^="12.12"]');
  await page.waitForFunction((id) => /…/.test(document.querySelector('[data-trade="' + id + '"] .stat-val.num[data-full^="12.12"]').textContent), hotIds[0]);
  await amount.click();
  await page.waitForSelector('#note-dialog[open]');
  assert.match(await page.textContent('#note-dialog'), /12\.123456789012345678 ETH/);

  // CSV destinations.
  const csv = await page.evaluate(() => loadState().trades.filter(t => t.type === 'transfer').map(t => transferCsvDest(t, { cold: 'Cold' })));
  assert.deepEqual(csv, ['Cold:3.123435789012345677', 'shop:1.200000000000000005 (external); same account:0.100000000000000001', 'Cold:2.123435789012345555']);

  // A group member's row on its main account's page.
  const cold = await exact('cold');
  await page.evaluate(() => { const s = loadState(); s.accounts.find(a => a.id === 'cold').groupId = 'old'; saveState(s); });
  await open('/account/old');
  await page.waitForSelector('.group-subs .account-card[data-account="cold"]');
  assert.equal(await page.textContent('.group-subs .account-card[data-account="cold"] .acct-hold'), cold);

  assert.deepEqual(errors, [], 'no page errors');
  await browser.close();
  server.close();
  console.log('browser exact decimals checks passed');
})().catch(e => { console.error(e); process.exit(1); });
