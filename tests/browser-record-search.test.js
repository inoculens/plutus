#!/usr/bin/env node
'use strict';
// Record search in a real browser: the magnifier left of Filter opens into a
// field, typing narrows the list without losing focus (also across a full
// render), Escape clears then folds it. The Trades header never reflows
// after a click: opening the search, applying a filter, entering selection
// mode and picking records leave every control where it was, on desktop and
// on phones / narrow windows (where the magnifier sits on its own top row and
// title + Select share the row below with the tools).
// Network blocked; all figures are invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-record-search');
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
const trades = [];
for (let i = 0; i < 30; i++) {
  const date = '2025-' + String(1 + (i % 12)).padStart(2, '0') + '-' + String(1 + i % 28).padStart(2, '0');
  trades.push({ id: 'r' + i, type: i % 5 === 4 ? 'sell' : 'buy', symbol: 'BTC', qty: 0.01 * (i + 1), total: 100 * (i + 1) + 0.5, currency: 'EUR', date, fee: 0, feeCurrency: 'EUR', note: i === 3 ? 'birthday gift' : '', fxLock: lock, accountId: 'btc', txid: 'tx' + (1000 + i) + 'abc', createdAt: '2025-01-01T00:00:00.000Z' });
}
const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo', dateFormat: 'YYYY-MM-DD' },
  accounts: [{ id: 'btc', name: 'BTC main', ticker: 'BTC', kind: 'crypto', createdAt: '2025-01-01T00:00:00.000Z' }],
  trades,
  priceOverrides: { BTC: { price: 30000, vs: 'EUR' } }
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-record-search');
  const errors = [];
  async function open(opts) {
    const page = await browser.newPage(opts);
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
    await page.addInitScript((s) => {
      localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
      if (!sessionStorage.getItem('seeded')) { localStorage.setItem('inoculens.v2', s); sessionStorage.setItem('seeded', '1'); }
    }, state);
    await page.goto(base + '/account/btc', { waitUntil: 'load' });
    await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted);
    await page.waitForSelector('.trade-block');
    await page.waitForSelector('#app-loader', { state: 'hidden' }).catch(() => {});
    return page;
  }
  const listed = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#account-detail .trade-block')).map(b => b.getAttribute('data-trade')));
  // The search filters after a short debounce: wait for the expected list
  // (up to 5 s) instead of trusting a fixed delay, which a busy machine
  // outlasts.
  const listedAs = async (page, expected) => {
    const want = JSON.stringify(expected);
    await page.waitForFunction((w) => JSON.stringify(Array.from(document.querySelectorAll('#account-detail .trade-block')).map(b => b.getAttribute('data-trade'))) === w, want, { timeout: 5000 }).catch(() => {});
    return listed(page);
  };
  const info = (page) => page.evaluate(() => {
    const w = document.querySelector('#account-detail .trade-search');
    const box = w.querySelector('#account-detail .trade-search-box').getBoundingClientRect();
    const f = document.querySelector('.trades-head [data-filter-btn]').getBoundingClientRect();
    return {
      cls: w.className, boxW: box.width, boxRight: box.right, filterLeft: f.left,
      focused: !!document.activeElement && document.activeElement.hasAttribute('data-trade-search-input'),
      selectBeforeSearch: !!document.querySelector('.trades-head [data-trade-select-btn]') &&
        !!(document.querySelector('.trades-head [data-trade-select-btn]').compareDocumentPosition(w) & 4),
      nextIsFilter: !!w.nextElementSibling && w.nextElementSibling.classList.contains('filter-wrap'),
      range: document.querySelector('[data-trade-range]').textContent
    };
  });

  // --- Desktop ---
  const page = await open({ viewport: { width: 1200, height: 900 } });
  let s = await info(page);
  assert.equal(s.nextIsFilter, true, 'the magnifier sits directly left of Filter');
  assert.equal(s.selectBeforeSearch, true, 'Select stays left of the magnifier');
  assert.ok(!/is-open/.test(s.cls) && s.boxW < 40, 'closed: a round icon button');
  const filterLeft = s.filterLeft;
  await page.click('#account-detail .trade-search-btn');
  await page.waitForTimeout(450);
  s = await info(page);
  assert.ok(/is-open/.test(s.cls) && s.boxW > 200, 'open: slides out into a field');
  assert.equal(s.focused, true, 'opening focuses the field');
  assert.equal(s.filterLeft, filterLeft, 'opening never moves Filter');
  assert.ok(s.boxRight <= s.filterLeft, 'the field grows leftwards from the magnifier slot');

  await page.keyboard.type('tx1011');
  await page.waitForTimeout(350);
  assert.deepEqual(await listedAs(page, ['r11']), ['r11'], 'tx id search narrows the list');
  s = await info(page);
  assert.equal(s.focused, true, 'typing keeps focus');
  assert.equal(s.range, 'Showing 1–1 of 1');
  // A background repaint rebuilds the page: focus and caret come back.
  await page.evaluate(() => { const i = document.querySelector('[data-trade-search-input]'); i.setSelectionRange(2, 2); render(); });
  const caret = await page.evaluate(() => { const i = document.activeElement; return i && i.hasAttribute('data-trade-search-input') ? [i.value, i.selectionStart] : null; });
  assert.deepEqual(caret, ['tx1011', 2], 'a full render keeps the query, focus and caret');

  await page.fill('[data-trade-search-input]', '€1,200.50');
  await page.waitForTimeout(300);
  assert.deepEqual(await listedAs(page, ['r11']), ['r11'], 'amount search');
  await page.fill('[data-trade-search-input]', 'birthday');
  await page.waitForTimeout(300);
  assert.deepEqual(await listedAs(page, ['r3']), ['r3'], 'note search');
  await page.fill('[data-trade-search-input]', 'nothing-like-this');
  await page.waitForTimeout(300);
  assert.deepEqual(await listedAs(page, []), []);
  assert.equal((await info(page)).range, 'No records match this search');

  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  assert.equal((await listed(page)).length, 25, 'Escape clears the query (first page of all records)');
  assert.ok(/is-open/.test((await info(page)).cls), 'the first Escape keeps the field open');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(450);
  assert.ok(!/is-open/.test((await info(page)).cls), 'the second Escape folds it back into the magnifier');

  // A query survives navigation inside the page (pager) and the desktop
  // field stays open while it filters.
  await page.click('#account-detail .trade-search-btn');
  await page.keyboard.type('sell');
  await page.waitForTimeout(300);
  await page.mouse.click(5, 880);
  await page.waitForTimeout(450);
  s = await info(page);
  assert.ok(/is-open/.test(s.cls) && /has-query/.test(s.cls), 'desktop: a field that filters stays open');
  assert.equal((await listed(page)).length, 6);
  await page.close();

  // Header positions never change after clicks (search, filter, selection).
  // Positions relative to the header (clicks may scroll the page).
  const pos = (p) => p.evaluate(() => {
    const h = document.querySelector('.trades-head').getBoundingClientRect();
    return Array.from(document.querySelectorAll('.trades-head > *')).filter(e => e.offsetWidth && !e.classList.contains('trades-head-break')).map(e => {
      const r = e.getBoundingClientRect();
      return (e.getAttribute('data-trade-select-btn') ? 'select' : e.className.split(' ')[0]) + '@' + Math.round(r.left - h.left) + ',' + Math.round(r.top - h.top);
    }).join(' ');
  });
  async function stableHeader(p, label) {
    await p.goto(base + '/account/btc', { waitUntil: 'load' });
    await p.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted);
    await p.evaluate(() => { tradeSearchByAccount = {}; tradeSearchOpenByAccount = {}; tradeTypeFilterByAccount = {}; tradeDateFilterByAccount = {}; render(); });
    const before = await pos(p);
    await p.evaluate(() => setTradeTypeFilter('btc', ['buy', 'sell']));
    assert.equal(await pos(p), before, label + ': applying a filter moves nothing');
    assert.equal(await p.evaluate(() => document.querySelector('.trades-head [data-filter-btn]').textContent), 'Filter', label + ': the Filter label keeps its width');
    assert.ok(await p.evaluate(() => document.querySelector('.trades-head [data-filter-btn]').classList.contains('filter-on')), label + ': an active filter fills the pill');
    await p.click('[data-trade-select-btn]');
    assert.equal(await pos(p), before, label + ': entering selection mode moves nothing');
    await p.evaluate(() => { selectedTrades = { r0: true, r1: true }; syncTradeSelectionUI(); });
    assert.equal(await pos(p), before, label + ': picking records moves nothing');
    const shown = await p.evaluate(() => ({
      action: getComputedStyle(document.querySelector('.trades-head .trade-action-face')).visibility,
      select: getComputedStyle(document.querySelector('.trades-head .trade-select-face')).visibility,
      tab: document.getElementById('select-tab').classList.contains('is-on'),
      count: document.querySelector('#select-tab [data-select-tab-text]').textContent
    }));
    assert.deepEqual(shown, { action: 'visible', select: 'hidden', tab: true, count: '2 selected' }, label + ': picking records turns Select into Action and raises the count tab');
    // The red × inside Action cancels the selection.
    await p.click('[data-trade-select-cancel]');
    const after = await p.evaluate(() => ({ mode: tradeSelectionMode, picked: Object.keys(selectedTrades).length, tab: document.getElementById('select-tab').classList.contains('is-on'), select: getComputedStyle(document.querySelector('.trades-head .trade-select-face')).visibility }));
    assert.deepEqual(after, { mode: false, picked: 0, tab: false, select: 'visible' }, label + ': the × cancels the selection');
    assert.equal(await pos(p), before, label + ': cancelling moves nothing');
    await p.evaluate(() => setTradeTypeFilter('btc', null));
  }
  const desk2 = await open({ viewport: { width: 1200, height: 900 } });
  await stableHeader(desk2, 'desktop');
  await desk2.close();

  // --- Phone ---
  const phone = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.click('#account-detail .trade-search-btn');
  await phone.waitForTimeout(450);
  s = await info(phone);
  const headLeft = await phone.evaluate(() => document.querySelector('.trades-head').getBoundingClientRect().left);
  assert.ok(/is-open/.test(s.cls), 'phone: opens');
  assert.ok(Math.abs(s.boxRight - s.boxW - headLeft) < 2, 'phone: the field spans its row from the start to the magnifier');
  assert.ok(!/opens-right/.test(s.cls), 'phone: the field opens leftwards');
  const rows = await phone.evaluate(() => {
    const t = document.querySelector('.trades-head [data-trade-select-btn]').getBoundingClientRect();
    const f = document.querySelector('.trades-head [data-filter-btn]').getBoundingClientRect();
    const b = document.querySelector('#account-detail .trade-search-box').getBoundingClientRect();
    return { stacked: document.querySelector('.trades-head').classList.contains('search-top'), sameRow: Math.abs((t.top + t.bottom) - (f.top + f.bottom)) < 2, searchAbove: b.bottom <= f.top };
  });
  assert.deepEqual(rows, { stacked: true, sameRow: true, searchAbove: true }, 'phone: the search has its own top row; title + Select share the row with Filter / + Ledger');
  await phone.keyboard.type('sell');
  await phone.waitForTimeout(300);
  await phone.mouse.click(5, 820);
  await phone.waitForTimeout(450);
  s = await info(phone);
  assert.ok(/is-open/.test(s.cls) && /has-query/.test(s.cls), 'phone: a field that filters stays open (Select is on the other row)');
  assert.equal((await listed(phone)).length, 6);
  await stableHeader(phone, 'phone');
  await phone.close();

  // --- Narrow desktop: the field must never open rightwards over Filter.
  // One row when it leaves the field room on the left, else stacked.
  const narrow = await open({ viewport: { width: 721, height: 900 } });
  await narrow.click('#account-detail .trade-search-btn');
  await narrow.waitForTimeout(450);
  s = await info(narrow);
  assert.ok(/is-open/.test(s.cls) && !/opens-right/.test(s.cls) && s.boxW >= 190 && s.boxRight <= s.filterLeft, 'narrow desktop: the field opens leftwards, wide, Filter visible');
  await stableHeader(narrow, 'narrow desktop');
  await narrow.close();
  const wide = await open({ viewport: { width: 1200, height: 900 } });
  assert.equal(await wide.evaluate(() => document.querySelector('.trades-head').classList.contains('search-top')), false, 'desktop: one row when the field has room on the left');
  await wide.close();

  assert.deepEqual(errors, [], 'no page errors');
  await browser.close();
  server.close();
  console.log('browser-record-search: ok');
})().catch((e) => { console.error(e); process.exit(1); });
