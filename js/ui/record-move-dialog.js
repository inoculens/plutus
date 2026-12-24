'use strict';
// Move dialog: send the records picked on an account page to another account
// of the same asset. The checks live in js/data/record-move.js.

var recordMoveRequest = null; // { fromId, ids } while the dialog is open

function buildRecordMoveDialog() {
  var host = document.getElementById('record-move-dialog-body');
  if (!host || document.getElementById('rm-save')) return;
  wireDialog('record-move-dialog');
  var wrap = document.createElement('div');
  wrap.innerHTML =
    '<p class="muted" id="rm-count"></p>' +
    '<label for="rm-target">Move to' + infoPill('Only accounts with the same asset are listed. Dates, amounts and attachments stay as they are. If any balance would go below zero in either account, nothing is moved.') + '</label>' +
    '<select id="rm-target"></select>' +
    dockMarkup('rm-error', 'Move', 'rm-save', 'button');
  host.appendChild(wrap);
  document.getElementById('rm-target').addEventListener('change', function () { dockError('rm-error', ''); });
  document.getElementById('rm-save').addEventListener('click', submitRecordMove);
}

function openRecordMoveDialog(fromId, ids) {
  buildRecordMoveDialog();
  var st = peekState();
  var from = accountById(st, fromId);
  var sel = document.getElementById('rm-target');
  if (!from || !sel || !(ids || []).length) return;
  recordMoveRequest = { fromId: fromId, ids: ids.slice() };
  sel.innerHTML = '';
  recordMoveTargets(st, fromId).forEach(function (a) {
    var op = document.createElement('option');
    op.value = a.id;
    op.textContent = accountPickLabel(a);
    sel.appendChild(op);
  });
  document.getElementById('rm-count').textContent = recordCountText(ids.length) + ' from ' + from.name;
  dockError('rm-error', '');
  openDialog('record-move-dialog');
}

function recordCountText(n) {
  return n + (n === 1 ? ' record' : ' records');
}

function submitRecordMove() {
  function fail(msg) { dockError('rm-error', msg); }
  if (!recordMoveRequest) return;
  dockError('rm-error', '');
  var toId = uiVal('rm-target', '');
  var st = loadState();
  var plan = planRecordMove(st, recordMoveRequest.ids, recordMoveRequest.fromId, toId);
  if (plan.error) { fail(plan.error); return; }
  applyRecordMove(st, plan, toId);
  if (!saveStateGuarded(st)) { fail('Storage unavailable — nothing was moved.'); return; }
  recordMoveRequest = null;
  tradeSelectionMode = false;
  selectedTrades = {};
  tradeActionOpen = false;
  try { tradePageByAccount[toId] = 0; } catch (e) { /* ignore */ }
  closeDialog('record-move-dialog');
  render();
  var to = accountById(st, toId);
  showBanner('Moved ' + recordCountText(plan.moved.length) + ' to ' + to.name + '.' +
    (plan.renamed.length ? ' Ledger ' + plan.renamed.join(', ') + ' now shows under the name it has there.' : ''), 'info');
}
