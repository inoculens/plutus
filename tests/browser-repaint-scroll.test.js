#!/usr/bin/env node
'use strict';
// A repaint of the page the owner is reading keeps the scroll position:
// saving a record, the sync's background repaint (paintWhenIdle) and a plain
// render() leave an account page scrolled down where it was, even when the
// rebuild reads layout while the page is still half-built (which clamps the
// scroll to the short page, i.e. the top). Navigating to another account
// still starts at the top. Phone and desktop widths. Network blocked; data
// invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-repaint-scroll');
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

const trades = [];
for (let i = 0; i < 40; i++) {
  trades.push({ id: 't' + i, type: 'buy', accountId: 'btc', symbol: 'BTC', qty: 0.01, total: 300, currency: 'EUR', date: '2025-01-' + String(1 + (i % 27)).padStart(2, '0') });
}
const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo', dateFormat: 'YYYY-MM-DD' },
  accounts: [
    { id: 'btc', name: 'BTC main', ticker: 'BTC', kind: 'crypto', createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'eth', name: 'ETH main', ticker: 'ETH', kind: 'crypto', createdAt: '2025-01-01T00:00:00.000Z' }
  ],
  trades,
  priceOverrides: { BTC: { price: 30000, vs: 'EUR' }, ETH: { price: 2000, vs: 'EUR' } }
});

async function run(browser, base, phone) {
  const label = phone ? 'phone' : 'desktop';
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true }
    : { viewport: { width: 1200, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
  await page.addInitScript((s) => {
    localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
    if (!sessionStorage.getItem('seeded')) { localStorage.setItem('inoculens.v2', s); sessionStorage.setItem('seeded', '1'); }
  }, state);
  await page.goto(base + '/account/btc', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted && document.querySelectorAll('[data-trade]').length > 5);
  // The intro closes by pinning the top: wait until it is gone.
  await page.waitForFunction(() => { const l = document.getElementById('startup-loader'); return !l || l.hidden; }, null, { timeout: 15000 });

  // Every account page rebuild reads layout while the page is still short,
  // the way text fitting or a browser layout pass can.
  await page.evaluate(() => {
    const orig = window.renderAccountDetail;
    window.renderAccountDetail = function () {
      const host = document.getElementById('account-detail');
      if (host) { host.innerHTML = ''; void document.documentElement.scrollHeight; }
      return orig.apply(this, arguments);
    };
  });
  const y = () => page.evaluate(() => Math.round(window.scrollY));
  const scrollTo = async (to) => { await page.evaluate((v) => window.scrollTo(0, v), to); await page.waitForTimeout(100); };
  const target = 1200;
  assert.ok(await page.evaluate(() => document.documentElement.scrollHeight) > target + 900, label + ': the page is long enough to scroll');

  // 1. A plain repaint.
  await scrollTo(target);
  assert.equal(await y(), target, label + ': scrolled down');
  await page.evaluate(() => render());
  assert.equal(await y(), target, label + ': render() keeps the position');

  // 2. The sync's background repaint (owner idle).
  await page.mouse.click(2, 2).catch(() => {});
  await scrollTo(target);
  assert.equal(await page.evaluate(() => paintWhenIdle()), true, label + ': the background paint lands');
  await page.waitForTimeout(200);
  assert.equal(await y(), target, label + ': a background repaint keeps the position');

  // 3. Saving a record from the form.
  await scrollTo(target);
  const before = await page.evaluate(() => loadState().trades.length);
  await page.evaluate(() => {
    openPrefillTrade('btc', true, 'buy');
    syncTradeTypeUI();
    const f = { 't-qty': '0.5', 't-total': '15000', 't-date': '2025-03-10' };
    Object.keys(f).forEach(id => {
      const e = document.getElementById(id);
      e.value = f[id];
      e.dispatchEvent(new Event('input', { bubbles: true }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
    });
    document.getElementById('t-submit').click();
  });
  await page.waitForFunction((n) => !tradeSubmitBusy && loadState().trades.length === n + 1 && !document.getElementById('trade-dialog').open, before, { timeout: 20000 });
  await page.waitForTimeout(300);
  assert.equal(await y(), target, label + ': saving a record keeps the position');

  // 4. Navigation still starts at the top.
  await scrollTo(target);
  await page.evaluate(() => navTo('eth'));
  assert.equal(await y(), 0, label + ': opening another account starts at the top');

  assert.deepEqual(errors, [], label + ': no page errors');
  await ctx.close();
}

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-repaint-scroll');
  try {
    await run(browser, base, true);
    await run(browser, base, false);
    console.log('browser-repaint-scroll: OK');
  } finally {
    await browser.close();
    server.close();
  }
})().catch((e) => { console.error(e); server.close(); process.exit(1); });
