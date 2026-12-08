#!/usr/bin/env node
'use strict';
// Fiat exchange through the real form, in a real browser: a cash account
// offers Exchange, the rate is shown live from the two amounts, the record is
// stored as a plain cross-fiat transfer, reads back as Exchange (card pill,
// rate row, official rate and spread) and reopens as Exchange for editing;
// on a phone its pills stay
// clear of the record's button corner. Network blocked except a
// stubbed official RON fixing. All figures are invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-fiat-exchange');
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

const acc = (id, name, ticker) => ({ id, name, ticker, kind: 'cash', createdAt: '2025-01-01T00:00:00.000Z' });
const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo', dateFormat: 'YYYY-MM-DD' },
  accounts: [acc('eur', 'Bank EUR', 'EUR'), acc('eur2', 'Wallet EUR', 'EUR'), acc('ron', 'Bank RON', 'RON')],
  trades: [{ id: 'seed', type: 'income', symbol: 'EUR', qty: 1000, total: 1000, currency: 'EUR', fee: 0, feeCurrency: 'EUR', accountId: 'eur', date: '2025-01-02' }],
  priceOverrides: {}
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-fiat-exchange');
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => {
    // The official RON fixing the arrival locks; everything else is blocked.
    if (r.request().url().indexOf('api.frankfurter.dev/v2/providers/ecb/rate/ron/eur') !== -1) {
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ date: '2025-03-04', base: 'RON', quote: 'EUR', rate: 0.201 }) });
    }
    return r.abort();
  });
  await page.addInitScript((s) => {
    localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
    if (!sessionStorage.getItem('seeded')) { localStorage.setItem('inoculens.v2', s); sessionStorage.setItem('seeded', '1'); }
  }, state);
  await page.goto(base + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted);

  // The cash type list offers Exchange; targets are cash accounts in another fiat only.
  const form = await page.evaluate(() => {
    openPrefillTrade('eur', true, null);
    const side = document.getElementById('t-side');
    const offered = Array.from(side.options).map(o => o.value);
    side.value = 'exchange';
    side.dispatchEvent(new Event('change', { bubbles: true }));
    const targets = Array.from(document.getElementById('t-toaccount').options).map(o => o.value);
    const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
    set('t-qty', '200');
    set('t-toqty', '995.3');
    set('t-date', '2025-03-04');
    const vis = id => !document.getElementById(id).hidden;
    return {
      offered, targets,
      rate: document.getElementById('t-exchange-rate').textContent,
      rateShown: vis('t-exchange-rate'),
      rows: { to: vis('t-toaccount-row'), toqty: vis('t-toqty-row'), recipients: vis('t-recipients'), total: vis('t-total-row'), fee: vis('t-feefiat-row') },
      qtyLabel: document.getElementById('t-qty-label').textContent,
      toqtyLabel: document.getElementById('t-toqty-label').textContent
    };
  });
  assert.deepEqual(form.offered, ['income', 'expense', 'transfer', 'exchange']);
  assert.deepEqual(form.targets, ['ron'], 'only the other-fiat cash account');
  assert.ok(form.rateShown);
  assert.match(form.rate, /1 EUR = 4\.9765 RON/);
  assert.match(form.rate, /1 RON = 0\.200944 EUR/);
  assert.deepEqual(form.rows, { to: true, toqty: true, recipients: false, total: false, fee: false });
  assert.match(form.qtyLabel, /You send \(in EUR\)/);
  assert.match(form.toqtyLabel, /You receive \(in RON\)/);

  // Official comparison: the RON fixing of the record date (stubbed 0.201
  // RON→EUR, so 1 EUR = 4.97512 RON); 995.3 received beats it slightly.
  await page.waitForFunction(() => /^Official:/.test(document.getElementById('t-exchange-official').textContent), null, { timeout: 15000 })
    .catch(async () => { throw new Error('no official line: ' + await page.evaluate(() => document.getElementById('t-exchange-official').textContent)); });
  const official = await page.evaluate(() => document.getElementById('t-exchange-official').textContent);
  assert.match(official, /1 EUR = 4\.97512 RON \(ECB 2025-03-04\)/);
  assert.match(official, /Spread: −0\.03% · 0\.28 RON more than at the official rate/);
  // A worse deal reads as a positive spread, live as the amount changes.
  const worse = await page.evaluate(() => {
    const e = document.getElementById('t-toqty'); e.value = '990'; e.dispatchEvent(new Event('input', { bubbles: true }));
    const txt = document.getElementById('t-exchange-official').textContent;
    e.value = '995.3'; e.dispatchEvent(new Event('input', { bubbles: true }));
    return txt;
  });
  assert.match(worse, /Spread: 0\.50% · 5\.02 RON less than at the official rate/);

  // Save. The RON arrival locks its own official fixing; the network is
  // blocked, so that day's rate is seeded into the FX cache.
  async function save() {
    const before = await page.evaluate(() => JSON.stringify(loadState().trades));
    await page.evaluate(() => document.getElementById('t-submit').click());
    await page.waitForFunction((b) => !tradeSubmitBusy && JSON.stringify(loadState().trades) !== b, before, { timeout: 20000 })
      .catch(async () => { throw new Error('not saved: ' + await page.evaluate(() => document.getElementById('t-error').textContent + ' | ' + ((document.getElementById('banner') || {}).textContent || ''))); });
  }
  await page.evaluate(() => { cacheRate('2025-03-04', 'RON', 'EUR', 0.201, 'ECB'); saveFxCache(); });
  await save();
  let ex = await page.evaluate(() => loadState().trades.find(t => t.type === 'transfer'));
  assert.equal(ex.accountId, 'eur');
  assert.equal(ex.symbol, 'EUR');
  assert.equal(Number(ex.qty), 200);
  assert.equal(Number(ex.networkFee), 0);
  assert.equal(ex.outputs.length, 1);
  assert.equal(ex.outputs[0].toAccountId, 'ron');
  assert.equal(Number(ex.outputs[0].toQty), 995.3);
  assert.equal(ex.outputs[0].toSymbol, 'RON');
  assert.ok(!ex.sources && !ex.selfQty, 'plain shape: ' + JSON.stringify(ex));
  assert.equal(await page.evaluate((t) => isValidImportTrade(t, ['eur', 'eur2', 'ron']), ex), true, 'export/import keeps it');

  const books = await page.evaluate(() => ({ eur: cashBalance(loadState().trades, 'eur', 'EUR').native, ron: cashBalance(loadState().trades, 'ron', 'RON').native, ui: tradeUiType(loadState().trades.find(t => t.type === 'transfer')) }));
  assert.equal(books.ui, 'exchange');
  assert.ok(Math.abs(books.eur - 800) < 1e-9, 'EUR left: ' + books.eur);
  assert.ok(Math.abs(books.ron - 995.3) < 1e-9, 'RON arrived: ' + books.ron);

  // The record card says Exchange and shows the rate the owner got.
  await page.evaluate(() => { navTo('eur'); render(); });
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.side')).some(e => e.textContent === 'Exchange'));
  const card = await page.evaluate(() => {
    const row = document.querySelector('.rate-line[data-label="Exchange rate"] .stat-val');
    return row ? row.textContent : '';
  });
  assert.match(card, /1 EUR = 4\.9765 RON/);
  const cardOfficial = await page.evaluate(() => {
    const v = l => { const r = document.querySelector('.rate-line[data-label="' + l + '"] .stat-val'); return r ? r.textContent : ''; };
    return { official: v('ECB rate'), spread: v('Spread') };
  });
  assert.equal(cardOfficial.official, '1 EUR = 4.97512 RON', 'booked official rate, from the frozen locks');
  assert.equal(cardOfficial.spread, '−0.03% · gained 0.28 RON');

  // Edit: reopens as Exchange with both amounts; a new received amount saves.
  const reopened = await page.evaluate((id) => {
    openEditTrade(id);
    return { side: document.getElementById('t-side').value, to: document.getElementById('t-toaccount').value, qty: document.getElementById('t-qty').value, toqty: document.getElementById('t-toqty').value, rate: document.getElementById('t-exchange-rate').textContent };
  }, ex.id);
  assert.deepEqual([reopened.side, reopened.to, reopened.qty, reopened.toqty], ['exchange', 'ron', '200', '995.3']);
  assert.match(reopened.rate, /4\.9765/);
  await page.evaluate(() => { const e = document.getElementById('t-toqty'); e.value = '1000'; e.dispatchEvent(new Event('input', { bubbles: true })); });
  await save();
  ex = await page.evaluate(() => loadState().trades.find(t => t.type === 'transfer'));
  assert.equal(Number(ex.outputs[0].toQty), 1000);
  assert.equal(await page.evaluate(() => loadState().trades.length), 2, 'edited in place');

  // Same-fiat transfers stay Transfers.
  assert.equal(await page.evaluate(() => tradeUiType({ type: 'transfer', symbol: 'EUR', qty: 5, accountId: 'eur', outputs: [{ toAccountId: 'eur2', qty: 5 }] })), 'transfer');

  // Phone head: the type pill and the record # never run under the pinned
  // ▾ ✎ 🗑 corner, and the # sits above the route title.
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => { navTo('eur'); render(); });
    await page.waitForTimeout(400);
    const heads = await page.evaluate(() => Array.from(document.querySelectorAll('#account-detail .trade-head')).map(h => {
      const r = el => el ? el.getBoundingClientRect() : null;
      const c = r(h.querySelector('.trade-actions')), side = r(h.querySelector('.side')), id = r(h.querySelector('.trade-id')), what = r(h.querySelector('.trade-what'));
      const hits = b => !!(b && c && b.right > c.left + 0.5 && b.top < c.bottom - 0.5);
      return { type: h.querySelector('.side').textContent, sideHits: hits(side), idHits: hits(id), idAbove: !(id && what) || id.bottom <= what.top + 1 };
    }));
    assert.ok(heads.length >= 2, 'cards rendered at ' + width);
    heads.forEach(h => assert.deepEqual([h.sideHits, h.idHits, h.idAbove], [false, false, true], width + 'px ' + h.type));
  }

  assert.deepEqual(errors, []);
  await browser.close();
  server.close();
  console.log('browser-fiat-exchange: OK');
})().catch(e => { console.error(e); process.exit(1); });
