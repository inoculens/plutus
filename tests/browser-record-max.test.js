#!/usr/bin/env node
'use strict';
// The Max buttons of the record form, in a real browser: shown only for
// amounts that leave an account (sell, swap, expense, exchange, handover, a
// transfer's sources), for coins, shares, fiat and Lightning. Max saves as is,
// follows a new date or account until the amount is typed, explains why it is
// less than the balance, and fits on phones. Network blocked; figures invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-record-max');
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
const acc = (id, name, ticker, kind, more) => Object.assign({ id, name, ticker, kind, createdAt: at }, more);
const lock = { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false };
let n = 0;
const rec = (type, accountId, symbol, qty, date, more) => Object.assign({ id: 'r' + (++n), type, symbol, qty, total: type === 'transfer' ? 0 : 100, currency: 'EUR', date, fee: 0, feeCurrency: 'EUR', note: '', fxLock: lock, accountId, createdAt: at }, more);
const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo' },
  accounts: [
    acc('btc', 'Vault', 'BTC', 'crypto'), acc('btc2', 'Spare', 'BTC', 'crypto'), acc('eth', 'Ether', 'ETH', 'crypto'), acc('voo', 'Shares', 'VOO', 'stock'),
    acc('cash', 'Bank', 'EUR', 'cash'), acc('usd', 'Dollars', 'USD', 'cash'), acc('ln', 'Phoenix', 'BTC', 'crypto', { lightning: { parentId: 'btc', custodial: true, channels: [] } })
  ],
  trades: [
    rec('buy', 'btc', 'BTC', 1, '2025-01-10'),
    rec('sell', 'btc', 'BTC', 0.6, '2025-03-10', { id: 'late' }),
    rec('custody-in', 'btc', 'BTC', 0.25, '2025-01-11', { total: 0 }),
    rec('buy', 'btc2', 'BTC', 0.3, '2025-01-10'),
    rec('buy', 'eth', 'ETH', 0.2078, '2025-01-10'), rec('buy', 'eth', 'ETH', 0.3879, '2025-01-11'), rec('buy', 'eth', 'ETH', 0.2382, '2025-01-12'),
    rec('buy', 'voo', 'VOO', 12.5, '2025-01-10'),
    rec('income', 'cash', 'EUR', 1000.5, '2025-01-10', { total: 1000.5 }), rec('income', 'cash', 'EUR', 500, '2025-02-10', { total: 500 }),
    rec('income', 'ln', 'BTC', '0.00012345678', '2025-01-10'),
    rec('sell', 'btc2', 'BTC', 0.1, '2025-02-10', { id: 'sw1', swapId: 'S' }), rec('buy', 'eth', 'ETH', 1.5, '2025-02-10', { id: 'sw2', swapId: 'S' })
  ],
  priceOverrides: { BTC: { price: 30000, vs: 'EUR' }, ETH: { price: 2000, vs: 'EUR' }, VOO: { price: 500, vs: 'EUR' } }
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-record-max');
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
  await page.addInitScript((s) => {
    localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
    if (!sessionStorage.getItem('seeded')) { localStorage.setItem('inoculens.v2', s); sessionStorage.setItem('seeded', '1'); }
  }, state);
  await page.goto(base + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted);
  await page.waitForSelector('#app-loader', { state: 'hidden' }).catch(() => {});
  const shot = (name) => process.env.SHOTS ? page.screenshot({ path: path.join(process.env.SHOTS, name + '.png') }) : null;
  const reset = () => page.evaluate(() => { try { closeDialog('trade-dialog'); } catch (e) { /* closed */ } });
  async function open(id, type) {
    await reset();
    await page.evaluate(([a, t]) => {
      openPrefillTrade(a, false);
      const s = document.getElementById('t-side');
      s.value = t;
      s.dispatchEvent(new Event('change', { bubbles: true }));
    }, [id, type]);
  }
  // What the box shows (in a Lightning wallet the value property reads BTC).
  const shown = (sel) => page.$eval(sel || '#t-qty', el => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').get.call(el));
  const note = () => page.$eval('#t-qty-max-note', el => el.hidden ? '' : el.textContent);
  const error = () => page.$eval('#t-error', el => el.textContent);
  const fields = (f) => page.evaluate((v) => Object.keys(v).forEach(id => {
    const el = document.getElementById(id); el.value = v[id];
    el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
  }), f);
  const date = (d) => fields({ 't-date': d });
  // Saves and returns the new records.
  async function save() {
    const before = await page.evaluate(() => loadState().trades.map(t => t.id));
    await page.click('#t-submit');
    await page.waitForFunction(() => !tradeSubmitBusy && (!document.getElementById('trade-dialog').open || document.getElementById('t-error').textContent));
    assert.equal(await error(), '');
    return (await page.evaluate(() => loadState().trades)).filter(t => before.indexOf(t.id) === -1);
  }

  // --- Where Max is offered ---
  const offered = {};
  for (const [id, types] of [['btc', ['buy', 'sell', 'transfer', 'income', 'expense', 'custody-in', 'custody-out', 'swap']], ['voo', ['buy', 'sell']], ['cash', ['income', 'expense', 'transfer', 'exchange']]]) {
    for (const t of types) { await open(id, t); offered[id + ' ' + t] = await page.isVisible('#t-qty-max') + '/' + await page.isVisible('.src-max'); }
  }
  const qty = 'true/false', none = 'false/false', source = 'false/true';
  assert.deepEqual(offered, {
    'btc buy': none, 'btc sell': qty, 'btc transfer': source, 'btc income': none, 'btc expense': qty, 'btc custody-in': none, 'btc custody-out': qty, 'btc swap': qty,
    'voo buy': none, 'voo sell': qty, 'cash income': none, 'cash expense': qty, 'cash transfer': source, 'cash exchange': qty
  });

  // --- Sell everything: coins with rounding-prone buys, and shares ---
  await open('eth', 'sell');
  await page.click('#t-qty-max');
  assert.equal(await shown(), '2.3339');
  assert.equal(await note(), '');
  await shot('1-sell');
  await fields({ 't-total': '5000' });
  assert.equal(Number((await save())[0].qty), 2.3339);
  assert.equal(await page.evaluate(() => Number(exactQtyHeldString(loadState().trades, 'eth', 'ETH'))), 0);
  await open('eth', 'sell');
  await page.click('#t-qty-max');
  assert.match(await error(), /^Ether holds no ETH on /);
  assert.equal(await shown(), '');
  await open('voo', 'sell');
  await page.click('#t-qty-max');
  await fields({ 't-total': '6000' });
  assert.equal(Number((await save())[0].qty), 12.5);

  // --- The date sits below: Max follows it, and says why it is less ---
  await open('btc', 'sell');
  await page.click('#t-qty-max');
  assert.equal(await shown(), '0.4');
  assert.match(await note(), /0\.25 BTC held for others is left out\.$/);
  await date('15/02/2025');
  assert.equal(await shown(), '0.4');
  assert.match(await note(), /^Held on 15\/02\/2025: 1 BTC\. Later records use 0\.6 BTC of it\. 0\.25/);
  await shot('2-later-records');
  await date('01/01/2025');
  assert.equal(await shown(), '');
  assert.match(await note(), /^Vault holds no BTC on 01\/01\/2025\.$/);
  await date('10/01/2025');
  assert.equal(await shown(), '0.4');
  await page.selectOption('#t-account', 'btc2');
  assert.equal(await shown(), '0.2');
  await page.fill('#t-qty', '0.05');
  await date('15/02/2025');
  assert.equal(await shown(), '0.05', 'a typed amount is never replaced');
  await page.click('#t-qty-max');
  await page.selectOption('#t-side', 'buy');
  await date('16/02/2025');
  assert.deepEqual([await shown(), await note()], ['0.2', '']);
  await reset();
  await page.evaluate(() => openPrefillTrade('btc', true, 'sell'));
  assert.deepEqual([await shown(), await note()], ['', ''], 'the next record starts empty');
  await fields({ 't-date': '99/99/2025' });
  await page.click('#t-qty-max');
  assert.match(await error(), /^Enter a valid date first/);

  // --- Backdated, saved: the later sale stays funded ---
  await open('btc', 'expense');
  await page.click('#t-qty-max');
  await date('15/02/2025');
  assert.equal(Number((await save())[0].qty), 0.4);
  await open('btc', 'custody-out');
  await page.click('#t-qty-max');
  assert.equal(await shown(), '0.25', 'all that is held for others');
  assert.equal(Number((await save())[0].qty), 0.25);

  // --- Swap: new, then edited (its own two legs do not count) ---
  await open('btc2', 'swap');
  await page.selectOption('#t-toaccount', 'eth');
  await page.click('#t-qty-max');
  assert.equal(await shown(), '0.2');
  await page.evaluate(() => closeDialog('trade-dialog'));
  for (const leg of ['sw1', 'sw2']) {
    await page.evaluate((id) => openEditTrade(id), leg);
    assert.equal(await shown(), '0.1');
    await page.click('#t-qty-max');
    assert.equal(await shown(), '0.3');
    await reset();
  }
  await page.evaluate(() => openEditTrade('late'));
  await page.click('#t-qty-max');
  assert.equal(await shown(), '0.6', 'the expense of February is spent');
  await reset();

  // --- Fiat: exchange and expense ---
  await open('cash', 'exchange');
  await page.click('#t-qty-max');
  assert.equal(await shown(), '1500.5');
  await fields({ 't-toqty': '1600', 't-date': '20/01/2025' });
  assert.equal(await shown(), '1000.5');
  assert.match(await page.textContent('#t-exchange-rate'), /1\.599/);
  await fields({ 't-side': 'expense' });
  assert.equal(await shown(), '1000.5');
  assert.equal(Number((await save())[0].qty), 1000.5);

  // --- Transfer: each source on its own, following the date too ---
  await open('btc2', 'transfer');
  await page.click('.src-max');
  assert.equal(await shown('.src-qty'), '0.2');
  await date('15/01/2025');
  assert.equal(await shown('.src-qty'), '0.2');
  assert.match(await page.textContent('.src-row .max-note'), /^Held on 15\/01\/2025: 0\.3 BTC\. Later records use 0\.1 BTC of it\.$/);
  assert.equal(await page.inputValue('#t-qty'), '0.2', 'the total follows');
  await shot('3-transfer');
  await date('01/01/2025');
  assert.equal(await shown('.src-qty'), '');

  // --- Lightning: in sats, to the millisat ---
  await open('ln', 'expense');
  await page.click('#t-qty-max');
  assert.equal(await shown(), '12345.678');
  assert.equal(String((await save())[0].qty), '0.00012345678');

  // --- Lending: everything not lent out yet, and Max leaves out what is ---
  await page.evaluate(() => openStakeRewardDialog('cash'));
  await page.click('.stake-type-toggle button[data-type="lending"]');
  await page.click('#stake-reward-principal-max');
  assert.equal(await page.inputValue('#stake-reward-principal'), '500');
  assert.equal(await page.inputValue('#stake-reward-balance'), '500', 'the total owed follows');
  await shot('4-lending');
  await page.fill('#stake-reward-name', 'Loan');
  await page.fill('#stake-reward-principal', '200');
  await page.click('#stake-reward-save');
  await page.waitForSelector('#stake-reward-dialog', { state: 'hidden' });
  await open('cash', 'expense');
  await page.click('#t-qty-max');
  assert.equal(await shown(), '300');
  assert.match(await note(), /200 EUR is lent out\.$/);

  // --- Phones: on one line, inside the dialog ---
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [id, type, input, btn] of [['btc2', 'sell', '#t-qty', '#t-qty-max'], ['btc2', 'transfer', '.src-qty', '.src-max']]) {
      await open(id, type);
      await page.click(btn);
      await date('15/01/2025');
      const box = await page.evaluate(([i, b]) => {
        const r = (s) => document.querySelector(s).getBoundingClientRect();
        const a = r(i), c = r(b), f = r('#trade-form');
        return { line: Math.abs(a.top - c.top) < 2 && Math.abs(a.height - c.height) < 2, apart: c.left >= a.right, inside: c.right <= f.right + 0.5, tall: c.height >= 40, wide: document.querySelector('#trade-form').scrollWidth <= document.querySelector('#trade-form').clientWidth };
      }, [input, btn]);
      await shot('phone-' + width + '-' + type);
      assert.deepEqual(box, { line: true, apart: true, inside: true, tall: true, wide: true }, width + ' ' + type);
    }
  }

  assert.deepEqual(errors, []);
  await browser.close();
  server.close();
  console.log('browser-record-max: OK');
})().catch(e => { console.error(e); process.exit(1); });
