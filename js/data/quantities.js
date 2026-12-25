'use strict';
// Exact quantity math (BigInt fixed point) for user-entered amounts: precision
// limits per asset, exact held balances and display trimming.

// Quantity precision + exact decimal core. Two numbers per asset:
// - the GRID (qtyDecimals): the exact fixed-point scale every balance walk,
//   sum and split runs on. Satoshis would do for on-chain BTC, but Lightning
//   balances move in millisatoshis, so BTC's grid is 11 decimals: every
//   8-decimal amount sits on it exactly, and msat never round away.
// - the ENTRY limit (qtyEntryDecimals): what a form accepts. On-chain BTC
//   stays at satoshis (8); a Lightning wallet accepts msat (11).
// Piconero (12) for XMR, and 18 decimals (the EVM base-unit standard) for
// every other known crypto ticker; unknown custom tickers, cash and stocks
// keep the old 8-decimal default. Scaled BigInt keeps amounts on the grid
// exactly: raw binary subtraction left dust like 0.000017260000000000062,
// and 18-dec tokens (AAVE and every other EVM asset) push past what float64
// can hold at all — its ~15.95 significant digits would corrupt wei digits.
var LIGHTNING_DECIMALS = 11; // 1 msat = 0.00000000001 BTC
var QTY_GRID_DECIMALS = { BTC: LIGHTNING_DECIMALS };
function qtyDecimals(symbol) {
  var s = String(symbol || '').trim().toUpperCase();
  if (s !== '' && Object.prototype.hasOwnProperty.call(QTY_NON_CRYPTO, s)) return 8; // stock/commodity accounts only
  if (s !== '' && Object.prototype.hasOwnProperty.call(QTY_GRID_DECIMALS, s)) return QTY_GRID_DECIMALS[s];
  if (s !== '' && Object.prototype.hasOwnProperty.call(QTY_NATIVE_DECIMALS, s)) return QTY_NATIVE_DECIMALS[s];
  if (s !== '' && typeof SYMBOL_MAP === 'object' && SYMBOL_MAP && SYMBOL_MAP[s]) return 18;
  return 8;
}

// True for a Lightning wallet account (a BTC account linked to its on-chain
// parent). Takes the account object; pure.
function isLightningAccount(account) {
  return !!(account && typeof account === 'object' && account.lightning && typeof account.lightning === 'object' &&
    String(account.ticker || '').trim().toUpperCase() === 'BTC');
}

// Entry precision: what a form may accept for `symbol`, optionally in a
// given account. Lightning wallets take msat; everything else its native
// unit (on-chain BTC: satoshis).
function qtyEntryDecimals(symbol, account) {
  var s = String(symbol || '').trim().toUpperCase();
  if (s === 'BTC' && isLightningAccount(account)) return LIGHTNING_DECIMALS;
  if (s !== '' && Object.prototype.hasOwnProperty.call(QTY_NON_CRYPTO, s)) return 8;
  if (s !== '' && Object.prototype.hasOwnProperty.call(QTY_NATIVE_DECIMALS, s)) return QTY_NATIVE_DECIMALS[s];
  return qtyDecimals(s);
}

var EX_ACT_POW10 = [1n, 10n, 100n]; // grows on demand, one entry per exponent
function exactPow10(n) {
  var p = Number(n);
  if (!isFinite(p) || p < 0) p = 0;
  if (p > 30) p = 30;
  p = Math.floor(p);
  if (!EX_ACT_POW10 || EX_ACT_POW10.length < 3) EX_ACT_POW10 = [1n, 10n, 100n];
  while (EX_ACT_POW10.length <= p) EX_ACT_POW10.push(EX_ACT_POW10[EX_ACT_POW10.length - 1] * 10n);
  return EX_ACT_POW10[p];
}

// Parse a decimal string (or the String() of a number, exponent forms
// included) into a scaled BigInt quantized half-up at `dec` decimals.
// Never goes through a float, so no digit is lost or fabricated.
// Returns null for anything that is not a plain decimal number.
function exactScaledOf(raw, dec) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!isFinite(raw)) return null;
    raw = String(raw);
  }
  var s = String(raw).trim();
  if (s === '' || s.length > 400) return null;
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(s)) return null;
  var neg = false;
  if (s.charAt(0) === '+' || s.charAt(0) === '-') { neg = (s.charAt(0) === '-'); s = s.slice(1); }
  var eIdx = s.indexOf('e');
  if (eIdx < 0) eIdx = s.indexOf('E');
  var exp = 0;
  if (eIdx >= 0) {
    exp = parseInt(s.slice(eIdx + 1), 10);
    if (isNaN(exp) || exp < -400 || exp > 400) return null;
    s = s.slice(0, eIdx);
  }
  var dot = s.indexOf('.');
  var ip = dot >= 0 ? (dot > 0 ? s.slice(0, dot) : '0') : s;
  var fp = dot >= 0 ? s.slice(dot + 1) : '';
  // Fold the exponent into the digit string: the decimal point sits
  // fracLen = fp.length − exp digits before the end of ip+fp. Everything
  // (exponents both directions) reduces to that one rule.
  var digits = (ip + fp).replace(/[^0-9]/g, '');
  if (digits === '') return null;
  var fracLen = fp.length - exp;
  if (fracLen <= 0) {
    for (var z = 0; z < -fracLen; z++) digits += '0';
    fp = '';
    ip = digits;
  } else {
    var intLen = digits.length - fracLen;
    if (intLen >= 0) {
      ip = digits.slice(0, intLen);
      fp = digits.slice(intLen);
    } else {
      ip = '0';
      fp = '';
      for (var z2 = 0; z2 < -intLen; z2++) fp += '0';
      fp += digits;
    }
  }
  if (ip === '') ip = '0';
  var kept = fp.slice(0, dec);
  while (kept.length < dec) kept += '0';
  var scaled = BigInt(ip + kept);
  // Half-up on the absolute value (matches Math.round-based rounding).
  if (fp.length > dec && fp.charAt(dec) >= '5') scaled += 1n;
  if (scaled === 0n) return 0n;
  return neg ? -scaled : scaled;
}

// True when `raw` carries non-zero digits beyond what the asset can hold
// (0.123456789 BTC on-chain). Forms reject these instead of silently
// rounding. `account` (optional) widens Lightning wallets to msat.
function qtyOverPrecise(raw, symbol, account) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return false;
  var dec = qtyEntryDecimals(symbol, account);
  var hi = exactScaledOf(raw, 30);
  if (hi === null) return false; // malformed input is rejected elsewhere
  return hi % exactPow10(30 - dec) !== 0n;
}
// Storage-level check: digits beyond the asset's exact GRID (not the entry
// limit — a stored Lightning amount legitimately carries msat).
function qtyOffGrid(raw, symbol) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return false;
  var dec = qtyDecimals(symbol);
  var hi = exactScaledOf(raw, 30);
  if (hi === null) return false;
  return hi % exactPow10(30 - dec) !== 0n;
}
function qtyPrecisionError(symbol, account) {
  if (String(symbol || '').trim().toUpperCase() === 'BTC' && isLightningAccount(account)) {
    return 'Lightning amounts allow at most 3 decimals of a sat (millisats) — shorten the amount.';
  }
  return String(symbol) + ' allows at most ' + qtyEntryDecimals(symbol, account) + ' decimals — shorten the amount.';
}

// Exact fixed-decimal print: always exactly `dec` places after the point
// (e.g. 0.1 AAVE at 18 → "0.100000000000000000").
function exactToStringFixed(sc, dec) {
  var d = Math.max(0, Math.min(30, Math.floor(Number(dec) || 0)));
  var neg = sc < 0n;
  var a = neg ? -sc : sc;
  var scale = exactPow10(d);
  var ip = a / scale;
  var fp = a % scale;
  var frac = fp.toString();
  while (frac.length < d) frac = '0' + frac;
  var out = ip.toString();
  if (d > 0) out += '.' + frac;
  return (neg && (ip !== 0n || fp !== 0n)) ? '-' + out : out;
}

// Exact print with trailing zeros trimmed (integers lose the point too).
function exactToStringTrim(sc, dec) {
  var s = exactToStringFixed(sc, dec);
  if (!/\./.test(s)) return s;
  s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

// Number when the exact value survives a float round-trip (so stored
// records, tests and money math keep today's shapes), the exact digit
// string otherwise — numbers simply cannot represent more precision.
function exactNumOrStr(sc, dec) {
  var s = exactToStringFixed(sc, dec);
  var n = Number(s);
  if (isFinite(n) && exactScaledOf(n, dec) === sc) return n;
  return sc === 0n ? 0 : exactToStringTrim(sc, dec);
}

// Form/store entry point: parse the raw input exactly at the symbol's
// quantity precision — number when it round-trips, exact string when it
// does not, and the old NaN-through-Number behavior for garbage.
function exactQtyValue(raw, symbol) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return Number(raw);
  var sc = exactScaledOf(raw, qtyDecimals(symbol));
  if (sc === null) return Number(raw);
  return exactNumOrStr(sc, qtyDecimals(symbol));
}

// Transfer send/receive helper: fee = sent − received. The fee field is
// computed-only (read-only in the form): the two amounts are the source of
// truth, so a saved fee can never contradict them. Received is required.
// Everything runs on the exact grid, so the derived fee carries every digit.
function transferFeeFrom(sentRaw, recvRaw, symbol) {
  if (String(recvRaw).trim() === '') return null;
  var dec = qtyDecimals(symbol);
  var sentSc = exactScaledOf(sentRaw, dec);
  var recvSc = exactScaledOf(recvRaw, dec);
  if (sentSc === null || recvSc === null) return null;
  if (sentSc <= 0n) return null;
  if (recvSc <= 0n || recvSc > sentSc) return null;
  var feeSc = sentSc - recvSc;
  return {
    sent: exactNumOrStr(sentSc, dec),
    recv: exactNumOrStr(recvSc, dec),
    fee: exactNumOrStr(feeSc, dec)
  };
}

// 1000n (one satoshi on the msat grid) when a BTC transfer is written
// entirely in whole sats — its amount, network fee, every source amount and
// fee, every recipient amount and fee, the amount received back — else 1n.
function exactSatUnit(sym, d, t, legs) {
  if (sym !== 'BTC' || d !== LIGHTNING_DECIMALS) return 1n;
  function whole(raw) {
    if (raw === undefined || raw === null || String(raw).trim() === '') return true;
    var v = exactScaledOf(raw, d);
    return v === null || v % 1000n === 0n;
  }
  if (!whole(t.qty) || !whole(t.networkFee) || !whole(t.selfQty)) return 1n;
  for (var i = 0; i < legs.length; i++) if (legs[i].qty % 1000n !== 0n || legs[i].fee % 1000n !== 0n) return 1n;
  var outs = Array.isArray(t.outputs) ? t.outputs : [];
  for (var o = 0; o < outs.length; o++) if (outs[o] && (!whole(outs[o].qty) || !whole(outs[o].fee))) return 1n;
  return 1000n;
}

// Exact holdings walk (BigInt mirror of the ledger engines' quantity flow):
// only balances are tracked here — money math (cost, proceeds, realized)
// stays in the float engines untouched. Clamping mirrors the engines, so the
// returned exact quantity agrees with the qtyHeld a unit shows. Walk keys are
// timelineHeldKey-shaped (accountId \u0001 SYMBOL).
// probe (optional, js/data/max-spend.js) reads balances along the way:
// `marks` are entries of the list that only stand for a point in time and
// call mark(entry, ownedOf, custodyOf); take(record, key, left) reports what
// each outflow leaves of the owned balance (key), or of the funds held for
// others (key + '\u0002custody', as in timelineOutflowShortfalls).
function exactQtyHeldMap(allTrades, probe) {
  var db = new Map();
  var custodyDb = new Map(); // custody quantities are part of display balance, never spendable owned inventory
  var decs = new Map();
  function getDec(sym) {
    var d = decs.get(sym);
    if (d === undefined) { d = qtyDecimals(sym); decs.set(sym, d); }
    return d;
  }
  function get(key) { return db.get(key) || 0n; }
  function add(key, sym, sc) {
    if (sc === null || sc === 0n) return;
    var v = get(key) + sc;
    db.set(key, v);
  }
  function custodyOf(key) { return custodyDb.get(key) || 0n; }
  function held(key) { var v = get(key) - custodyOf(key); return v > 0n ? v : 0n; }
  var list = ledgerSortByDate(allTrades || []);
  for (var wi = 0; wi < list.length; wi++) {
    var t = list[wi];
    if (probe && probe.marks.has(t)) { probe.mark(t, held, custodyOf); continue; }
    if (!t || typeof t.accountId !== 'string' || t.accountId === '') continue;
    var sym = ledgerSym(t);
    if (!sym) continue;
    var key = timelineHeldKey(t.accountId, sym);
    var d = getDec(sym);
    var sc = exactScaledOf(t.qty, d);
    if (t.type === 'custody-in' || t.type === 'custody-out') {
      var custodyHeld = custodyDb.get(key) || 0n;
      if (sc !== null && sc > 0n) {
        if (t.type === 'custody-in') {
          add(key, sym, sc);
          custodyDb.set(key, custodyHeld + sc);
        } else {
          var custodyTake = sc < custodyHeld ? sc : custodyHeld;
          add(key, sym, -custodyTake);
          custodyDb.set(key, custodyHeld - custodyTake);
          if (probe) probe.take(t, key + '\u0002custody', custodyHeld - custodyTake);
          // The handover fee is a separate outflow from owned inventory.
          var custodyFeeSc = exactScaledOf(t.networkFee, d);
          if (custodyFeeSc !== null && custodyFeeSc > 0n) {
            var ownedAvailable = held(key);
            var ownedFeeTake = custodyFeeSc < ownedAvailable ? custodyFeeSc : ownedAvailable;
            if (ownedFeeTake > 0n) add(key, sym, -ownedFeeTake);
            if (probe) probe.take(t, key, ownedAvailable - ownedFeeTake);
          }
        }
      }
      continue;
    }
    if (t.type === 'buy' || t.type === 'income') {
      if (sc !== null && sc > 0n) add(key, sym, sc);
      continue;
    }
    var isExp = (t.type === 'expense') && !(t.qty === undefined || t.qty === null || String(t.qty).trim() === '');
    if (t.type === 'sell' || isExp) {
      if (sc === null || sc <= 0n) continue; // nothing to sell
      var avail = held(key);
      var lean = sc < avail ? sc : avail; // engine clamps oversells
      add(key, sym, -lean);
      if (probe) probe.take(t, key, avail - lean);
      continue;
    }
    if (t.type !== 'transfer') continue;
    if (sc === null || sc <= 0n) continue;
    var nfRaw = (t.networkFee === undefined || t.networkFee === null || String(t.networkFee).trim() === '') ? '0' : t.networkFee;
    var nfSc = exactScaledOf(nfRaw, d);
    if (nfSc === null || nfSc < 0n || nfSc >= sc) continue; // structurally invalid rows never book
    var totalNetSc = sc - nfSc;
    var exactLegs = [];
    var explicitExact = transferSourcesOf(t);
    if (t.sources !== undefined && t.sources !== null && explicitExact === false) continue;
    if (explicitExact) {
      for (var eli = 0; eli < explicitExact.length; eli++) {
        var exs = explicitExact[eli];
        var exq = exactScaledOf(exs.qtyRaw, d);
        var exf = exactScaledOf(exs.feeRaw, d);
        if (exq === null || exq <= 0n || exf === null || exf < 0n) { exactLegs = []; break; }
        exactLegs.push({ accountId: exs.accountId, qty: exq, fee: exf });
      }
    }
    if (!exactLegs.length) exactLegs = [{ accountId: String(t.accountId || ''), qty: sc, fee: nfSc }];
    // BTC runs on the msat grid, but a transfer written entirely in whole
    // sats (every on-chain move) keeps splitting and flooring in whole
    // sats, exactly as before the grid widened: on-chain never gains msat.
    var unit = exactSatUnit(sym, d, t, exactLegs);
    function fl(v) { return unit > 1n && v > 0n ? v - (v % unit) : v; }
    var movedNetSc = 0n;
    exactLegs.forEach(function (leg) {
      var lk = timelineHeldKey(leg.accountId, sym);
      var avail = held(lk);
      var moved = leg.qty < avail ? leg.qty : avail;
      var feeMoved = leg.qty > 0n ? fl((leg.fee * moved) / leg.qty) : 0n;
      add(lk, sym, -moved);
      if (probe) probe.take(t, lk, avail - moved);
      leg.__key = lk;
      leg.__net = moved - feeMoved;
      movedNetSc += leg.__net;
    });
    var outs = (Array.isArray(t.outputs) && t.outputs.length) ? t.outputs : null;
    var hasTo = (t.toAccountId !== undefined && t.toAccountId !== null && String(t.toAccountId).trim() !== '');
    if (!outs && !hasTo) {
      // Same-account sweep: each source keeps its own net.
      exactLegs.forEach(function (leg) {
        if (leg.__net > 0n) add(leg.__key, sym, leg.__net);
      });
      continue;
    }
    if (!outs) {
      // Legacy single destination. Cross-fiat arrivals land at the
      // destination's own grid via the stored converted amount.
      var dSym = (t.toSymbol !== undefined && t.toSymbol !== null && String(t.toSymbol).trim() !== '')
        ? String(t.toSymbol).trim().toUpperCase() : sym;
      if (dSym === sym) {
        if (movedNetSc > 0n) add(timelineHeldKey(String(t.toAccountId).trim(), sym), sym, movedNetSc);
      } else {
        var dDec = getDec(dSym);
        var arrSc = exactScaledOf(t.toQty, dDec);
        if (arrSc !== null && arrSc > 0n) {
          var leanArrLegacy = totalNetSc > 0n ? (arrSc * movedNetSc) / totalNetSc : 0n; // another asset's grid
          if (leanArrLegacy > 0n) add(timelineHeldKey(String(t.toAccountId).trim(), dSym), dSym, leanArrLegacy);
        }
      }
      continue;
    }
    // Multi-recipient: the same-account remainder and internal same-symbol
    // rows stay in the pool; cross-fiat rows arrive at their converted qty;
    // external spend rows leave (already debited above). Every share scales
    // with each source's actually moved net slice, floored on the grid like
    // the engines.
    var selfSc = exactScaledOf(t.selfQty, d);
    if (selfSc !== null && selfSc > 0n && totalNetSc > 0n && movedNetSc > 0n) {
      // The remainder scales with what actually moved, like every recipient
      // row. Legs that also receive a recipient row fund their own return
      // first; the rest is split by largest remainder so the shares add up
      // to the remainder exactly (no floored dust).
      var selfEff = fl((selfSc * movedNetSc) / totalNetSc);
      var coverRows = [];
      outs.forEach(function (o) {
        if (!o) return;
        var cvDest = transferFundingDest(o, sym);
        var cvSc = exactScaledOf(o.qty, d);
        if (cvDest && cvSc !== null && cvSc > 0n) coverRows.push({ destId: cvDest, qty: fl((cvSc * movedNetSc) / totalNetSc) });
      });
      // Split in whole units of the grid in use (sats for an all-sats
      // transfer), so the shares stay on it.
      var selfShares = transferSelfSplitExact(
        exactLegs.map(function (leg) { return leg.__net / unit; }),
        exactLegs.map(function (leg) { return leg.accountId; }),
        selfEff / unit,
        coverRows.map(function (r) { return { destId: r.destId, qty: r.qty / unit }; })
      ).map(function (v) { return v * unit; });
      exactLegs.forEach(function (leg, li) {
        if (selfShares[li] > 0n) add(leg.__key, sym, selfShares[li]);
      });
    }
    for (var oi = 0; oi < outs.length; oi++) {
      var o = outs[oi];
      if (!o) continue;
      var osSc = exactScaledOf(o.qty, d);
      if (osSc === null || osSc <= 0n) continue;
      var destId = (o.toAccountId !== undefined && o.toAccountId !== null) ? String(o.toAccountId).trim() : '';
      if (destId !== '') {
        var dSymO = (o.toSymbol !== undefined && o.toSymbol !== null && String(o.toSymbol).trim() !== '')
          ? String(o.toSymbol).trim().toUpperCase() : sym;
        if (dSymO === sym) {
          var keep = totalNetSc > 0n ? fl((osSc * movedNetSc) / totalNetSc) : 0n;
          if (keep > 0n) add(timelineHeldKey(destId, sym), sym, keep);
          continue;
        }
        var dDecO = getDec(dSymO);
        var arrO = exactScaledOf(o.toQty, dDecO);
        if (arrO !== null && arrO > 0n) {
          var leanArr = totalNetSc > 0n ? (arrO * movedNetSc) / totalNetSc : 0n;
          if (leanArr > 0n) add(timelineHeldKey(destId, dSymO), dSymO, leanArr);
        }
      }
    }
  }
  return { db: db, decimals: decs };
}

// Exact holding string for one (account, symbol) pair, or summed across all
// accounts when accountId is null. Fixed decimals like fmtQty's exact path
// (BTC: satoshis, or msat when a Lightning amount carries them).
// Null when nothing is tracked (the caller falls back to its own render).
function exactQtyHeldString(allTrades, accountId, symbol) {
  try {
    return exactQtyHeldStringFrom(exactQtyHeldMap(allTrades), accountId, symbol);
  } catch (e) { return null; }
}

// The same answer from a walk already made (exactQtyHeldMap): a view that
// needs several balances of one ledger walks it once.
function exactQtyHeldStringFrom(w, accountId, symbol) {
  try {
    var sym = String(symbol || '').trim().toUpperCase();
    if (!sym || !w || !w.db) return null;
    var d = (w.decimals.get(sym) !== undefined) ? w.decimals.get(sym) : qtyDecimals(sym);
    var total = 0n;
    var matchAccts = (accountId === null || accountId === undefined) ? null : (Array.isArray(accountId) ? accountId.map(String) : [String(accountId)]);
    w.db.forEach(function (sc, key) {
      var parts = String(key).split('\u0001');
      if (matchAccts !== null && matchAccts.indexOf(parts[0]) === -1) return;
      if (parts[1] !== sym) return;
      total += sc;
    });
    // BTC keeps its satoshi shape (8 decimals) unless msat are present.
    if (sym === 'BTC' && d === LIGHTNING_DECIMALS) return btcFixedText(exactToStringFixed(total, d));
    return exactToStringFixed(total, d);
  } catch (e) { return null; }
}

// Gives every open row of a joint run (computePortfolio().byAccount) its
// exact balance as `qtyExact`, for display: the engines hold quantities as
// floats, which drop digits past the ~16th (the last wei of an ETH balance).
// `qtyHeld` and all money math stay as they are. One walk, linear.
function noteExactHeld(byAccount, trades) {
  if (!byAccount) return;
  try {
    var w = exactQtyHeldMap(trades);
    Object.keys(byAccount).forEach(function (accId) {
      byAccount[accId].forEach(function (row) {
        if (!row || !(Number(row.qtyHeld) > 0)) return;
        var sym = String(row.symbol || '').trim().toUpperCase();
        var sc = w.db.get(timelineHeldKey(accId, sym));
        if (sc !== undefined && sc > 0n) row.qtyExact = exactNumOrStr(sc, qtyDecimals(sym));
      });
    });
  } catch (e) { /* display falls back to the float quantity */ }
}

// Form-facing quantity text: the stored exact digits in plain decimal form
// (a round-trip number like 1e-18 reads "0.000000000000000001", exponent
// forms never leak into inputs). Garbage passes through untouched.
function qtyUiText(raw, symbol) {
  try {
    if (raw === undefined || raw === null || String(raw).trim() === '') return '';
    var dec = qtyDecimals(symbol);
    var sc = exactScaledOf(raw, dec);
    return (sc !== null) ? exactToStringTrim(sc, dec) : String(raw);
  } catch (e) { return String(raw); }
}

// Display-side trim for exact fixed strings: BTC and XMR keep their fixed
// satoshi/piconero grids (the padding is the identity there); EVM tokens
// drop the 18-dec zero padding so long walls never bully the card cells —
// trailing zeros carry no information and the popup still shows every
// exact digit the value actually has. BTC prints satoshis (8 decimals) and
// grows to msat (11) only when a Lightning amount actually carries them.
function qtyDisplayTrim(txt, symbol) {
  if (txt === null || txt === undefined) return txt;
  var s = String(symbol || '').trim().toUpperCase();
  if (s === 'BTC') {
    var b = btcFixedText(txt);
    return b === null ? txt : b;
  }
  if (s === 'XMR') return txt;
  return qtyUiText(txt, s);
}

// BTC on its display grid: exactly 8 decimals, or 11 when the amount has
// sub-satoshi (msat) digits. Null for anything that is not a number.
function btcFixedText(raw) {
  var sc = exactScaledOf(raw, LIGHTNING_DECIMALS);
  if (sc === null) return null;
  if (sc % 1000n === 0n) return exactToStringFixed(sc / 1000n, 8);
  return exactToStringFixed(sc, LIGHTNING_DECIMALS);
}

// The msat count a BTC amount really carries, for display. Stored amounts
// (strings, or numbers with at most 11 decimals) are taken as they are. A
// float that came out of arithmetic (0.1 / 3, a proportional lot share)
// counts as msat only when it sits within float noise of the msat grid;
// anything else is not a Lightning amount and keeps the satoshi display.
function btcMsatDigits(n) {
  if (typeof n !== 'number') return btcToMsat(n);
  if (!isFinite(n)) return null;
  var txt = String(n);
  var m = /\.(\d+)$/.exec(txt);
  if (txt.indexOf('e') === -1 && (!m || m[1].length <= LIGHTNING_DECIMALS)) return btcToMsat(txt);
  var sc = btcToMsat(txt);
  if (sc === null) return null;
  var back = Number(exactToStringFixed(sc, LIGHTNING_DECIMALS));
  var tol = Math.max(1e-14, Math.abs(n) * 1e-15); // a few float ulps, far below half a msat
  return Math.abs(back - n) <= tol ? sc : (sc - (sc % 1000n));
}

// --- Satoshi units (Lightning is denominated in sats) ---
// A BTC amount (number or exact string) as an exact msat count, or null.
function btcToMsat(raw) {
  return exactScaledOf(raw, LIGHTNING_DECIMALS);
}
// A sats amount typed by the owner ("1234.567") as BTC, exactly: a number
// when it round-trips, the exact digit string otherwise. Null for garbage.
// Digits past the msat are quantized half-up; check satsOverPrecise first.
function satsToBtc(raw) {
  var msat = exactScaledOf(raw, 3);
  if (msat === null) return null;
  return exactNumOrStr(msat, LIGHTNING_DECIMALS);
}
// True when a sats entry carries digits past the millisatoshi.
function satsOverPrecise(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return false;
  var hi = exactScaledOf(raw, 30);
  if (hi === null) return false;
  return hi % exactPow10(27) !== 0n;
}
// BTC as plain sats text for inputs ("1234.567", trailing zeros trimmed).
function btcToSatsText(raw) {
  var msat = btcToMsat(raw);
  if (msat === null) return '';
  return exactToStringTrim(msat, 3);
}
var satsIntFmt = null;
var satsDecimalSep = null; // the locale's decimal separator, read once
// BTC as display sats: "12,345 sats", "12,345.678 sats" (msat digits only
// when present, trimmed). `bare` drops the unit. '—' for garbage.
function fmtSats(raw, bare) {
  var msat = btcToMsat(raw);
  if (msat === null) return '—';
  var neg = msat < 0n;
  var a = neg ? -msat : msat;
  var whole = a / 1000n;
  var frac = (a % 1000n).toString();
  while (frac.length < 3) frac = '0' + frac;
  frac = frac.replace(/0+$/, '');
  var intTxt;
  try {
    if (!satsIntFmt) satsIntFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
    intTxt = satsIntFmt.format(whole);
  } catch (e) { intTxt = whole.toString(); }
  if (satsDecimalSep === null) {
    satsDecimalSep = '.';
    try {
      var parts = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1 }).formatToParts(1.5);
      for (var i = 0; i < parts.length; i++) if (parts[i].type === 'decimal') satsDecimalSep = parts[i].value;
    } catch (e2) { satsDecimalSep = '.'; }
  }
  var dec = satsDecimalSep;
  var out = (neg && a !== 0n ? '-' : '') + intTxt + (frac ? dec + frac : '');
  return bare ? out : out + ' sats';
}
