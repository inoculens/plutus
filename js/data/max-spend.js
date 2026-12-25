'use strict';
// The most an account can spend in one record: what the Max buttons fill in
// (js/ui/record-max.js). It is the largest amount the save guards accept
// (js/ledger/holdings-timeline.js), computed exactly rather than searched
// for: what the account owns when the record executes, lowered to the least
// that is left after any later record, so nothing already recorded loses its
// funds. Funds held for others are never the owner's to spend, and money
// lent out (js/data/lendings.js) stays in the records but not in the wallet:
// both are left out.

// Local end of a calendar day, in ms: reports made during it count.
function maxSpendDayEnd(date) {
  var p = String(date).split('-').map(Number);
  return new Date(p[0], p[1] - 1, p[2], 23, 59, 59, 999).getTime();
}

// opts: { accountId, date (YYYY-MM-DD),
//   slotId: the record being edited (its place in the day is kept and its own
//     effect left out; without it the record executes last on its date),
//   dropId: another record the same save replaces (the received leg of a swap),
//   custody: true for what is held for others instead of the owner's funds,
//   exceptLendingId: a lending being edited }
// Returns BigInts at the asset's exact grid ({ symbol, dec, ... }):
//   held: owned when the record executes; later: how much of it later records
//   use; lent: how much of the rest is lent out; others: held for others;
//   max: what can be spent, in whole units the form accepts.
// Null for an unknown account.
function maxSpend(st, opts) {
  var acc = accountById(st, opts.accountId);
  var sym = acc ? String(acc.ticker || '').trim().toUpperCase() : '';
  if (!sym) return null;
  var dec = qtyDecimals(sym);
  var ownKey = timelineHeldKey(acc.id, sym);
  var key = opts.custody ? ownKey + '\u0002custody' : ownKey;

  var lendings = opts.custody ? [] : accountStakeRewards(acc).filter(function (e) {
    return isStakeLendingEntry(e) && e.id !== opts.exceptLendingId;
  });
  var lender = Object.assign({}, acc, { stakeRewards: lendings });
  var lentMemo = dict();
  function lentOn(date) {
    if (!lendings.length) return 0n;
    if (lentMemo[date] === undefined) lentMemo[date] = lendingPrincipalOut([lender], sym, acc.kind, maxSpendDayEnd(date)).scaled;
    return lentMemo[date];
  }

  // Markers stand in the timeline where a balance is read: the record itself,
  // and every later day on which the amount lent out changes.
  var spend = { date: opts.date };
  var marks = new Set([spend]);
  var list = [];
  var placed = false;
  (st.trades || []).forEach(function (t) {
    if (!t || (opts.dropId && t.id === opts.dropId)) return;
    if (opts.slotId && t.id === opts.slotId) { list.push(spend); placed = true; return; }
    list.push(t);
  });
  if (!placed) list.push(spend);
  lendings.forEach(function (e) {
    (e.balanceSnapshots || []).forEach(function (s) {
      var day = stakeRewardClaimDate(Date.parse(s.reportedAt));
      if (!(day > opts.date)) return;
      var m = { date: day };
      marks.add(m);
      list.push(m);
    });
  });

  var held = null, others = 0n, free = 0n, max = 0n;
  function lower(left, date) {
    if (left < free) free = left;
    var unlent = left - lentOn(date);
    if (unlent < max) max = unlent;
  }
  exactQtyHeldMap(list, {
    marks: marks,
    mark: function (m, ownedOf, custodyOf) {
      var have = opts.custody ? custodyOf(ownKey) : ownedOf(ownKey);
      if (m === spend) {
        held = free = max = have;
        others = opts.custody ? 0n : custodyOf(ownKey);
      }
      if (held !== null) lower(have, m.date);
    },
    take: function (t, k, left) { if (held !== null && k === key) lower(left, t.date); }
  });
  if (max < 0n) max = 0n;
  var out = { symbol: sym, dec: dec, held: held, later: held - free, lent: free - max, others: others };
  var unit = exactPow10(dec - qtyEntryDecimals(sym, acc)); // whole satoshis on-chain
  out.max = max - (max % unit);
  return out;
}

// Plain decimal text of the amount, as a form takes it ('' for nothing).
function maxSpendText(res) {
  return res && res.max > 0n ? exactToStringTrim(res.max, res.dec) : '';
}
