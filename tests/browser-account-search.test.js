#!/usr/bin/env node
'use strict';
// Account search in a real browser: the magnifier of the home Accounts header
// opens into a field, narrows the cards by name, ticker or transaction ID
// without losing focus and without touching the totals, survives a visit to
// an account, and never moves the header's buttons, on desktop and phones.
// Network blocked; all figures are invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-account-search');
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

const lock = { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false };
const accounts = [];
const trades = [];
for (let i = 0; i < 14; i++) {
  const ticker = i % 2 ? 'ETH' : 'BTC';
  accounts.push({ id: 'a' + i, name: 'Vault ' + String.fromCharCode(65 + i), ticker, kind: 'crypto', createdAt: '2025-01-01T00:00:00.000Z' });
  trades.push({ id: 'r' + i, type: 'buy', symbol: ticker, qty: 1, total: 100 * (i + 1), currency: 'EUR', date: '2025-01-' + String(i + 1).padStart(2, '0'), fee: 0, feeCurrency: 'EUR', note: '', fxLock: lock, accountId: 'a' + i, txid: 'f00dcafe' + (100 + i), createdAt: '2025-01-01T00:00:00.000Z' });
}
trades.push({ id: 'move', type: 'transfer', symbol: 'BTC', qty: 0.5, date: '2025-02-01', fee: 0, accountId: 'a0', toAccountId: 'a12', note: '', txid: 'beefbeef777', createdAt: '2025-02-01T00:00:00.000Z' });
const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo', dateFormat: 'YYYY-MM-DD' },
  accounts, trades, priceOverrides: { BTC: { price: 3000, vs: 'EUR' }, ETH: { price: 200, vs: 'EUR' } }
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-account-search');
  const errors = [];
  const INPUT = '[data-account-search-input]';
  async function open(opts) {
    const page = await browser.newPage(opts);
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
    await page.addInitScript((s) => {
      localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
      if (!sessionStorage.getItem('seeded')) { localStorage.setItem('inoculens.v2', s); sessionStorage.setItem('seeded', '1'); }
    }, state);
    await page.goto(base + '/', { waitUntil: 'load' });
    await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted);
    await page.waitForSelector('#accounts .account-card');
    await page.waitForSelector('#app-loader', { state: 'hidden' }).catch(() => {});
    return page;
  }
  const listed = (page) => page.$$eval('#accounts .account-card', els => els.map(e => e.getAttribute('data-account')).join(','));
  // The list follows a short debounce: wait for the expected cards.
  async function expectListed(page, want, msg) {
    await page.waitForFunction((w) => Array.from(document.querySelectorAll('#accounts .account-card')).map(e => e.getAttribute('data-account')).join(',') === w, want, { timeout: 5000 }).catch(() => {});
    assert.equal(await listed(page), want, msg);
  }
  const focused = (page) => page.evaluate(() => !!document.activeElement && document.activeElement.hasAttribute('data-account-search-input'));
  const geo = (page) => page.evaluate(() => {
    const r = (s) => { const b = document.querySelector('#accounts ' + s).getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width }; };
    const picks = r('.accounts-picks');
    return { cls: document.querySelector('#accounts .trade-search').className, box: r('.trade-search-box'), title: r('.section-title'), select: r('[data-select-btn]'), picks };
  });
  // Header controls relative to the header's right edge and top.
  const pos = (page) => page.evaluate(() => {
    const h = document.querySelector('.accounts-head').getBoundingClientRect();
    return ['.trade-search', '[data-select-btn]', '[data-filter-btn]', '[aria-label="Create account"]'].map(s => {
      const b = document.querySelector('.accounts-head ' + s).getBoundingClientRect();
      return s + '@' + Math.round(h.right - b.right) + ',' + Math.round(b.top - h.top);
    }).join(' ');
  });

  // --- Desktop ---
  const page = await open({ viewport: { width: 1200, height: 900 } });
  await expectListed(page, 'a0,a1,a2,a3,a4,a5', 'first page of all accounts');
  let g = await geo(page);
  assert.ok(!/is-open/.test(g.cls) && g.box.w < 40 && g.box.r <= g.select.l, 'closed: a round button left of Select');
  const before = await pos(page);
  const hero = await page.textContent('#overview');
  await page.click('#accounts [data-page-goto="2"]');
  await page.click('#accounts .trade-search-btn');
  await page.waitForTimeout(450);
  g = await geo(page);
  assert.ok(/is-open/.test(g.cls) && g.box.w > 200 && g.box.r <= g.select.l, 'open: slides out leftwards');
  assert.equal(await focused(page), true, 'opening focuses the field');
  assert.equal(await pos(page), before, 'opening moves nothing');

  await page.keyboard.type('vault n');
  await expectListed(page, 'a13', 'name');
  assert.equal(await focused(page), true, 'typing keeps focus');
  assert.equal(await page.textContent('#overview'), hero, 'a search never changes the totals');
  await page.fill(INPUT, 'eth');
  await expectListed(page, 'a1,a3,a5,a7,a9,a11', 'ticker: matches of every page, from the first');
  assert.equal(await page.$$eval('#accounts [data-page-goto]', e => e.length), 2, 'the pager counts the matches');
  await page.click('#accounts [data-page-next]');
  await expectListed(page, 'a13', 'second page of the matches');
  await page.fill(INPUT, 'F00DCAFE105');
  await expectListed(page, 'a5', 'transaction ID');
  await page.fill(INPUT, 'beefbeef777');
  await expectListed(page, 'a0,a12', 'a transfer shows both accounts');

  // A full repaint keeps query, focus and caret.
  await page.evaluate((s) => { document.querySelector(s).setSelectionRange(3, 3); render(); }, INPUT);
  assert.deepEqual(await page.evaluate(() => [document.activeElement.value, document.activeElement.selectionStart]), ['beefbeef777', 3]);

  // Opening a result and coming back keeps the search.
  await page.click('#accounts .account-card[data-account="a12"]');
  await page.waitForSelector('#account-detail .trade-block');
  await page.goBack();
  await expectListed(page, 'a0,a12', 'back on home: still narrowed');

  await page.fill(INPUT, 'nope');
  await expectListed(page, '');
  assert.match(await page.textContent('.account-list'), /No accounts match this search\. .*at least 6 characters/);
  assert.equal(await page.isVisible('#hero'), true, 'no match keeps the totals on screen');
  await page.fill(INPUT, 'nothing-like-this');
  await page.waitForFunction(() => /match this search\.$/.test(document.querySelector('.account-list').textContent));

  await page.keyboard.press('Escape');
  await expectListed(page, 'a0,a1,a2,a3,a4,a5', 'Escape clears');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(450);
  assert.ok(!/is-open/.test((await geo(page)).cls), 'a second Escape folds the field');
  await page.close();

  // Picking accounts moves nothing, and an open field never covers a control.
  for (const [label, opts] of [['desktop', { viewport: { width: 1200, height: 900 } }], ['narrow', { viewport: { width: 721, height: 900 } }], ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }], ['small phone', { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true }]]) {
    const p = await open(opts);
    const phone = !!opts.isMobile;
    const at = await pos(p);
    await p.click('#accounts [data-select-btn]');
    assert.equal(await pos(p), at, label + ': selection mode moves nothing');
    await p.click('#accounts .trade-search-btn');
    await p.waitForTimeout(450);
    await p.click('#accounts .account-card[data-account="a0"]');
    if (!phone) assert.equal(await pos(p), at, label + ': picking accounts moves nothing');
    await p.click('#accounts .trade-search-btn');
    await p.waitForTimeout(450);
    g = await geo(p);
    assert.ok(/is-open/.test(g.cls) && !/opens-right/.test(g.cls) && g.box.w >= 150, label + ': opens leftwards with accounts picked');
    assert.ok(g.picks.w > 0 && g.box.l >= g.title.r, label + ': beside the title');
    if (phone) assert.ok(g.box.b <= g.picks.t && g.picks.b <= g.select.t, label + ': title + search, count + Action, buttons');
    else assert.ok(g.box.l >= g.picks.r && g.box.r <= g.select.l, label + ': between Action and Select');
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, label + ': no sideways scroll');
    // The selection survives a search that hides the picked card.
    await p.fill(INPUT, 'vault d');
    await expectListed(p, 'a3');
    assert.equal(await p.textContent('[data-select-count]'), '1 selected', label);
    await p.close();
  }

  assert.deepEqual(errors, [], 'no page errors');
  await browser.close();
  server.close();
  console.log('browser-account-search: ok');
})().catch((e) => { console.error(e); process.exit(1); });
