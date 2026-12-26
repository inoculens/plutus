'use strict';
// Notification center: the bell next to the sync cloud and its list. Two
// categories, like on a phone:
// - Alerts: every banner worth keeping (it says what happened, not how to fill
//   in a field). They pop up as banners and add up here; the bell counts the
//   unread ones. The same alert again while it is still unread raises its
//   count ("×3") instead of adding a line.
// - Silent: things that need no attention. They never pop up and never count
//   on the bell; a new one replaces the previous one with the same key.
// Kept on this device only (never exported, never synced), newest first.

var NOTIF_KEY = 'inoculens.notifications.v1';
var NOTIF_MAX = 50; // per category; the oldest go first
var NOTIF_LINES_MAX = 50;
var notifList = null; // in-memory copy: still works when storage refuses writes

function notifText(v, max) {
  return String(v === undefined || v === null ? '' : v).slice(0, max);
}

// A stored or new entry in its exact shape, or null.
function notifNormalize(n) {
  if (!n || typeof n !== 'object') return null;
  var msg = notifText(n.msg, 500);
  var at = Number(n.at);
  if (!msg || !isFinite(at) || at <= 0) return null;
  return {
    id: notifText(n.id, 60) || uid(),
    at: at,
    silent: n.silent === true,
    kind: n.kind === 'info' ? 'info' : 'error',
    key: notifText(n.key, 120),
    msg: msg,
    title: notifText(n.title, 120),
    detail: notifText(n.detail, 1000),
    lines: (Array.isArray(n.lines) ? n.lines : []).slice(0, NOTIF_LINES_MAX).map(function (l) { return notifText(l, 1000); }),
    count: Math.max(1, Math.floor(Number(n.count)) || 1),
    read: n.read === true
  };
}

function notifAll() {
  if (notifList) return notifList;
  var raw = null;
  try { raw = JSON.parse(localStorage.getItem(NOTIF_KEY) || '[]'); } catch (e) { raw = null; }
  notifList = (Array.isArray(raw) ? raw : []).map(notifNormalize).filter(Boolean);
  return notifList;
}

function notifCommit(list) {
  var kept = { alert: 0, silent: 0 };
  notifList = list.slice().sort(function (a, b) { return b.at - a.at; }).filter(function (n) {
    return ++kept[n.silent ? 'silent' : 'alert'] <= NOTIF_MAX;
  });
  try { localStorage.setItem(NOTIF_KEY, JSON.stringify(notifList)); } catch (e) { /* kept in memory for this session */ }
  notifPaint();
}

function notifUnread() {
  return notifAll().filter(function (n) { return !n.silent && !n.read; }).length;
}

// Files a banner under Alerts (called by showBanner).
function notifAlert(msg, kind, details) {
  var d = details || {};
  var next = notifNormalize({
    at: Date.now(), kind: kind, msg: msg, title: d.title, detail: d.message, lines: d.lines, read: notifOpen()
  });
  if (!next) return;
  notifCommit(notifAll().filter(function (n) {
    if (n.silent || n.read || n.msg !== next.msg || n.kind !== next.kind) return true;
    next.count += n.count;
    return false;
  }).concat([next]));
}

// Files a silent notification: no banner, no bell count. `key` says what it
// is about; the previous one with that key is replaced.
function notifySilent(key, msg, details) {
  var d = details || {};
  var next = notifNormalize({
    at: Date.now(), silent: true, kind: 'info', key: key, msg: msg, title: d.title, detail: d.message, lines: d.lines, read: true
  });
  if (!next) return;
  notifCommit(notifAll().filter(function (n) { return !(n.silent && n.key === next.key); }).concat([next]));
}

function notifDismiss(id) {
  notifCommit(notifAll().filter(function (n) { return n.id !== id; }));
}

function notifClearAll() { notifCommit([]); }

function notifMarkRead() {
  if (!notifUnread()) return;
  notifCommit(notifAll().map(function (n) { n.read = true; return n; }));
}

// Another tab changed the list.
function notifReload() {
  notifList = null;
  notifPaint();
}

function notifDialog() {
  return typeof document !== 'undefined' ? document.getElementById('notif-dialog') : null;
}
function notifOpen() {
  var dlg = notifDialog();
  return !!(dlg && dlg.open);
}

function notifPaint() {
  try {
    notifPaintBell();
    if (notifOpen()) notifPaintList();
  } catch (e) { /* the list never breaks what it reports on */ }
}

function notifPaintBell() {
  var bell = typeof document !== 'undefined' ? document.getElementById('tb-bell') : null;
  if (!bell) return;
  var unread = notifUnread();
  var badge = document.getElementById('tb-bell-count');
  if (badge) {
    badge.textContent = unread > 9 ? '9+' : String(unread);
    badge.hidden = !unread;
  }
  var label = unread ? 'Notifications, ' + unread + ' unread' : 'Notifications';
  bell.setAttribute('aria-label', label);
  bell.title = label;
}

// Local date (in the chosen format) and time.
function notifWhen(at) {
  var d = new Date(at);
  function p(x) { return (x < 10 ? '0' : '') + x; }
  return fmtDateDmy(d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function notifItem(n) {
  var li = document.createElement('li');
  li.className = 'notif-item' + (n.silent ? ' is-silent' : (n.kind === 'error' ? ' is-error' : ''));
  li.setAttribute('data-notif-id', n.id);
  var body = document.createElement('div');
  body.className = 'notif-body';
  var text = document.createElement('p');
  text.className = 'notif-text';
  text.textContent = n.msg;
  body.appendChild(text);
  var meta = document.createElement('p');
  meta.className = 'notif-meta';
  var when = document.createElement('span');
  when.textContent = notifWhen(n.at) + (n.count > 1 ? ' · ×' + n.count : '');
  meta.appendChild(when);
  if (n.lines.length || n.detail) {
    var more = document.createElement('button');
    more.type = 'button';
    more.className = 'notif-more';
    more.setAttribute('data-notif-more', n.id);
    more.textContent = 'More details';
    meta.appendChild(more);
  }
  body.appendChild(meta);
  li.appendChild(body);
  var x = document.createElement('button');
  x.type = 'button';
  x.className = 'notif-x';
  x.setAttribute('data-notif-dismiss', n.id);
  x.setAttribute('aria-label', 'Remove this notification');
  x.textContent = '✕';
  li.appendChild(x);
  return li;
}

function notifPaintList() {
  var all = notifAll();
  [['notif-alerts', false], ['notif-silent', true]].forEach(function (part) {
    var section = document.getElementById(part[0]);
    if (!section) return;
    var ul = section.querySelector('ul');
    var rows = all.filter(function (n) { return n.silent === part[1]; });
    ul.textContent = '';
    rows.forEach(function (n) { ul.appendChild(notifItem(n)); });
    section.hidden = !rows.length;
  });
  var empty = document.getElementById('notif-empty');
  if (empty) empty.hidden = all.length > 0;
  var clear = document.getElementById('notif-clear');
  if (clear) clear.hidden = !all.length;
}

function openNotifications() {
  wireDialog('notif-dialog');
  notifPaintList();
  openDialog('notif-dialog');
  notifMarkRead();
}

function notifWire() {
  var bell = document.getElementById('tb-bell');
  if (bell && !bell.getAttribute('data-wired')) {
    bell.setAttribute('data-wired', '1');
    bell.addEventListener('click', openNotifications);
  }
  var dlg = notifDialog();
  if (dlg && !dlg.getAttribute('data-notif-wired')) {
    dlg.setAttribute('data-notif-wired', '1');
    dlg.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('button') : null;
      if (!t) return;
      if (t.id === 'notif-clear') { notifClearAll(); return; }
      if (t.hasAttribute('data-notif-dismiss')) { notifDismiss(t.getAttribute('data-notif-dismiss')); return; }
      if (!t.hasAttribute('data-notif-more')) return;
      var id = t.getAttribute('data-notif-more');
      var n = notifAll().filter(function (x) { return x.id === id; })[0];
      if (n) openErrorDialog({ title: n.title || 'Details', message: n.detail || n.msg, lines: n.lines });
    });
  }
  notifPaintBell();
}
