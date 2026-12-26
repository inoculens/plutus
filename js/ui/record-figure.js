'use strict';
// The headline of a record card: its icon, and the one or two figures that say
// what the record did to the account being viewed. Display only; the exact
// digits always stand in the card's facts.

var RECORD_ICONS = {
  buy: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  sell: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  swap: '<path d="M7 4 3 8l4 4M3 8h15M17 12l4 4-4 4M21 16H6"/>',
  transfer: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  income: '<path d="M12 5v14M5 12h14"/>',
  expense: '<path d="M5 12h14"/>',
  custody: '<path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>'
};

// `name` is one of the keys above, never owner data.
function recordIcon(name, size) {
  return '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (RECORD_ICONS[name] || RECORD_ICONS.buy) + '</svg>';
}

function recordIconName(uiType) {
  if (uiType === 'exchange') return 'swap';
  if (uiType === 'custody-in' || uiType === 'custody-out') return 'custody';
  return RECORD_ICONS[uiType] ? uiType : 'buy';
}

// A headline reads at a glance: no padding zeros (1.00000000 BTC is 1 BTC),
// and more than 8 decimals are cut with the app's … marker. Only a separator
// with 8 or more digits after it is touched: fewer can be a thousands
// separator, and 1,000 sats must never read as 1.
function recordShortQty(text) {
  var whole = String(text);
  var m = /^([^\s]*)([.,])(\d{8})(\d*)(\s.*)?$/.exec(whole);
  if (!m) return whole;
  var cut = /[1-9]/.test(m[4]);
  if (cut && !/[1-9]/.test(m[1] + m[3])) return whole; // smaller than that: never a zero
  var frac = cut ? m[3] + '…' : m[3].replace(/0+$/, '');
  return m[1] + (frac === '' ? '' : m[2] + frac) + (m[5] || '');
}

// What a transfer did to the accounts in view: -1 left, +1 arrived, 0 both
// (or neither). An arrival counts what landed, in the asset it landed in.
function recordTransferFigure(t, scope) {
  function has(id) { return scope.indexOf(String(id === undefined || id === null ? '' : id).trim()) !== -1; }
  var sym = String(t.symbol || '').toUpperCase();
  var legs = transferSourceLegs(t);
  var own = legs.filter(function (l) { return has(l.accountId); });
  var outs = transferOutputsOf(t);
  var inc = outs.filter(function (o) { return isTransferOutputInternal(o) && has(o.toAccountId); });
  var legacyIn = !outs.length && has(t.toAccountId);
  var dec = qtyDecimals(sym);
  if (own.length && !inc.length && !legacyIn) {
    if (legs.length < 2) return { sign: -1, qty: t.qty, sym: sym };
    var sum = (transferSourcesOf(t) || []).reduce(function (a, l) { return has(l.accountId) ? a + (exactScaledOf(l.qtyRaw, dec) || 0n) : a; }, 0n);
    return { sign: -1, qty: exactNumOrStr(sum, dec), sym: sym };
  }
  if (!own.length && legacyIn) return { sign: 1, qty: transferArrivalExact(t, null), sym: sym };
  if (!own.length && inc.length) {
    var toSym = String(inc[0].toSymbol === undefined || inc[0].toSymbol === null ? '' : inc[0].toSymbol).trim().toUpperCase() || sym;
    if (inc.length === 1) return { sign: 1, qty: transferArrivalExact(t, inc[0]), sym: toSym };
    var toDec = qtyDecimals(toSym);
    var got = inc.reduce(function (a, o) { return a + (exactScaledOf(transferArrivalExact(t, o), toDec) || 0n); }, 0n);
    return { sign: 1, qty: exactNumOrStr(got, toDec), sym: toSym };
  }
  return { sign: 0, qty: t.qty, sym: sym };
}

// { main, sub, pct, cls }: the amount with its direction, the money it was
// worth ('' when the amount already is money or nothing is known), and for a
// buy its gain since. A sale's percentage is about what it missed or saved,
// which needs its sentence, so it only shows with the facts.
function recordFigures(t, kind, main, scope, qtyText, nowMeta) {
  var cash = isCashKind(kind);
  var f = { sign: 0, qty: t.qty, sym: String(t.symbol || '').toUpperCase() };
  if (t.type === 'transfer') f = recordTransferFigure(t, scope);
  else if (t.type === 'buy' || t.type === 'income' || t.type === 'custody-in') f.sign = 1;
  else f.sign = -1;
  var ccy = String(t.currency || '').toUpperCase();
  var hasQty = !(f.qty === undefined || f.qty === null || String(f.qty).trim() === '');
  var total = Number(t.total) > 0 ? fmtMoney(t.total, ccy) : '';
  var out = { main: '', sub: '', pct: '', cls: '' };
  if (hasQty) out.main = cash ? fmtMoney(f.qty, f.sym) : recordShortQty(qtyText(f.qty, f.sym));
  else { out.main = total || '—'; total = ''; }
  if (f.sign && out.main !== '—') out.main = (f.sign > 0 ? '+' : '−') + out.main;
  if (t.type === 'transfer' || t.type === 'custody-in' || t.type === 'custody-out') return out;
  if (!cash && t.type === 'expense' && isCryptoQtyExpense(t)) {
    var spent = null;
    try { spent = expenseFiatValueMain(t, main, kind); } catch (e) { spent = null; }
    out.sub = spent === null ? '' : fmtMoney(spent, main);
  } else if (!(cash && ccy === f.sym)) out.sub = total;
  if (t.type === 'buy' && nowMeta && nowMeta.pct !== null && isFinite(Number(nowMeta.pct)) && Math.abs(nowMeta.pct) >= 0.005) {
    out.pct = (nowMeta.pct > 0 ? '+' : '') + fmtPct(nowMeta.pct);
    out.cls = nowMeta.cls;
  }
  return out;
}
