'use strict';
// Live crypto price venues: one adapter per public, keyless, CORS-open
// market-data API. Each adapter resolves a list of observations
// {b: base, q: quote, p: price, t: ms or 0} and never rejects (a failure
// resolves []). js/prices/consensus.js turns them into one price.
//
// Which ticker means which coin is venue-specific, so a symbol is only read
// from a venue whose market for it was verified to be the same asset as the
// CoinGecko id in SYMBOL_MAP: on 2026-11-29 every listed market was within
// 1% of CoinGecko's USD price, which also leaves out thin books. Renamed,
// migrated or delisted tickers (MATIC, Coinbase's MNT = Mongolian tugrik,
// Binance's stale MKR/EOS/FTM/XMR/LRC/HNT pairs, ...) are left out on
// purpose: a ticker missing here is simply not asked from that venue.
// AMP (2026-12-25, same check): Gemini lists it too, but quotes it in steps
// of 0.00001 USD, about 2% of its price, so it is left out there.
// BTRST (Braintrust) and BNT (Bancor) were added the same day after the same
// check. BNT is left out of Crypto.com (1.3% off) and of OKX and Gate (a few
// hundred dollars a day, hours between trades). MOBILE (Helium Mobile) trades
// on Solana pools only: Coinbase's retail rate still follows them (within 1%),
// while its exchange market is delisted. COVAL has no verified exchange at all:
// one Uniswap pool is left, and Coinbase's rate strays from it by up to 6%.

var VENUE_TIMEOUT_MS = 8000;
var VENUE_SNAPSHOT_TTL_MS = 20000;

// Base symbols per venue, quoted as the venue's comment says. USDT, USDC and
// the fiat bridges are requested separately (VENUE_HELPERS below).
var VENUE_SYMBOLS = {
  // Coinbase retail exchange-rates (asset code, priced against USD)
  coinbase: 'BTC ETH SOL BNB XRP ADA DOGE AVAX LINK DOT LTC BCH XLM ATOM UNI NEAR ARB OP POL APT INJ SUI SEI TIA ' +
    'PEPE SHIB TON ICP FIL ETC HBAR VET RENDER FET STX MKR AAVE CRV LDO SAND MANA AXS CHZ ENJ BAT ZEC DASH XTZ ' +
    'EOS KSM ALGO THETA FTM KAVA RUNE WBTC RPL SNX COMP YFI SUSHI PYTH ONDO TAO CRO GRT IMX ENS LRC QNT CAKE EGLD ' +
    'GALA APE JASMY HNT WIF BONK FLOKI RAY PENDLE ENA STRK ZK W BLUR ORCA PAXG DAI AMP BTRST BNT MOBILE',
  // Coinbase Exchange products SYM-USD
  coinbaseExchange: 'BTC ETH SOL BNB XRP ADA DOGE AVAX LINK DOT LTC BCH XLM ATOM UNI NEAR ARB OP POL APT INJ SUI SEI ' +
    'TIA PEPE SHIB TON ICP FIL ETC HBAR VET RENDER FET STX AAVE CRV LDO SAND MANA AXS CHZ BAT ZEC DASH XTZ KSM ALGO ' +
    'KAVA RPL SNX COMP YFI SUSHI PYTH ONDO TAO CRO GRT IMX ENS QNT CAKE EGLD APE JASMY HNT WIF BONK FLOKI RAY PENDLE ' +
    'ENA STRK ZK W BLUR ORCA PAXG AMP BTRST BNT',
  // Kraken pairs SYMUSD (KRAKEN_PAIRS lists the differently named ones)
  kraken: 'AAVE ADA ALGO APE APT ARB AR ASTR ATOM AVAX AXS BAT BCH BLUR BNB BONK CAKE CELO CHZ COMP CRO CRV DASH DOT ' +
    'EGLD ENA ENJ ENS FET FIL FLOKI FLOW GALA GRT HBAR HNT ICP IMX INJ JASMY JUP KAS KAVA KSM LDO LINK LRC MANA MNT ' +
    'NEAR ONDO OP ORCA PAXG PENDLE PEPE POL PYTH QNT RAY RENDER RPL RUNE SAND SEI SHIB SNX SOL STRK STX SUI SUSHI TAO ' +
    'TIA TON TRX UNI VET WBTC WIF W XAUT ETC ETH LTC XTZ XLM XMR XRP ZEC YFI ZK BTC DOGE DAI BNT',
  // Binance spot SYMUSDT
  binance: 'BTC ETH SOL BNB XRP ADA DOGE AVAX LINK DOT LTC BCH XLM ATOM UNI TRX NEAR ARB OP POL APT INJ SUI SEI TIA ' +
    'PEPE SHIB ICP FIL ETC HBAR VET RENDER FET STX AAVE CRV LDO AR SAND MANA AXS CHZ ENJ BAT ZEC DASH XTZ KSM ALGO ' +
    'THETA CELO KAVA RUNE WBTC RPL SNX COMP YFI SUSHI ASTR JUP PYTH ONDO TAO GRT IMX ENS QNT CAKE EGLD FLOW GALA APE ' +
    'JASMY WIF BONK FLOKI RAY PENDLE ENA STRK ZK W BLUR ORCA PAXG XAUT AMP BNT',
  // OKX spot SYM-USDT
  okx: 'BTC ETH SOL BNB XRP ADA DOGE AVAX LINK DOT LTC BCH XLM ATOM UNI TRX NEAR ARB OP POL APT INJ SUI SEI TIA PEPE ' +
    'SHIB ICP FIL ETC HBAR RENDER FET STX AAVE CRV LDO AR SAND MANA AXS CHZ ENJ BAT ZEC DASH XTZ KSM ALGO THETA CELO ' +
    'RPL SNX COMP YFI SUSHI ASTR JUP PYTH ONDO TAO CRO GRT IMX ENS LRC EGLD FLOW GALA APE WIF BONK FLOKI RAY PENDLE ' +
    'ENA STRK ZK W BLUR PAXG XAUT',
  // Gate spot SYM_USDT
  gate: 'BTC ETH SOL BNB XRP ADA DOGE AVAX LINK DOT LTC BCH XLM ATOM UNI TRX NEAR ARB OP POL APT INJ SUI SEI TIA PEPE ' +
    'SHIB ICP FIL ETC HBAR VET RENDER FET KAS MNT STX AAVE CRV LDO AR SAND MANA AXS CHZ BAT ZEC DASH XTZ KSM ALGO ' +
    'THETA CELO KAVA RUNE WBTC RPL SNX COMP SUSHI ASTR JUP PYTH ONDO TAO CRO GRT IMX ENS LRC QNT CAKE EGLD FLOW GALA ' +
    'APE JASMY HNT WIF BONK FLOKI RAY PENDLE ENA STRK ZK W BLUR ORCA PAXG XAUT AMP BTRST',
  // Gemini SYMUSD
  gemini: 'BTC ETH SOL XRP DOGE AVAX LINK DOT LTC BCH ATOM UNI TRX NEAR ARB POL INJ PEPE SHIB FIL FET AAVE CRV ZEC ' +
    'FTM JUP PYTH GRT IMX APE HNT PAXG XAUT',
  // Crypto.com Exchange SYM_USD
  cryptocom: 'BTC ETH SOL XRP ADA DOGE AVAX LINK DOT LTC BCH XLM ATOM UNI NEAR ARB OP POL APT INJ SUI SEI TIA PEPE ' +
    'SHIB ICP FIL ETC HBAR VET RENDER FET STX AAVE CRV LDO AR SAND MANA AXS CHZ ENJ BAT XTZ KSM ALGO THETA KAVA RUNE ' +
    'WBTC RPL SNX COMP YFI SUSHI ASTR JUP PYTH ONDO TAO CRO GRT IMX QNT EGLD FLOW GALA APE JASMY HNT WIF BONK FLOKI ' +
    'RAY PENDLE ENA STRK ZK W PAXG XAUT AMP',
  // Bitget spot SYMUSDT
  bitget: 'BTC ETH SOL BNB XRP ADA DOGE AVAX LINK DOT LTC BCH XLM ATOM UNI TRX NEAR ARB OP POL APT INJ SUI SEI TIA ' +
    'PEPE SHIB ICP FIL ETC HBAR VET RENDER FET KAS STX AAVE CRV LDO AR SAND MANA AXS CHZ ENJ BAT ZEC XTZ KSM ALGO ' +
    'CELO KAVA WBTC SNX COMP SUSHI ASTR JUP PYTH ONDO TAO IMX ENS QNT CAKE GALA APE JASMY HNT WIF BONK FLOKI RAY ' +
    'PENDLE ENA STRK ZK W ORCA PAXG XAUT',
  // Bitvavo SYM-EUR
  bitvavo: 'BTC ETH SOL BNB XRP ADA DOGE AVAX LINK DOT LTC BCH XLM ATOM UNI TRX NEAR ARB POL APT INJ SUI SEI TIA PEPE ' +
    'SHIB ICP FIL ETC HBAR VET RENDER FET KAS STX AAVE CRV LDO SAND MANA AXS CHZ ENJ BAT KSM ALGO CELO RUNE RPL SNX ' +
    'YFI SUSHI ASTR JUP PYTH ONDO TAO CRO GRT IMX ENS LRC QNT CAKE EGLD APE JASMY HNT WIF BONK FLOKI RAY ENA STRK ORCA AMP BNT'
};

// Kraken pairs whose request name (altname) or answer key differs from
// SYMUSD: 'altname answerKey'.
var KRAKEN_PAIRS = {
  BTC: 'XBTUSD XXBTZUSD', DOGE: 'XDGUSD', ETH: 'ETHUSD XETHZUSD', ETC: 'ETCUSD XETCZUSD', LTC: 'LTCUSD XLTCZUSD',
  XLM: 'XLMUSD XXLMZUSD', XMR: 'XMRUSD XXMRZUSD', XRP: 'XRPUSD XXRPZUSD', ZEC: 'ZECUSD XZECZUSD'
};

// Stablecoin and fiat bridge markets per venue, verified the same day:
// market -> 'BASE QUOTE'. They price USDT/USDC holdings, turn USDT/EUR
// quotes into USD, and give a live USD->fiat rate for the display currency.
var VENUE_HELPERS = {
  kraken: { USDTUSD: 'USDT USD', USDTZUSD: 'USDT USD', USDCUSD: 'USDC USD', EURUSD: 'EUR USD', ZEURZUSD: 'EUR USD',
    GBPUSD: 'GBP USD', ZGBPZUSD: 'GBP USD', USDCHF: 'USD CHF' },
  binance: { EURUSDT: 'EUR USDT', USDCUSDT: 'USDC USDT' },
  okx: { 'USDT-USD': 'USDT USD', 'USDC-USDT': 'USDC USDT', 'USDT-EUR': 'USDT EUR', 'USDC-EUR': 'USDC EUR' },
  gate: { USDC_USDT: 'USDC USDT' },
  gemini: { USDTUSD: 'USDT USD', USDCUSD: 'USDC USD' },
  cryptocom: { USDT_USD: 'USDT USD', EUR_USDT: 'EUR USDT' },
  bitget: { USDCUSDT: 'USDC USDT' },
  bitvavo: { 'USDC-EUR': 'USDC EUR', 'USDT-EUR': 'USDT EUR' }
};
// Coinbase exchange-rates codes read as USD bridges (fiat + stablecoins).
var COINBASE_RATE_HELPERS = ['USDT', 'USDC', 'EUR', 'GBP', 'CHF', 'RON'];

var venueSymbolSets = null;
function venueHasSymbol(venue, sym) {
  if (!venueSymbolSets) {
    venueSymbolSets = {};
    Object.keys(VENUE_SYMBOLS).forEach(function (v) {
      var set = Object.create(null);
      VENUE_SYMBOLS[v].split(' ').forEach(function (s) { if (s) set[s] = true; });
      venueSymbolSets[v] = set;
    });
  }
  var set = venueSymbolSets[venue];
  return !!(set && set[String(sym || '').toUpperCase()]);
}

function venueSymbolList(venue) {
  return VENUE_SYMBOLS[venue] ? VENUE_SYMBOLS[venue].split(' ').filter(Boolean) : [];
}

// market name -> {b, q} for one venue: the verified symbol markets (built by
// marketOf) plus that venue's helpers.
var venueMarketMaps = {};
function venueMarketMap(venue, marketOf) {
  if (venueMarketMaps[venue]) return venueMarketMaps[venue];
  var map = Object.create(null);
  venueSymbolList(venue).forEach(function (s) {
    [].concat(marketOf(s)).forEach(function (m) { map[m] = { b: s, q: marketQuoteOf(venue) }; });
  });
  var helpers = VENUE_HELPERS[venue] || {};
  Object.keys(helpers).forEach(function (m) {
    var parts = helpers[m].split(' ');
    map[m] = { b: parts[0], q: parts[1] };
  });
  venueMarketMaps[venue] = map;
  return map;
}

function marketQuoteOf(venue) {
  if (venue === 'binance' || venue === 'okx' || venue === 'gate' || venue === 'bitget') return 'USDT';
  if (venue === 'bitvavo') return 'EUR';
  return 'USD';
}

function krakenPairNames(sym) {
  var spec = KRAKEN_PAIRS[sym];
  return spec ? spec.split(' ') : [sym + 'USD'];
}

// Shared, short-lived venue answers: concurrent runs (several price groups,
// the landing ticker, a retry) reuse one request per venue; a failure is
// never cached, so the next run asks again.
var venueSnapshots = {};
function venueSnapshot(key, loader) {
  var now = Date.now();
  var hit = venueSnapshots[key];
  if (hit && now - hit.at < VENUE_SNAPSHOT_TTL_MS) return hit.promise;
  var entry = { at: now, promise: null };
  entry.promise = Promise.resolve().then(loader).then(function (obs) {
    if (!Array.isArray(obs) || !obs.length) {
      if (venueSnapshots[key] === entry) delete venueSnapshots[key];
      return [];
    }
    return obs;
  }, function () {
    if (venueSnapshots[key] === entry) delete venueSnapshots[key];
    return [];
  });
  venueSnapshots[key] = entry;
  return entry.promise;
}

function venueFetchJson(f, url, ms) {
  return fetchWithTimeout(f, url, ms || VENUE_TIMEOUT_MS).then(function (res) {
    if (!res || !res.ok) {
      var err = new Error('venue-http-' + (res && res.status));
      err.status = res && res.status;
      throw err;
    }
    return res.json();
  });
}

function venueObs(b, q, p, t) {
  var price = Number(p);
  if (!isFinite(price) || price <= 0) return null;
  var at = Number(t);
  return { b: b, q: q, p: price, t: isFinite(at) && at > 0 ? at : 0 };
}

function pushObs(list, o) { if (o) list.push(o); }

// --- Adapters -------------------------------------------------------------

// CoinGecko simple/price by id, in the display fiat and USD, with each
// coin's last update time.
function loadCoinGeckoVenue(syms, cur, f) {
  var ids = [];
  var symsById = {};
  syms.concat(['USDT', 'USDC']).forEach(function (s) {
    var id = SYMBOL_MAP[s];
    if (!id) return;
    if (!symsById[id]) { symsById[id] = []; ids.push(id); }
    if (symsById[id].indexOf(s) === -1) symsById[id].push(s);
  });
  var curLow = String(cur || 'USD').toLowerCase();
  var vs = curLow === 'usd' ? 'usd' : curLow + ',usd';
  var url = 'https://api.coingecko.com/api/v3/simple/price?ids=' +
    ids.map(function (id) { return encodeURIComponent(id); }).join(',') +
    '&vs_currencies=' + encodeURIComponent(vs) + '&include_last_updated_at=true';
  return venueSnapshot('coingecko|' + url, function () {
    return venueFetchJson(f, url).then(function (data) {
      var out = [];
      ids.forEach(function (id) {
        var row = data && data[id];
        if (!row || typeof row !== 'object') return;
        var t = Number(row.last_updated_at) * 1000;
        symsById[id].forEach(function (s) {
          if (curLow !== 'usd') pushObs(out, venueObs(s, cur, row[curLow], t));
          pushObs(out, venueObs(s, 'USD', row.usd, t));
        });
      });
      return out;
    });
  });
}

// DefiLlama coins API, keyed by the same CoinGecko ids (USD, timestamped).
function loadDefiLlamaVenue(syms, cur, f) {
  var ids = [];
  var symsById = {};
  syms.concat(['USDT', 'USDC']).forEach(function (s) {
    var id = SYMBOL_MAP[s];
    if (!id) return;
    if (!symsById[id]) { symsById[id] = []; ids.push(id); }
    if (symsById[id].indexOf(s) === -1) symsById[id].push(s);
  });
  var url = 'https://coins.llama.fi/prices/current/' +
    ids.map(function (id) { return 'coingecko:' + encodeURIComponent(id); }).join(',');
  return venueSnapshot('llama|' + url, function () {
    return venueFetchJson(f, url).then(function (data) {
      var coins = data && data.coins;
      var out = [];
      if (!coins || typeof coins !== 'object') return out;
      ids.forEach(function (id) {
        var row = coins['coingecko:' + id];
        if (!row) return;
        symsById[id].forEach(function (s) {
          pushObs(out, venueObs(s, 'USD', row.price, Number(row.timestamp) * 1000));
        });
      });
      return out;
    });
  });
}

// Coinbase retail exchange-rates: every asset and fiat per 1 USD in one call.
function loadCoinbaseRatesVenue(syms, cur, f) {
  return venueSnapshot('coinbase', function () {
    return venueFetchJson(f, 'https://api.coinbase.com/v2/exchange-rates?currency=USD').then(function (data) {
      var rates = data && data.data && data.data.rates;
      var out = [];
      if (!rates || typeof rates !== 'object') return out;
      venueSymbolList('coinbase').concat(COINBASE_RATE_HELPERS).forEach(function (code) {
        var perUsd = Number(rates[code]);
        if (isFinite(perUsd) && perUsd > 0) pushObs(out, venueObs(code, 'USD', 1 / perUsd, 0));
      });
      return out;
    });
  });
}

// Kraken public ticker: every verified pair plus the bridges in one call.
// One unknown pair fails the whole batch (EQuery:Unknown asset pair), so
// that answer falls back to the full ticker list.
function loadKrakenVenue(syms, cur, f) {
  return venueSnapshot('kraken', function () {
    var names = [];
    venueSymbolList('kraken').forEach(function (s) { names.push(krakenPairNames(s)[0]); });
    ['USDTUSD', 'USDCUSD', 'EURUSD', 'GBPUSD', 'USDCHF'].forEach(function (n) { names.push(n); });
    var map = venueMarketMap('kraken', krakenPairNames);
    function parse(data) {
      var result = data && data.result;
      var out = [];
      if (!result || typeof result !== 'object') return out;
      Object.keys(result).forEach(function (key) {
        var m = map[key];
        var last = result[key] && result[key].c;
        if (m && last && last.length) pushObs(out, venueObs(m.b, m.q, last[0], 0));
      });
      return out;
    }
    var base = 'https://api.kraken.com/0/public/Ticker';
    return venueFetchJson(f, base + '?pair=' + names.join(',')).then(function (data) {
      var errors = data && data.error;
      if (Array.isArray(errors) && errors.length) {
        return venueFetchJson(f, base).then(parse);
      }
      return parse(data);
    });
  });
}

// Binance spot: the data-only mirror (data-api.binance.vision answers where
// api.binance.com is region-blocked), then the main host. The rolling 24h
// ticker carries closeTime, so a halted or delisted pair reads as stale.
// HTTP 400 means one listed pair no longer exists: that host's full price
// list is read instead.
var BINANCE_HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com'];
function binanceMarket(s) { return s + 'USDT'; }
function loadBinanceVenue(syms, cur, f) {
  return venueSnapshot('binance', function () {
    var map = venueMarketMap('binance', binanceMarket);
    var list = Object.keys(map);
    function parse(rows) {
      var out = [];
      if (!Array.isArray(rows)) return out;
      rows.forEach(function (row) {
        var m = row && map[String(row.symbol || '').toUpperCase()];
        if (!m) return;
        pushObs(out, venueObs(m.b, m.q, row.lastPrice !== undefined ? row.lastPrice : row.price, row.closeTime));
      });
      return out;
    }
    function host(i) {
      if (i >= BINANCE_HOSTS.length) return Promise.resolve([]);
      var h = BINANCE_HOSTS[i];
      return venueFetchJson(f, h + '/api/v3/ticker/24hr?type=MINI&symbols=' +
        encodeURIComponent(JSON.stringify(list))).then(parse, function (e) {
        if (e && e.status === 400) return venueFetchJson(f, h + '/api/v3/ticker/price').then(parse);
        throw e;
      }).then(function (obs) {
        return obs.length ? obs : host(i + 1);
      }, function () { return host(i + 1); });
    }
    return host(0);
  });
}

// Venues that publish their whole spot ticker list in one small call.
function okxMarket(s) { return s + '-USDT'; }
function loadOkxVenue(syms, cur, f) {
  return venueSnapshot('okx', function () {
    var map = venueMarketMap('okx', okxMarket);
    return venueFetchJson(f, 'https://www.okx.com/api/v5/market/tickers?instType=SPOT').then(function (data) {
      var out = [];
      (data && Array.isArray(data.data) ? data.data : []).forEach(function (row) {
        var m = row && map[row.instId];
        if (m) pushObs(out, venueObs(m.b, m.q, row.last, row.ts));
      });
      return out;
    });
  });
}

function geminiMarket(s) { return s + 'USD'; }
function loadGeminiVenue(syms, cur, f) {
  return venueSnapshot('gemini', function () {
    var map = venueMarketMap('gemini', geminiMarket);
    return venueFetchJson(f, 'https://api.gemini.com/v1/pricefeed').then(function (rows) {
      var out = [];
      (Array.isArray(rows) ? rows : []).forEach(function (row) {
        var m = row && map[String(row.pair || '').toUpperCase()];
        if (m) pushObs(out, venueObs(m.b, m.q, row.price, 0));
      });
      return out;
    });
  });
}

function cryptocomMarket(s) { return s + '_USD'; }
function loadCryptocomVenue(syms, cur, f) {
  return venueSnapshot('cryptocom', function () {
    var map = venueMarketMap('cryptocom', cryptocomMarket);
    return venueFetchJson(f, 'https://api.crypto.com/exchange/v1/public/get-tickers').then(function (data) {
      var rows = data && data.result && data.result.data;
      var out = [];
      (Array.isArray(rows) ? rows : []).forEach(function (row) {
        var m = row && map[row.i];
        if (m) pushObs(out, venueObs(m.b, m.q, row.a, row.t));
      });
      return out;
    });
  });
}

function bitvavoMarket(s) { return s + '-EUR'; }
function loadBitvavoVenue(syms, cur, f) {
  return venueSnapshot('bitvavo', function () {
    var map = venueMarketMap('bitvavo', bitvavoMarket);
    return venueFetchJson(f, 'https://api.bitvavo.com/v2/ticker/price').then(function (rows) {
      var out = [];
      (Array.isArray(rows) ? rows : []).forEach(function (row) {
        var m = row && map[row.market];
        if (m) pushObs(out, venueObs(m.b, m.q, row.price, 0));
      });
      return out;
    });
  });
}

// Venues asked per market: one small request per verified symbol market
// plus each stablecoin bridge, each cached on its own. request(market, base,
// quote) resolves an observation list. Past VENUE_PER_MARKET_MAX symbols the
// venue's full ticker list (one larger request) is read instead, or, for a
// venue without one, only the first VENUE_PER_MARKET_MAX are asked: a run
// never fires a burst that trips the venue's rate limit.
var VENUE_PER_MARKET_MAX = 6;
function perMarketVenue(venue, syms, marketOf, request, fullList) {
  var own = syms.filter(function (s) { return venueHasSymbol(venue, s); });
  if (own.length > VENUE_PER_MARKET_MAX) {
    if (fullList) {
      return venueSnapshot(venue + '|all', function () {
        var map = venueMarketMap(venue, marketOf);
        return fullList(map);
      });
    }
    own = own.slice(0, VENUE_PER_MARKET_MAX);
  }
  var jobs = [];
  own.forEach(function (s) {
    var market = marketOf(s);
    jobs.push(venueSnapshot(venue + '|' + market, function () { return request(market, s, marketQuoteOf(venue)); }));
  });
  var helpers = VENUE_HELPERS[venue] || {};
  Object.keys(helpers).forEach(function (market) {
    var parts = helpers[market].split(' ');
    jobs.push(venueSnapshot(venue + '|' + market, function () { return request(market, parts[0], parts[1]); }));
  });
  return Promise.all(jobs).then(function (lists) {
    var out = [];
    lists.forEach(function (l) { out = out.concat(l || []); });
    return out;
  });
}

function gateMarket(s) { return s + '_USDT'; }
function loadGateVenue(syms, cur, f) {
  var base = 'https://api.gateio.ws/api/v4/spot/tickers';
  return perMarketVenue('gate', syms, gateMarket, function (market, b, q) {
    return venueFetchJson(f, base + '?currency_pair=' + encodeURIComponent(market)).then(function (rows) {
      var row = Array.isArray(rows) ? rows[0] : null;
      var o = row && row.currency_pair === market ? venueObs(b, q, row.last, 0) : null;
      return o ? [o] : [];
    });
  }, function (map) {
    return venueFetchJson(f, base).then(function (rows) {
      var out = [];
      (Array.isArray(rows) ? rows : []).forEach(function (row) {
        var m = row && map[row.currency_pair];
        if (m) pushObs(out, venueObs(m.b, m.q, row.last, 0));
      });
      return out;
    });
  });
}

function bitgetMarket(s) { return s + 'USDT'; }
function loadBitgetVenue(syms, cur, f) {
  var base = 'https://api.bitget.com/api/v2/spot/market/tickers';
  return perMarketVenue('bitget', syms, bitgetMarket, function (market, b, q) {
    return venueFetchJson(f, base + '?symbol=' + encodeURIComponent(market)).then(function (data) {
      var row = data && Array.isArray(data.data) ? data.data[0] : null;
      var o = row && row.symbol === market ? venueObs(b, q, row.lastPr, row.ts) : null;
      return o ? [o] : [];
    });
  }, function (map) {
    return venueFetchJson(f, base).then(function (data) {
      var out = [];
      (data && Array.isArray(data.data) ? data.data : []).forEach(function (row) {
        var m = row && map[row.symbol];
        if (m) pushObs(out, venueObs(m.b, m.q, row.lastPr, row.ts));
      });
      return out;
    });
  });
}

function coinbaseExchangeMarket(s) { return s + '-USD'; }
function loadCoinbaseExchangeVenue(syms, cur, f) {
  return perMarketVenue('coinbaseExchange', syms, coinbaseExchangeMarket, function (market, b, q) {
    return venueFetchJson(f, 'https://api.exchange.coinbase.com/products/' + encodeURIComponent(market) + '/ticker').then(function (data) {
      var o = data ? venueObs(b, q, data.price, data.time ? Date.parse(data.time) : 0) : null;
      return o ? [o] : [];
    });
  });
}

// Every venue, in trust order (rank breaks a two-way disagreement; the
// first member of a family speaks for it). Venues of one family share an
// operator or a data source, so together they count as one vote. Tier 1 is
// asked on every run; tier 2 only for symbols tier 1 left short of
// agreeing quotes (see js/prices/consensus.js).
var PRICE_VENUES = [
  { id: 'kraken', label: 'Kraken', family: 'kraken', tier: 1, load: loadKrakenVenue },
  { id: 'coinbase', label: 'Coinbase', family: 'coinbase', tier: 1, load: loadCoinbaseRatesVenue },
  { id: 'coingecko', label: 'CoinGecko', family: 'coingecko', aggregator: true, tier: 1, load: loadCoinGeckoVenue },
  { id: 'defillama', label: 'DefiLlama', family: 'coingecko', aggregator: true, tier: 1, load: loadDefiLlamaVenue },
  { id: 'binance', label: 'Binance', family: 'binance', tier: 1, load: loadBinanceVenue },
  { id: 'coinbaseExchange', label: 'Coinbase Exchange', family: 'coinbase', tier: 2, load: loadCoinbaseExchangeVenue },
  { id: 'okx', label: 'OKX', family: 'okx', tier: 2, load: loadOkxVenue },
  { id: 'cryptocom', label: 'Crypto.com', family: 'cryptocom', tier: 2, load: loadCryptocomVenue },
  { id: 'gate', label: 'Gate', family: 'gate', tier: 2, load: loadGateVenue },
  { id: 'bitget', label: 'Bitget', family: 'bitget', tier: 2, load: loadBitgetVenue },
  { id: 'bitvavo', label: 'Bitvavo', family: 'bitvavo', tier: 2, load: loadBitvavoVenue },
  { id: 'gemini', label: 'Gemini', family: 'gemini', tier: 2, load: loadGeminiVenue }
];

// Does a venue quote this app ticker? CoinGecko and DefiLlama read every
// SYMBOL_MAP id; exchanges only their verified markets. USDT and USDC are
// read from every venue's bridges.
function venueQuotesSymbol(venue, sym) {
  var s = String(sym || '').toUpperCase();
  if (venue.id === 'coingecko' || venue.id === 'defillama') return !!SYMBOL_MAP[s];
  if (s === 'USDT' || s === 'USDC') {
    if (venue.id === 'coinbase') return true;
    var helpers = VENUE_HELPERS[venue.id] || {};
    return Object.keys(helpers).some(function (m) { return helpers[m].split(' ')[0] === s; });
  }
  return venueHasSymbol(venue.id, s);
}

// Labels of the venues that can quote a ticker (diagnostics, tests).
function liveVenuesFor(sym) {
  return PRICE_VENUES.filter(function (v) { return venueQuotesSymbol(v, sym); }).map(function (v) { return v.label; });
}
