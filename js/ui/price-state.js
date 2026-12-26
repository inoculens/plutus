'use strict';
// Live price state of the current session and the "loading" placeholders.

var livePrices = {}; // SYM (uppercased) -> number|null, latest known live price
var priceLoading = {}; // SYM -> true while the current refresh generation is still fetching it
var PRICE_LOADING_TEXT = '…';
var PRICE_LOADING_TITLE = 'Fetching live price — no error yet';

// A symbol whose price comes from a live source (a set manual override
// counts): only these can be "loading" or "unreachable". Cash/custom kinds
// and sourceless tickers are manual-by-design and show the plain unknown
// placeholder instead — never a spinner, never a banner.
function hasCommoditySource(sym) {
  try { if (stooqCommoditySymbol(sym)) return true; } catch (e) { /* fall through */ }
  try { if (goldApiSymbol(sym)) return true; } catch (e) { /* fall through */ }
  return false;
}

function isActionablePriceSymbol(s, kinds) {
  var up = String(s || '').toUpperCase();
  var keyParts = splitPriceKey(up); // KIND:SYM carries its own kind
  var keyKind = null;
  if (keyParts) { up = keyParts.sym; keyKind = keyParts.kind; }
  var kd = null;
  try {
    if (keyKind !== null) kd = keyKind;
    else if (kinds && Object.prototype.hasOwnProperty.call(kinds, up)) kd = kinds[up];
    else if (kinds) {
      var ks = Object.keys(kinds);
      for (var i = 0; i < ks.length; i++) {
        if (String(ks[i]).toUpperCase() === up) { kd = kinds[ks[i]]; break; }
      }
    }
  } catch (e) { kd = null; }
  var kdl = (typeof kd === 'string') ? kd.trim().toLowerCase() : '';
  try { if (priceOverrideEntry(up, kdl || undefined) !== null) return true; } catch (e) { /* fall through */ }
  if (kdl === 'cash' || kdl === 'custom') return false;
  if (kdl === 'stock') return true;
  if (kdl === 'commodity') return hasCommoditySource(up);
  try { if (SYMBOL_MAP && SYMBOL_MAP[up]) return true; } catch (e) { /* fall through */ }
  return false;
}

function isPriceLoading(sym, accountId) {
  try {
    var up = String(sym || '').toUpperCase();
    return !!priceLoading[accountId === undefined ? up : priceKeyForAccount(up, accountId)];
  } catch (e) { return false; }
}

function anyPriceLoading() {
  try { return Object.keys(priceLoading).length > 0; } catch (e) { return false; }
}

// Paint a value element into/out of the loading state. Same box, same
// layout — only the text, a pulse class and an honest tooltip change.
function paintLoading(el, on, label) {
  try {
    if (!el || !el.classList) return;
    if (on) {
      el.classList.add('is-loading');
      el.setAttribute('aria-label', String(label || 'Price') + ' is loading');
      el.title = PRICE_LOADING_TITLE;
    } else {
      el.classList.remove('is-loading');
      el.removeAttribute('aria-label');
      el.removeAttribute('title');
    }
  } catch (e) { /* decorative only */ }
}

// True while a live price one of the account's debt positions is valued in
// is still loading.
function debtPricesLoading(account) {
  return accountDebtPositions(account).some(reportedPriceLoading);
}

// Same for the account's stake rewards.
function stakeRewardPricesLoading(account) {
  return accountStakeRewards(account).some(reportedPriceLoading);
}

function reportedPriceLoading(p) {
  var pt = String(p.assetTicker || '').trim().toUpperCase();
  return !!pt && (isPriceLoading(pt) || isPriceLoading(priceKeyOf(pt, p.assetKind)));
}

// Price keys the owner still has a stake in: anything held in an account, a
// debt still owed, a reward or lending still open. A price missing for any
// other asset changes no figure. Null when it cannot be told (treat every
// asset as held then).
function heldPriceKeys(st) {
  try {
    var held = dict();
    exactQtyHeldMap(st.trades || []).db.forEach(function (sc, key) {
      if (!(sc > 0n)) return;
      var parts = String(key).split('\u0001');
      held[priceKeyForAccount(parts[1], parts[0])] = true;
    });
    (st.accounts || []).forEach(function (a) {
      accountBalancePositions(a).forEach(function (p) {
        var last = latestDebtBalanceSnapshot(p);
        if (!last || !(Number(last.amount) > 0 || Number(last.pledged) > 0)) return;
        held[priceKeyOf(p.assetTicker || a.ticker, p.assetKind || a.kind)] = true;
      });
    });
    return held;
  } catch (e) { return null; }
}

// Silent notes on live prices that need no attention: a held coin shown at its
// last traded price, and an asset without a price that is not held.
function notePriceSilence(syms, kinds, held, missing) {
  function nameOf(key) {
    var kp = splitPriceKey(key);
    return kp ? kp.sym + ' (' + kp.kind + ')' : key;
  }
  syms.forEach(function (key) {
    var kp = splitPriceKey(key);
    if (kp && kp.kind !== 'crypto') return;
    if (!kp && kinds && kinds[key] && String(kinds[key]).toLowerCase() !== 'crypto') return;
    var at = lastPriceQuiet[kp ? kp.sym : key];
    if (!at || missing.indexOf(key) !== -1 || (held && !held[key])) return;
    try { if (priceOverrideEntry(kp ? kp.sym : key, 'crypto') !== null) return; } catch (e) { /* no override */ }
    var when = notifWhen(at);
    notifySilent('price-quiet:' + key, nameOf(key) + ' has not traded lately. Its last price is used.', {
      title: nameOf(key) + ' price',
      lines: ['Last traded price from ' + when + '.', 'It updates by itself when the coin trades again. After 31 days without a trade the price counts as unknown.']
    });
  });
  if (!held) return;
  missing.forEach(function (key) {
    if (held[key]) return;
    notifySilent('price-unheld:' + key, 'No live price for ' + nameOf(key) + '. You hold none, so no total is affected.', {
      title: nameOf(key) + ' price',
      lines: [lastPriceErrors[key] || 'price unavailable']
    });
  });
}
