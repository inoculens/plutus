#!/usr/bin/env node
'use strict';
// The bell and its list in a real browser: an alert pops up, counts on the
// bell and stays in the list; a silent one does neither but is listed; a
// field hint is not kept; details, removing, clearing, reload, and the header
// on phone and desktop. Network blocked; invented data.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-notifications');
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
// Everything priced by overrides: the app itself has nothing to report.
const lock = { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false };
const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo', dateFormat: 'YYYY-MM-DD' },
  accounts: [{ id: 'cash', name: 'Cash', ticker: 'EUR', kind: 'cash', createdAt: '2025-01-01T00:00:00.000Z' }],
  trades: [{ id: 't1', type: 'income', symbol: 'EUR', qty: 100, total: 100, currency: 'EUR', date: '2025-01-02', fee: 0, feeCurrency: 'EUR', note: '', fxLock: lock, accountId: 'cash', createdAt: '2025-01-02T00:00:00.000Z' }],
  priceOverrides: {}
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-notifications');
  for (const [name, viewport] of [['phone', { width: 390, height: 844 }], ['small phone', { width: 320, height: 640 }], ['mid phone', { width: 360, height: 740 }], ['desktop', { width: 1280, height: 900 }]]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
    await page.addInitScript(s => {
      localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
      if (!localStorage.getItem('inoculens.v2')) localStorage.setItem('inoculens.v2', s);
    }, state);
    const open = async () => {
      await page.goto(base + '/', { waitUntil: 'load' });
      await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted);
      await page.waitForSelector('#app-loader', { state: 'hidden' }).catch(() => {});
    };
    await open();
    await page.evaluate(() => { notifClearAll(); clearBanner(); document.getElementById('tb-sync').hidden = false; });

    // Header: the bell sits right of the cloud, same row, nothing overflows.
    const box = await page.evaluate(() => {
      const r = id => document.getElementById(id).getBoundingClientRect();
      const c = r('tb-sync'), b = r('tb-bell');
      return { gap: b.left - c.right, dy: Math.abs(b.top - c.top), right: b.right, w: innerWidth, over: document.documentElement.scrollWidth - innerWidth };
    });
    assert.ok(box.gap > 0 && box.gap < 20 && box.dy < 1, name + ': the bell is next to the cloud ' + JSON.stringify(box));
    assert.ok(box.right <= box.w && box.over <= 0, name + ': the header fits ' + JSON.stringify(box));
    // The bell's picture loads and sits in the middle of its button.
    const pic = await page.evaluate(() => {
      const i = document.getElementById('tb-bell-img'), r = i.getBoundingClientRect(), b = document.getElementById('tb-bell').getBoundingClientRect();
      return { loaded: i.naturalWidth > 0, dx: Math.abs(r.left + r.right - b.left - b.right) / 2, dy: Math.abs(r.top + r.bottom - b.top - b.bottom) / 2 };
    });
    assert.ok(pic.loaded && pic.dx < 1 && pic.dy < 1, name + ': the bell picture is shown centred ' + JSON.stringify(pic));
    assert.equal(await page.isVisible('#tb-bell-count'), false, name + ': no count when nothing is unread');

    // Silent: listed only.
    await page.evaluate(() => { notifySilent('k', 'Old text'); notifySilent('k', 'COVAL has not traded lately.', { title: 'COVAL', lines: ['Last traded price from yesterday.'] }); });
    assert.equal(await page.isVisible('#banner'), false, name + ': a silent notification never pops up');
    assert.equal(await page.isVisible('#tb-bell-count'), false, name + ': nor counts');
    // Alerts: banner + count. A field hint only pops up.
    await page.evaluate(() => { showBanner('Ticker is required (e.g. BTC).'); });
    assert.equal(await page.isVisible('#tb-bell-count'), false, name + ': a field hint is not kept');
    await page.evaluate(() => { showBanner('Sync failed.', 'error', { title: 'Sync', lines: ['<b>timeout</b>'] }); showBanner('Pulled newer changes.', 'info'); });
    assert.equal(await page.isVisible('#banner'), true, name + ': an alert pops up as before');
    assert.equal(await page.textContent('#tb-bell-count'), '2');
    await page.evaluate(() => clearBanner());

    await page.click('#tb-bell');
    const texts = sel => page.$$eval(sel + ' .notif-text', els => els.map(e => e.textContent));
    assert.deepEqual((await texts('#notif-alerts')).sort(), ['Pulled newer changes.', 'Sync failed.']);
    assert.deepEqual(await texts('#notif-silent'), ['COVAL has not traded lately.'], name + ': the same one was replaced');
    assert.equal(await page.isVisible('#tb-bell-count'), false, name + ': opening the list reads them');
    await page.click('#notif-alerts .notif-item:has-text("Sync failed.") [data-notif-more]');
    assert.equal(await page.textContent('#error-dialog-list li'), '<b>timeout</b>', name + ': the details, as text');
    await page.click('#error-dialog [data-close]');
    if (process.env.PLUTUS_SHOTS) await page.screenshot({ path: path.join(process.env.PLUTUS_SHOTS, 'notif-' + name.replace(' ', '-') + '.png') });
    await page.click('#notif-alerts .notif-item:has-text("Sync failed.") [data-notif-dismiss]');
    assert.deepEqual(await texts('#notif-alerts'), ['Pulled newer changes.']);
    await page.click('#notif-dialog [data-close]');

    await open();
    await page.click('#tb-bell');
    assert.equal((await texts('#notif-dialog')).length, 2, name + ': kept after a reload');
    await page.click('#notif-clear');
    assert.equal(await page.isVisible('#notif-empty'), true);
    assert.equal(await page.isVisible('#notif-clear'), false);
    await page.click('#notif-dialog [data-close]');
    // Inside Settings the message shows in the dialog; it is filed once.
    await page.evaluate(() => { openDialog('settings-dialog'); showBanner('Import failed.', 'error', { lines: ['x'] }); closeDialog('settings-dialog'); });
    assert.equal(await page.evaluate(() => notifAll().length), 1, name + ': filed once');
    assert.deepEqual(errors, [], name + ': no page errors');
    if (process.env.PLUTUS_SHOTS) await page.screenshot({ path: path.join(process.env.PLUTUS_SHOTS, 'bell-' + name.replace(' ', '-') + '.png') });
    await context.close();
  }
  await browser.close();
  server.close();
  console.log('browser-notifications: OK');
})().catch(e => { console.error(e); process.exit(1); });
