#!/usr/bin/env node
'use strict';
// The Duplicate button on a record card, in a real browser: it opens the Add
// record form filled from the record, stores nothing until saved, and saves a
// NEW record (new id and FIFO #) with the same values: buy, swap (both legs),
// transfer with recipients, cash income with a ledger. The original never
// changes. A transaction ID on both records asks first, every time; an
// oversell is refused; the attachment is shared by content. Lightning channel
// and routing records are copied as new events, old cash buys as income: every
// card has the button. On phones the four buttons stay on one line, clear of
// the pills. Network blocked; all figures are invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-record-duplicate');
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

const H1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const file = { name: 'receipt.pdf', mime: 'application/pdf', size: 12, hash: 'ab'.repeat(32) };
const at = '2025-01-01T00:00:00.000Z';
const acc = (id, name, ticker, kind) => ({ id, name, ticker, kind, createdAt: at });
const lock = { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false };
const rec = (o) => Object.assign({ total: 0, currency: 'EUR', fee: 0, feeCurrency: 'EUR', note: '', fxLock: lock, createdAt: at }, o);
const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo', dateFormat: 'YYYY-MM-DD' },
  accounts: [acc('btc', 'BTC main', 'BTC', 'crypto'), acc('btc2', 'BTC cold', 'BTC', 'crypto'), acc('eth', 'ETH', 'ETH', 'crypto'), acc('cash', 'Bank', 'EUR', 'cash')],
  trades: [
    rec({ id: 'plain', type: 'buy', symbol: 'BTC', qty: 1, total: 20000, fee: 5, date: '2025-01-10', accountId: 'btc', note: 'monthly', attachment: file, execLock: { price: 19999, vs: 'EUR', source: 'manual' } }),
    rec({ id: 'hash', type: 'buy', symbol: 'BTC', qty: 0.5, total: 9000, date: '2025-01-11', accountId: 'btc', txid: H1 }),
    rec({ id: 'sellall', type: 'sell', symbol: 'BTC', qty: 1.2, total: 30000, date: '2025-01-12', accountId: 'btc', txid: 'sell-ref' }),
    rec({ id: 'sw1', type: 'sell', symbol: 'BTC', qty: 0.01, total: 240, date: '2025-02-10', accountId: 'btc', swapId: 'S', txid: 'out-1' }),
    rec({ id: 'sw2', type: 'buy', symbol: 'ETH', qty: 0.15, total: 240, date: '2025-02-10', accountId: 'eth', swapId: 'S', txid: 'in-1' }),
    rec({ id: 'move', type: 'transfer', symbol: 'BTC', qty: 0.0501, networkFee: 0.0001, date: '2025-03-01', accountId: 'btc', outputs: [{ toAccountId: 'btc2', qty: 0.03 }, { label: 'Shop', qty: 0.02, spend: true }] }),
    rec({ id: 'inc', type: 'income', symbol: 'EUR', qty: 1000, total: 1000, date: '2025-04-01', accountId: 'cash', ledger: '100', ledgerLabel: 'Sales' }),
    rec({ id: 'oldcash', type: 'buy', symbol: 'EUR', qty: 10, total: 10, date: '2025-04-02', accountId: 'cash' })
  ],
  priceOverrides: { BTC: { price: 30000, vs: 'EUR' }, ETH: { price: 2000, vs: 'EUR' } }
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-record-duplicate');
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
  await page.addInitScript((s) => {
    localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
    if (!sessionStorage.getItem('seeded')) { localStorage.setItem('inoculens.v2', s); sessionStorage.setItem('seeded', '1'); }
  }, state);
  const shot = (name) => process.env.SHOTS ? page.screenshot({ path: path.join(process.env.SHOTS, name + '.png') }) : null;
  const trades = () => page.evaluate(() => loadState().trades);
  async function openAccount(id) {
    await page.goto(base + '/account/' + id, { waitUntil: 'load' });
    await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted);
    await page.waitForSelector('.trade-block');
    await page.waitForSelector('#app-loader', { state: 'hidden' }).catch(() => {});
  }
  async function duplicate(id) {
    await page.click('[data-trade="' + id + '"] .trade-copy');
    await page.waitForSelector('#trade-dialog[open]');
  }
  // Presses Add record and returns the records that were not there before.
  async function save(before) {
    await page.click('#t-submit');
    await page.waitForFunction((n) => !tradeSubmitBusy && loadState().trades.length > n, before.length);
    await page.waitForSelector('#trade-dialog', { state: 'hidden' });
    const now = await trades();
    const known = new Set(before.map(t => t.id));
    assert.deepEqual(now.filter(t => known.has(t.id) && t.id !== 'hash'), before.filter(t => t.id !== 'hash'), 'stored records unchanged');
    return now.filter(t => !known.has(t.id));
  }
  const num = (id) => page.evaluate((i) => tradeDisplayId(i), id);
  const bare = (t, drop) => { const o = Object.assign({}, t); ['id', 'createdAt', 'swapId', 'note'].concat(drop || []).forEach(k => delete o[k]); return o; };

  // --- Buy: right after Edit, prefilled, nothing stored until saved ---
  await openAccount('btc');
  assert.deepEqual(await page.$$eval('[data-trade="plain"] .trade-actions button', bs => bs.map(b => b.className.match(/trade-\w+/)[0])), ['trade-more', 'trade-edit', 'trade-copy', 'trade-del']);
  await shot('1-desktop');
  let before = await trades();
  await duplicate('plain');
  assert.equal(await page.textContent('#trade-dialog-title'), 'Duplicate record');
  assert.equal(await page.textContent('#t-submit'), 'Add record');
  assert.match(await page.textContent('#t-attach-cur'), /receipt\.pdf/);
  await shot('2-form');
  assert.equal((await trades()).length, before.length, 'opening stores nothing');
  let made = await save(before);
  assert.equal(made.length, 1);
  assert.deepEqual(bare(made[0]), bare(before.find(t => t.id === 'plain')), 'same values, attachment and manual price included');
  const nums = await page.evaluate((id) => [tradeDisplayId('plain'), tradeDisplayId(id)], made[0].id);
  assert.notEqual(nums[0], nums[1], 'its own FIFO #');
  assert.equal(await page.textContent('[data-trade="' + made[0].id + '"] .trade-id'), nums[1]);

  // --- The note names the original, then keeps its text; it never stacks ---
  assert.equal(made[0].note, 'Duplicate of ' + nums[0] + ' · monthly');
  assert.match(await page.textContent('[data-trade="' + made[0].id + '"] .note-clamp'), /^Duplicate of #[0-9A-F]{6} · monthly$/);
  await duplicate(made[0].id);
  assert.equal(await page.inputValue('#t-note'), 'Duplicate of ' + nums[1] + ' · monthly');
  await page.evaluate(() => closeDialog('trade-dialog'));
  await page.evaluate(() => openEditTrade('plain'));
  assert.equal(await page.inputValue('#t-note'), 'monthly', 'editing adds nothing');
  await page.evaluate(() => closeDialog('trade-dialog'));

  // --- The next Add record starts empty ---
  await page.evaluate(() => openPrefillTrade('btc', true));
  assert.deepEqual(await page.evaluate(() => [uiVal('t-qty', ''), uiVal('t-note', ''), document.getElementById('t-attach-cur').hidden, document.getElementById('trade-dialog-title').textContent]), ['', '', true, 'Add record']);
  await page.evaluate(() => closeDialog('trade-dialog'));

  // --- Attachment removed in the copy only ---
  before = await trades();
  await duplicate('plain');
  await page.evaluate(() => { document.getElementById('t-attach-remove').click(); });
  made = await save(before);
  assert.equal(made[0].attachment, undefined);

  // --- Transaction ID already used: asks; Cancel stores nothing ---
  before = await trades();
  await duplicate('hash');
  assert.equal(await page.inputValue('#t-txid'), H1);
  assert.equal(await page.inputValue('#t-manual-price'), '', 'the global price override is not frozen into the copy');
  await page.click('#t-submit');
  await page.waitForSelector('#txdup-dialog[open]');
  await shot('3-tx-warning');
  await page.evaluate(() => document.getElementById('txdup-dialog').close());
  assert.equal((await trades()).length, before.length);
  await page.click('#t-submit');
  await page.waitForSelector('#txdup-dialog[open]');
  await page.click('#txdup-toggle');
  await page.waitForFunction((n) => !tradeSubmitBusy && loadState().trades.length > n, before.length);
  assert.equal((await trades()).filter(t => t.txid === H1 && t.txidDupOk === true).length, 2, 'both marked as confirmed');

  // --- Oversell refused; an abandoned confirmation does not carry over ---
  before = await trades();
  for (let i = 0; i < 2; i++) {
    await openAccountIfNeeded();
    await duplicate('sellall');
    await page.evaluate(() => { const q = document.getElementById('t-qty'); q.value = '50'; q.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.click('#t-submit');
    await page.waitForSelector('#txdup-dialog[open]', { timeout: 5000 });
    await page.click('#txdup-toggle');
    await page.waitForFunction(() => /oversell/.test(document.getElementById('t-error').textContent));
    await page.evaluate(() => closeDialog('trade-dialog'));
  }
  assert.equal((await trades()).length, before.length);
  async function openAccountIfNeeded() { if (!(await page.$('[data-trade="sellall"]'))) await openAccount('btc'); }

  // --- Swap: a second, separate pair (new hashes typed: no question) ---
  before = await trades();
  await duplicate('sw1');
  assert.equal(await page.textContent('#trade-dialog-title'), 'Duplicate swap');
  assert.deepEqual([await page.inputValue('#t-txid'), await page.inputValue('#t-txid-to')], ['out-1', 'in-1']);
  await page.evaluate(() => { uiSetVal('t-txid', 'out-2'); uiSetVal('t-txid-to', 'in-2'); });
  made = await save(before);
  assert.equal(made.length, 2);
  assert.equal(made[0].swapId, made[1].swapId);
  assert.notEqual(made[0].swapId, 'S');
  for (const [type, id, tx] of [['sell', 'sw1', 'out-2'], ['buy', 'sw2', 'in-2']]) {
    const m = made.find(t => t.type === type);
    assert.equal(m.txid, tx);
    assert.equal(m.note, 'Duplicate of ' + await num('sw1'), 'no note on the original: the reference alone, on both legs');
    assert.deepEqual(bare(m, ['txid', 'execLock']), bare(before.find(t => t.id === id), ['txid', 'execLock']));
  }

  // --- Transfer with two recipients ---
  before = await trades();
  await duplicate('move');
  made = await save(before);
  const move = before.find(t => t.id === 'move');
  assert.equal(made.length, 1);
  assert.deepEqual([made[0].type, made[0].accountId, Number(made[0].qty), Number(made[0].networkFee), made[0].date], ['transfer', 'btc', 0.0501, 0.0001, move.date]);
  assert.deepEqual(made[0].outputs.map(o => [o.toAccountId || o.label, Number(o.qty)]), [['btc2', 0.03], ['Shop', 0.02]]);

  // --- Cash: income keeps its ledger; an old cash buy is copied as income ---
  await openAccount('cash');
  before = await trades();
  await duplicate('inc');
  made = await save(before);
  assert.deepEqual(bare(made[0]), bare(before.find(t => t.id === 'inc')));

  await openAccount('cash');
  before = await trades();
  await duplicate('oldcash');
  made = await save(before);
  assert.deepEqual([made[0].type, made[0].accountId, Number(made[0].qty), made[0].date], ['income', 'cash', 10, '2025-04-02']);

  // --- Lightning: opens, splices, closes and routing shares are cards like
  // any other (most read TRANSFER): the copy is a new event of its own ---
  const TX = (c) => c.repeat(64);
  const ln = await page.evaluate(([t1, t2]) => {
    const st = loadState();
    const must = (r) => { if (r.error) throw new Error(r.error); return r; };
    const o1 = must(lightningOpenChannel(st, { parentId: 'btc', funder: 'self', date: '2025-05-01', amountSats: '1000000', onchainFeeSats: '1500', lnFeeSats: '100', fundingTxid: t1, fundingVout: '0', peer: 'ACINQ', node: 'home', note: 'first' }));
    const o2 = must(lightningOpenChannel(st, { parentId: 'btc', funder: 'self', date: '2025-05-02', amountSats: '500000', onchainFeeSats: '500', fundingTxid: t2, fundingVout: '0', peer: 'Boltz', node: 'home', walletId: o1.walletId }));
    const sp = must(lightningSpliceChannel(st, { channelId: o2.channelId, date: '2025-05-03', direction: 'in', lines: [{ accountId: 'btc', walletId: o1.walletId, amountSats: '20000' }], onchainFeeSats: '300' }));
    const nd = must(lightningNodeRecord(st, { kind: 'routing', node: 'home', date: '2025-05-04', totalSats: '777' }));
    const cl = must(lightningCloseChannel(st, { channelId: o1.channelId, date: '2025-05-05', kind: 'coop', by: 'self', leavesSats: '900000', arrivesSats: '899000', destId: 'btc' }));
    saveState(st);
    return { wallet: o1.walletId, ch1: o1.channelId, ch2: o2.channelId, open: o1.records[0].id, fee: o1.records[1].id, splice: sp.records[0].id, node: nd.records[0].id, close: cl.records[0].id };
  }, [TX('1'), TX('2')]);
  const title = () => page.textContent('#trade-dialog-title');
  const error = () => page.textContent('#t-error');
  const channels = () => page.evaluate((w) => loadState().accounts.find(a => a.id === w).lightning.channels, ln.wallet);
  const link = (t) => [t.type, t.accountId, Number(t.qty), Number(t.networkFee), t.date];

  // Open: refused while the funding id is the original's, then a new channel.
  await openAccount('btc');
  await shot('4-lightning-cards');
  before = await trades();
  await duplicate(ln.open);
  await shot('5-channel-form');
  assert.equal(await title(), 'Duplicate channel open');
  assert.equal(await page.textContent('#t-submit'), 'Open channel');
  assert.equal(await page.inputValue('#ln-note'), 'Duplicate of ' + await num(ln.open) + ' · first');
  await page.click('#t-submit');
  assert.match(await error(), /already used by a channel/);
  assert.equal((await trades()).length, before.length);
  await page.fill('#ln-txid', TX('3'));
  made = await save(before);
  assert.equal(made.length, 2, 'the open and its fee');
  assert.deepEqual(link(made[0]), link(before.find(t => t.id === ln.open)));
  assert.notEqual(made[0].channel.channelId, ln.ch1);
  let chs = await channels();
  assert.equal(chs.length, 3);
  assert.deepEqual([chs[2].peer, chs[2].node, chs[2].fundingTxid], ['ACINQ', 'home', TX('3')]);
  assert.ok(chs[0].close, 'the original stays closed');

  // Splice of an open channel: a second splice of the same channel.
  await openAccount('btc');
  before = await trades();
  await duplicate(ln.splice);
  assert.equal(await page.inputValue('#ln-channel'), ln.ch2);
  made = await save(before);
  assert.equal(made.length, 1);
  assert.deepEqual(link(made[0]), link(before.find(t => t.id === ln.splice)));
  chs = await channels();
  assert.equal(chs.find(c => c.id === ln.ch2).splices.length, 2);

  // Close: that channel cannot close twice, and no other one is assumed.
  await openAccount('btc');
  before = await trades();
  await duplicate(ln.close);
  assert.equal(await title(), 'Duplicate channel close');
  assert.equal(await page.inputValue('#ln-channel'), '');
  assert.deepEqual([await page.inputValue('#ln-cl-leaves'), await page.inputValue('#ln-cl-arrives')], ['900000', '899000']);
  await page.click('#t-submit');
  assert.match(await error(), /Pick the channel that closed/);
  assert.deepEqual(await trades(), before);
  await page.selectOption('#ln-channel', ln.ch2);
  await page.fill('#ln-cl-leaves', '400000');
  await page.fill('#ln-cl-arrives', '399000');
  made = await save(before);
  assert.equal(made.length, 1);
  assert.deepEqual([made[0].channel.channelId, made[0].channel.action], [ln.ch2, 'close']);

  // Routing income and a channel fee, on the Lightning wallet's own page.
  await openAccount(ln.wallet);
  before = await trades();
  await duplicate(ln.node);
  assert.equal(await title(), 'Duplicate routing entry');
  made = await save(before);
  assert.deepEqual([made.length, made[0].type, Number(made[0].qty)], [1, 'income', 0.00000777]);
  assert.notEqual(made[0].lnGroup.id, before.find(t => t.id === ln.node).lnGroup.id);
  await openAccount(ln.wallet);
  await duplicate(ln.fee);
  assert.equal(await title(), 'Duplicate channel open');
  await page.evaluate(() => closeDialog('trade-dialog'));

  // After a copy, Edit still edits and a new form starts empty.
  await page.evaluate((id) => openEditTrade(id), ln.close);
  assert.deepEqual([await title(), await page.textContent('#t-submit'), await page.inputValue('#ln-channel')], ['Edit channel close', 'Save changes', ln.ch1]);
  await page.evaluate(() => { closeDialog('trade-dialog'); openChannelForm('btc', { action: 'open' }); });
  assert.deepEqual([await title(), await page.inputValue('#ln-note'), await page.inputValue('#ln-txid')], ['Lightning channel', '', '']);
  await page.evaluate(() => closeDialog('trade-dialog'));

  // --- Every card of every account has the button, on every page ---
  await page.setViewportSize({ width: 375, height: 800 });
  const cardTypes = new Set();
  for (const id of ['btc', 'btc2', 'eth', 'cash', ln.wallet]) {
    await openAccount(id);
    const cards = await page.evaluate((id) => {
      const st = peekState(), out = [];
      for (let p = 0; p < 20; p++) {
        tradePageByAccount[id] = p; render();
        document.querySelectorAll('.trade-block').forEach(c => {
          const t = st.trades.find(x => x.id === c.getAttribute('data-trade'));
          const b = c.querySelector('.trade-copy'), r = b && b.getBoundingClientRect();
          out.push([t.id, t.type + (t.channel ? ':' + t.channel.action : t.lnGroup ? ':node' : ''), !!(r && r.width > 0 && r.height > 0 && getComputedStyle(b).visibility === 'visible')]);
        });
      }
      return out;
    }, id);
    cards.forEach(c => { cardTypes.add(c[1]); assert.ok(c[2], 'no Duplicate button on ' + id + ' / ' + c[1]); });
  }
  for (const k of ['buy', 'sell', 'income', 'transfer', 'transfer:open', 'transfer:splice-in', 'transfer:close', 'expense:fee', 'income:node']) assert.ok(cardTypes.has(k), 'not shown: ' + k);

  // --- Phones: one line of four equal buttons, inside the card, no overlap ---
  for (const width of [320, 360, 375, 390, 414]) {
    await page.setViewportSize({ width, height: 800 });
    await openAccount('btc');
    await page.waitForTimeout(200);
    const bad = await page.evaluate(() => {
      const out = [];
      document.querySelectorAll('.trade-block').forEach(card => {
        const id = card.getAttribute('data-trade');
        const cr = card.getBoundingClientRect();
        const btns = Array.from(card.querySelectorAll('.trade-actions button')).map(b => b.getBoundingClientRect());
        if (btns.length !== 4) out.push(id + ': ' + btns.length + ' buttons');
        btns.forEach((b, i) => {
          if (Math.abs(b.top - btns[0].top) > 1 || Math.abs(b.width - 32) > 1 || b.right > cr.right || (i && b.left < btns[i - 1].right - 0.5)) out.push(id + ': button ' + i);
        });
        const when = card.querySelector('.trade-when');
        if (when.scrollWidth > when.clientWidth) out.push(id + ': date cut');
        // Once the type pill is below the date, the # sits beside it, not on a
        // third row (a swap has its pair in between).
        const side = card.querySelector('.side').getBoundingClientRect(), num = card.querySelector('.trade-id').getBoundingClientRect();
        if (!card.classList.contains('is-swap') && side.top > when.getBoundingClientRect().bottom && num.top > side.bottom) out.push(id + ': # on an extra row');
        card.querySelectorAll('.trade-when, .side, .trade-id, .trade-now, .trade-pair, .trade-dup, .trade-what').forEach(p => {
          const r = p.getBoundingClientRect();
          if (r.width && btns.some(b => r.left < b.right - 0.5 && r.right > b.left + 0.5 && r.top < b.bottom - 0.5 && r.bottom > b.top + 0.5)) out.push(id + ': ' + p.className + ' under the buttons');
        });
      });
      if (document.documentElement.scrollWidth > innerWidth) out.push('page scrolls sideways');
      return out;
    });
    await page.evaluate(() => document.querySelector('.trade-block').scrollIntoView());
    await shot('phone-' + width);
    assert.deepEqual(bad, [], 'phone ' + width);
  }

  assert.deepEqual(errors, []);
  await browser.close();
  server.close();
  console.log('browser-record-duplicate: OK');
})().catch(e => { console.error(e); process.exit(1); });
