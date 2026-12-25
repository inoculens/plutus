'use strict';
// Asset symbol maps shared by the live and historical price sources.
//
// Live crypto prices: resolution order per symbol: (1) manual override from
// live loadState().priceOverrides (wins, no network), (2) a 60s in-memory
// cache, (3) the multi-venue consensus for mapped symbols (CoinGecko by the
// id below, plus the exchanges in js/prices/venues.js), (4) a cached price
// from the last 15 minutes, else null for unknown tickers or failed fetches.
// Never throws to the UI. The UI reads them via refreshAllPrices.

var SYMBOL_MAP = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  SOL: 'solana',
  BNB: 'binancecoin',
  XRP: 'ripple',
  ADA: 'cardano',
  DOGE: 'dogecoin',
  AVAX: 'avalanche-2',
  LINK: 'chainlink',
  DOT: 'polkadot',
  LTC: 'litecoin',
  BCH: 'bitcoin-cash',
  XLM: 'stellar',
  ATOM: 'cosmos',
  UNI: 'uniswap',
  TRX: 'tron',
  NEAR: 'near',
  ARB: 'arbitrum',
  OP: 'optimism',
  USDC: 'usd-coin',
  USDT: 'tether',
  DAI: 'dai',
  MATIC: 'matic-network',
  POL: 'polygon-ecosystem-token',
  APT: 'aptos',
  INJ: 'injective-protocol',
  SUI: 'sui',
  SEI: 'sei-network',
  TIA: 'celestia',
  PEPE: 'pepe',
  SHIB: 'shiba-inu',
  TON: 'the-open-network',
  ICP: 'internet-computer',
  FIL: 'filecoin',
  ETC: 'ethereum-classic',
  HBAR: 'hedera-hashgraph',
  VET: 'vechain',
  RENDER: 'render-token',
  FET: 'fetch-ai',
  KAS: 'kaspa',
  MNT: 'mantle',
  STX: 'blockstack',
  MKR: 'maker',
  AAVE: 'aave',
  CRV: 'curve-dao-token',
  LDO: 'lido-dao',
  AR: 'arweave',
  SAND: 'the-sandbox',
  MANA: 'decentraland',
  AXS: 'axie-infinity',
  CHZ: 'chiliz',
  ENJ: 'enjincoin',
  BAT: 'basic-attention-token',
  ZEC: 'zcash',
  DASH: 'dash',
  XTZ: 'tezos',
  EOS: 'eos',
  KSM: 'kusama',
  ALGO: 'algorand',
  THETA: 'theta-token',
  FTM: 'fantom',
  CELO: 'celo',
  KAVA: 'kava',
  RUNE: 'thorchain',
  WBTC: 'wrapped-bitcoin',
  WSTETH: 'wrapped-steth',
  RPL: 'rocket-pool',
  SNX: 'havven',
  COMP: 'compound-governance-token',
  YFI: 'yearn-finance',
  SUSHI: 'sushi',
  ASTR: 'astar',
  JUP: 'jupiter-exchange-solana',
  PYTH: 'pyth-network',
  ONDO: 'ondo-finance',
  TAO: 'bittensor',
  XMR: 'monero',
  CRO: 'crypto-com-chain',
  GRT: 'the-graph',
  IMX: 'immutable-x',
  ENS: 'ethereum-name-service',
  LRC: 'loopring',
  QNT: 'quant-network',
  CAKE: 'pancakeswap-token',
  EGLD: 'elrond-erd-2',
  FLOW: 'flow',
  GALA: 'gala',
  APE: 'apecoin',
  JASMY: 'jasmycoin',
  HNT: 'helium',
  WIF: 'dogwifcoin',
  BONK: 'bonk',
  FLOKI: 'floki',
  RAY: 'raydium',
  PENDLE: 'pendle',
  ENA: 'ethena',
  STRK: 'starknet',
  ZK: 'zksync',
  W: 'wormhole',
  BLUR: 'blur',
  ORCA: 'orca',
  PAXG: 'pax-gold',
  XAUT: 'tether-gold',
  AMP: 'amp-token',
  BTRST: 'braintrust',
  BNT: 'bancor',
  MOBILE: 'helium-mobile',
  COVAL: 'circuits-of-value'
};

// Migrated assets: ONE continuous asset under two tickers. Polygon swapped
// MATIC for POL 1:1, with no price step: the markets of the days before `day`
// (UTC) are the old ticker's, from `day` on the new one's (the first day POL
// traded as the network token). Either ticker reads the same spliced price
// history, and both price live as the new ticker: the old one's markets are
// delisted and its CoinGecko quote stopped updating. The market-history
// collector reads this list too: it archives the old ticker's days before
// `day` from the venues that still serve them (RETIRED_MARKETS there).
var ASSET_SUCCESSIONS = [
  { from: 'MATIC', to: 'POL', day: '2024-09-04' }
];

function assetSuccession(sym) {
  var s = String(sym || '').trim().toUpperCase();
  for (var i = 0; i < ASSET_SUCCESSIONS.length; i++) {
    if (ASSET_SUCCESSIONS[i].from === s || ASSET_SUCCESSIONS[i].to === s) return ASSET_SUCCESSIONS[i];
  }
  return null;
}

// The ticker whose markets price `sym` on `day` (YYYY-MM-DD; today when
// omitted). Any ticker outside a succession is its own market.
function marketSymbolOn(sym, day) {
  var s = String(sym || '').trim().toUpperCase();
  var x = assetSuccession(s);
  if (!x) return s;
  var d = (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}/.test(day)) ? day.slice(0, 10) : '';
  if (!d) return x.to;
  return d < x.day ? x.from : x.to;
}

// [{sym, start, end}] (ms): the market ticker of each part of [start, end],
// split at the migration day when the range crosses it.
function marketSymbolSegments(sym, start, end) {
  var s = String(sym || '').trim().toUpperCase();
  var x = assetSuccession(s);
  if (!x) return [{ sym: s, start: start, end: end }];
  var cut = Date.parse(x.day + 'T00:00:00Z');
  if (end <= cut) return [{ sym: x.from, start: start, end: end }];
  if (start >= cut) return [{ sym: x.to, start: start, end: end }];
  return [{ sym: x.from, start: start, end: cut }, { sym: x.to, start: cut, end: end }];
}

// Commodities / precious metals / energy, quoted in USD on Stooq (spot for
// metals, front-month futures for energy/materials). Keys are the account
// tickers users type; values are Stooq codes (lowercase). Tickers containing
// a dot (e.g. GC.F) bypass the map and are used as Stooq codes directly so
// new instruments work without a code change. Units: metals per troy ounce,
// oil per barrel — converted into the display main via ECB like stocks.
var COMMODITY_MAP = {
  XAU: 'xauusd',
  XAG: 'xagusd',
  XPT: 'xptusd',
  XPD: 'xpdusd',
  WTI: 'cl.f',
  USOIL: 'cl.f',
  OIL: 'cl.f',
  BRENT: 'cb.f',
  UKOIL: 'cb.f',
  BRENTOIL: 'cb.f',
  NG: 'ng.f',
  NATGAS: 'ng.f',
  COPPER: 'hg.f',
  HG: 'hg.f',
  GC: 'gc.f',
  SI: 'si.f',
  PL: 'pl.f',
  PA: 'pa.f'
};

function stooqCommoditySymbol(sym) {
  var s = String(sym || '').trim().toUpperCase();
  if (!/^[A-Z0-9._-]{1,12}$/.test(s)) return null;
  if (Object.prototype.hasOwnProperty.call(COMMODITY_MAP, s)) return COMMODITY_MAP[s];
  if (s.indexOf('.') !== -1) return s.toLowerCase();
  return null;
}

function histKindFor(kd) {
  var k = (typeof kd === 'string') ? kd.trim().toLowerCase() : '';
  if (k === 'stock') return 'stock';
  if (k === 'commodity') return 'commodity';
  return 'crypto';
}
