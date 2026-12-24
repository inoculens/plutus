#!/usr/bin/env node
'use strict';
// Move to account… in a real browser: select records on an account page, pick
// another account of the same asset and move them in one go. A move that
// would leave a sale unfunded is refused inside the dialog and changes
// nothing. The action is missing when no other account holds the asset.
// Network blocked; all figures are invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-record-move');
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

const acc = (id, name, ticker) => ({ id, name, ticker, kind: 'crypto', createdAt: '2025-01-01T00:00:00.000Z' });
const lock = { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false };
const rec = (id, type, accountId, symbol, qty, date) => ({ id, type, symbol, qty, total: 100, currency: 'EUR', date, fee: 0, feeCurrency: 'EUR', note: '', fxLock: lock, accountId, createdAt: '2025-01-01T00:00:00.000Z' });
const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo', dateFormat: 'YYYY-MM-DD' },
  accounts: [acc('hot', 'ADA hot', 'ADA'), acc('cold', 'ADA cold', 'ADA'), acc('btc', 'BTC main', 'BTC')],
  trades: [
    rec('a1', 'buy', 'hot', 'ADA', 100, '2025-01-10'),
    rec('a2', 'sell', 'hot', 'ADA', 60, '2025-01-12'),
    rec('a3', 'buy', 'hot', 'ADA', 5, '2025-01-14'),
    rec('b1', 'buy', 'btc', 'BTC', 0.1, '2025-01-12')
  ],
  priceOverrides: { ADA: { price: 1, vs: 'EUR' }, BTC: { price: 30000, vs: 'EUR' } }
});

async function run(browser, base, name, opts) {
  const page = await browser.newPage(opts);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
  await page.addInitScript((s) => {
    localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
    if (!sessionStorage.getItem('seeded')) { localStorage.setItem('inoculens.v2', s); sessionStorage.setItem('seeded', '1'); }
  }, state);
  const shot = (n) => process.env.SHOTS ? page.screenshot({ path: path.join(process.env.SHOTS, name + '-' + n + '.png') }) : null;
  const open = async (id) => {
    await page.goto(base + '/account/' + id, { waitUntil: 'load' });
    await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted);
    await page.waitForSelector('.trade-block');
    await page.waitForSelector('#app-loader', { state: 'hidden' }).catch(() => {});
  };
  const owners = () => page.evaluate(() => loadState().trades.map(t => t.id + ':' + t.accountId).join());
  const pick = (id) => page.click('[data-trade="' + id + '"] [data-select-check]');
  const openMove = async () => {
    await page.click('[data-trade-action-btn]');
    await shot('1-menu');
    await page.click('[data-trade-move]');
    await page.waitForSelector('#record-move-dialog[open]');
  };

  await open('hot');
  const before = await owners();
  await page.click('[data-trade-select-btn]');
  await pick('a1');
  await openMove();
  assert.deepEqual(await page.$$eval('#rm-target option', os => os.map(o => o.value)), ['cold'], 'only the same asset is offered');
  assert.equal(await page.textContent('#rm-count'), '1 record from ADA hot');

  // The buy alone would strand the sale that spends it: refused in place.
  await page.click('#rm-save');
  await page.waitForSelector('#rm-error:not([hidden])');
  assert.match(await page.textContent('#rm-error-text'), /^Cannot move: the Sell on 2025-01-12 in ADA hot needs 60/);
  await page.waitForTimeout(700);
  await shot('2-refused');
  assert.equal(await owners(), before, 'nothing moved');
  await page.click('#record-move-dialog [data-close]');

  // Together they move, the selection ends and the page stays on the account.
  await pick('a2');
  await openMove();
  assert.equal(await page.textContent('#rm-count'), '2 records from ADA hot');
  await page.click('#rm-save');
  await page.waitForFunction(() => !document.getElementById('record-move-dialog').open);
  assert.equal(await owners(), 'a1:cold,a2:cold,a3:hot,b1:btc');
  assert.equal(await page.textContent('#banner-text'), 'Moved 2 records to ADA cold.');
  assert.deepEqual(await page.$$eval('.trade-block', bs => bs.map(b => b.getAttribute('data-trade'))), ['a3']);
  assert.equal(await page.evaluate(() => tradeSelectionMode || selectedTradeCount() > 0 || document.body.classList.contains('modal-open')), false);
  await page.waitForTimeout(700);
  await shot('3-moved');
  await open('cold');
  assert.deepEqual(await page.$$eval('.trade-block', bs => bs.map(b => b.getAttribute('data-trade'))), ['a2', 'a1'], 'still there after a reload');

  // The only BTC account has nowhere to move to.
  await open('btc');
  await page.click('[data-trade-select-btn]');
  await pick('b1');
  await page.click('[data-trade-action-btn]');
  assert.equal(await page.locator('[data-trade-move]').count(), 0);
  assert.deepEqual(errors, [], 'no page errors');
  await page.close();
}

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-record-move');
  await run(browser, base, 'desktop', { viewport: { width: 1200, height: 900 } });
  await run(browser, base, 'phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await browser.close();
  server.close();
  console.log('browser record move checks passed');
})().catch(e => { console.error(e); process.exit(1); });
