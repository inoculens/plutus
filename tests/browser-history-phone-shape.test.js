#!/usr/bin/env node
'use strict';
// On a phone the net worth chart is drawn taller than on desktop: its
// viewBox follows the plot's rendered width. A paint while home is hidden
// (an account view open) measured a width of 0 and fell back to the desktop
// shape; going back home fired no window resize, so the chart stayed flat
// until a period button forced a redraw. The plot must take its phone shape
// again as soon as it is visible. Network blocked except fake daily candles;
// the live price is a manual override. Figures invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-history-phone-shape');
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

const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'average' },
  accounts: [{ id: 'eth', name: 'ETH', ticker: 'ETH', kind: 'crypto' }],
  trades: [{ id: 'b1', type: 'buy', accountId: 'eth', symbol: 'ETH', qty: 2, total: 4000, currency: 'EUR', date: '2026-11-20',
    fxLock: { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false } }],
  priceOverrides: { ETH: 2000 }
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-history-phone-shape');
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'api.exchange.coinbase.com' || !url.pathname.endsWith('/candles')) return route.abort();
    const rows = [];
    for (let t = Math.floor(Date.parse(url.searchParams.get('start')) / 86400000) * 86400000;
      t <= Date.parse(url.searchParams.get('end')); t += 86400000) rows.unshift([t / 1000, 2000, 2000, 2000, 2000, 1]);
    return route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: JSON.stringify(rows) });
  });
  await page.clock.install({ time: Date.parse('2026-11-28T09:00:00Z') });
  await page.addInitScript((s) => {
    localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
    if (!localStorage.getItem('inoculens.v2')) localStorage.setItem('inoculens.v2', s);
  }, state);
  await page.goto(base + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('#history-plot path.history-line') &&
    document.getElementById('networth-history').getAttribute('aria-busy') === 'false', null, { timeout: 60000 });

  const shape = () => page.evaluate(() => {
    const svg = document.getElementById('history-plot');
    const box = svg.getBoundingClientRect();
    const vb = svg.getAttribute('viewBox').split(' ').map(Number);
    return { rendered: Math.round(box.width), viewWidth: vb[2], viewHeight: vb[3] };
  });
  const phoneShape = (s, when) => {
    assert.ok(Math.abs(s.viewWidth - s.rendered) <= 1, when + ', the viewBox follows the rendered width: ' + JSON.stringify(s));
    assert.equal(s.viewHeight, 220, when + ', the plot keeps its phone height: ' + JSON.stringify(s));
  };
  phoneShape(await shape(), 'on first paint');

  // A paint while an account view hides home (a price refresh, a sync).
  await page.evaluate(() => navTo('eth'));
  await page.waitForFunction(() => document.getElementById('view-home').hidden);
  await page.evaluate(() => { render(); window.NetWorthHistory.refresh(); });
  await page.waitForFunction(() => document.getElementById('networth-history').getAttribute('aria-busy') === 'false',
    null, { timeout: 60000 });
  await page.evaluate(() => render());
  const hiddenShape = await shape();
  assert.equal(hiddenShape.rendered, 0, 'the plot is not laid out while home is hidden');

  // Within a few frames of home showing again, not on some later repaint.
  await page.evaluate(() => new Promise((resolve) => {
    navHome();
    let frames = 0;
    (function tick() { if (++frames > 3) resolve(); else requestAnimationFrame(tick); }());
  }));
  phoneShape(await shape(), 'back on home after a hidden paint');

  assert.deepEqual(errors, [], 'no page errors');
  await browser.close();
  server.close();
  console.log('browser-history-phone-shape: OK');
})().catch(async e => { console.error(e); process.exit(1); });
