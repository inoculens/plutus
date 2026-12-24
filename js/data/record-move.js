'use strict';
// Moving records to another account of the same asset (the bulk action of the
// record selection, js/ui/record-move-dialog.js). A move changes one thing: every
// place where a record names the old account names the new one instead (its
// account, a transfer's source rows, a transfer's recipients). Amounts,
// dates, rates, attachments and the record's slot in the day stay as they are.
//
// The whole selection is judged as ONE change, with the guards a single edit
// passes: the ledger timeline (nothing may spend funds that are not there,
// now or in any later record of either account), the Lightning rules, the
// parent-overview rule of the ledger charts and the stored-record shape. It
// is all or nothing: one refused record means nothing moves.

function recordMoveKind(acc) {
  return String((acc && acc.kind) || 'crypto').trim().toLowerCase();
}

// Accounts the records of `fromId` can move to: same ticker and same kind.
function recordMoveTargets(st, fromId) {
  var from = accountById(st, fromId);
  if (!from) return [];
  var ticker = String(from.ticker || '').trim().toUpperCase();
  return (st.accounts || []).filter(function (a) {
    return !!a && a.id !== from.id && recordMoveKind(a) === recordMoveKind(from) &&
      String(a.ticker || '').trim().toUpperCase() === ticker;
  });
}

// Copy of a record with every mention of `fromId` replaced by `toId`.
function recordMovedCopy(t, fromId, toId) {
  var c = normalizeTradeForStore(t); // copies the source and recipient rows too
  function same(id) { return typeof id === 'string' && id.trim() === fromId; }
  if (same(c.accountId)) c.accountId = toId;
  if (c.type === 'transfer') {
    if (Array.isArray(c.sources)) c.sources.forEach(function (s) { if (s && same(s.accountId)) s.accountId = toId; });
    if (Array.isArray(c.outputs)) c.outputs.forEach(function (o) { if (o && same(o.toAccountId)) o.toAccountId = toId; });
    if (same(c.toAccountId)) c.toAccountId = toId;
  }
  return c;
}

// True when every amount the record books in `accountId` is in `ticker`.
function recordMoveSameAsset(t, accountId, ticker) {
  if (t.accountId === accountId || transferSourceIds(t).indexOf(accountId) !== -1) {
    if (ledgerSym(t) !== ticker) return false;
  }
  if (t.type !== 'transfer') return true;
  return transferOutputsOf(t).every(function (o) {
    if (!isTransferOutputInternal(o) || String(o.toAccountId).trim() !== accountId) return true;
    return (String(o.toSymbol || '').trim().toUpperCase() || ledgerSym(t)) === ticker;
  });
}

function recordMoveName(t) {
  return tradeTypeLabel(tradeUiType(t) || t.type) + (t.date ? ' on ' + fmtDateDmy(t.date) : '');
}

// Money lent out stays in its account's records (js/data/lendings.js): a move
// may not take away the funds behind it. Error text, or null.
function recordMoveLendingError(st, trades, accountIds) {
  for (var i = 0; i < accountIds.length; i++) {
    var acc = accountById(st, accountIds[i]);
    if (!acc) continue;
    var ticker = String(acc.ticker || '').trim().toUpperCase();
    var lent = lendingPrincipalOut([acc], ticker, recordMoveKind(acc), Date.now());
    if (!(lent.scaled > 0n)) continue;
    var short = function (list) {
      var held = exactScaledOf(exactQtyHeldString(list, acc.id, ticker) || '0', qtyDecimals(ticker));
      return held !== null && held < lent.scaled;
    };
    if (short(trades) && !short(st.trades || [])) {
      return acc.name + ' has ' + fmtQty(lent.amount, ticker) + ' ' + ticker + ' lent out: this move would leave less than that in it.';
    }
  }
  return null;
}

// Plans the move without touching `st`. Returns { error } or
// { trades (the whole new list), moved (new copies), renamed (ledger codes
// that carry another name in the new account) }.
function planRecordMove(st, recordIds, fromId, toId) {
  var from = accountById(st, fromId);
  var to = accountById(st, toId);
  if (!from) return { error: 'This account no longer exists.' };
  if (!to || recordMoveTargets(st, fromId).indexOf(to) === -1) {
    return { error: 'Pick another account that holds the same asset.' };
  }
  var original = st.trades || [];
  var ticker = String(from.ticker || '').trim().toUpperCase();
  var wanted = dict();
  (recordIds || []).forEach(function (id) { if (id) wanted[id] = true; });
  var picked = original.filter(function (t) { return !!t && !!wanted[t.id] && transferInvolvesAccount(t, fromId); });
  if (!picked.length) return { error: 'The selected records are no longer in this account.' };

  // Channel events and node entries span several linked records and are
  // edited as a whole, never one record at a time.
  var linked = picked.filter(function (t) { return !!(t.channel || t.lnGroup); });
  if (linked.length) {
    return { error: (linked.length === 1
      ? 'The ' + recordMoveName(linked[0]) + ' belongs to a Lightning channel or node entry and cannot move on its own. Unselect it first.'
      : linked.length + ' selected records belong to Lightning channels or node entries and cannot move on their own. Unselect them first.') };
  }
  var swapLegs = dict();
  original.forEach(function (t) {
    if (t && t.swapId && t.accountId === toId) swapLegs[t.swapId] = true;
  });
  for (var i = 0; i < picked.length; i++) {
    var p = picked[i];
    if (!recordMoveSameAsset(p, fromId, ticker)) {
      return { error: 'The ' + recordMoveName(p) + ' is not a ' + ticker + ' record. Unselect it first.' };
    }
    if (transferInvolvesAccount(p, toId) || (p.swapId && swapLegs[p.swapId])) {
      return { error: 'The ' + recordMoveName(p) + ' already involves ' + to.name + ': its two sides would end up in the same account. Unselect it first.' };
    }
  }

  var prevOf = new Map(); // moved copy -> the record it replaces
  var pickedSet = new Set(picked);
  var moved = [];
  var trades = original.map(function (t) {
    if (!pickedSet.has(t)) return t;
    var c = recordMovedCopy(t, fromId, toId);
    prevOf.set(c, t);
    moved.push(c);
    return c;
  });
  // A record that fails this check would be dropped on the next load.
  var ids = (st.accounts || []).map(function (a) { return a && a.id; });
  for (var m = 0; m < moved.length; m++) {
    if (!isValidImportTrade(moved[m], ids, st.accounts)) {
      return { error: 'The ' + recordMoveName(moved[m]) + ' cannot be booked in ' + to.name + '. Unselect it first.' };
    }
  }

  var conflict = timelineNewShortfall(original, trades, prevOf);
  if (conflict) return { error: heldConflictMessage(conflict, [], st, 'move') };
  var lnError = lightningChangeError(st, trades, moved, [fromId]);
  if (lnError) return { error: lnError };
  var lendError = recordMoveLendingError(st, trades, [fromId, toId]);
  if (lendError) return { error: lendError };

  // Ledger codes: records join the new account's chart. Accounts of one group
  // share a chart, so nothing changes for a move inside a group.
  var renamed = [];
  var scope = ledgerScopeOf(st, toId);
  if (scope.indexOf(fromId) === -1) {
    var next = { settings: st.settings, accounts: st.accounts, trades: trades };
    var names = dict();
    for (var k = 0; k < moved.length; k++) {
      var r = moved[k];
      var code = (r.ledger === undefined || r.ledger === null) ? '' : String(r.ledger).trim();
      if (code === '' || !tradeLedgerAllowed(isCashKind(to.kind), r.type)) continue;
      if (r.accountId !== toId && transferSourceIds(r).indexOf(toId) === -1) continue; // only received here
      if (names[code] === undefined) {
        var clash = ledgerRecordConflict(next, toId, code, null, null, scope);
        if (clash) return { error: 'In ' + to.name + ', ' + ledgerConflictMessage(clash) };
        names[code] = findLedgerLabel(st, toId, code, scope);
      }
      // One name per code: the new account's own name for a code wins.
      if (names[code] && String(r.ledgerLabel || '').trim() !== names[code]) {
        if (String(r.ledgerLabel || '').trim() !== '' && renamed.indexOf(code) === -1) renamed.push(code);
        r.ledgerLabel = names[code];
      }
    }
  }
  return { trades: trades, moved: moved, renamed: renamed };
}

// Applies a plan to a state about to be saved. Codes the new account did not
// know yet join its chart, as they do when a record is saved there.
function applyRecordMove(st, plan, toId) {
  st.trades = plan.trades;
  plan.moved.forEach(function (t) { if (t.accountId === toId) learnLedgerLabel(st, t); });
}
