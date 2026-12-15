#!/usr/bin/env python3
"""Incrementally build Plutus' public daily crypto archive from CCXT spot markets."""
from __future__ import annotations

import json
import logging
import math
import os
import re
import sys
from collections import defaultdict
from datetime import datetime, timezone, timedelta
from pathlib import Path

import ccxt

ROOT = Path(__file__).resolve().parents[1]
APP_JS = ROOT / "js" / "prices" / "symbols.js"
OUTPUT = ROOT / "market-history" / "daily.json"
INITIAL_DAYS = 6 * 365 + 2
DAY_MS = 86_400_000
QUOTES = ("USD", "USDT", "USDC")
# GitHub-hosted runners are refused by Binance (HTTP 451, restricted location)
# and Bybit (HTTP 403), so listing them only produced a startup warning and an
# unreachable "trusted" venue. To add an exchange, put it here: it becomes both
# a data source and an accepted provenance value in validate_archive.
EXCHANGES = ("kraken", "coinbase", "okx", "kucoin", "bitfinex")
MAX_MARKETS_PER_ASSET = 5
MAX_DEVIATION = 0.08
MIN_INDEPENDENT_EXCHANGES = 2
MIN_TRUSTED_EXCHANGES = 2
MAX_WEIGHT_MULTIPLE = 1.0
COLLECTOR_VERSION = 7
BASE_ID_ALIASES = {"BTC": {"XBT"}}
TRUSTED_EXCHANGES = set(EXCHANGES)
PAGE_LIMITS = {"okx": 100, "coinbase": 300, "coinbaseexchange": 300, "kraken": 720}
# These venues' OHLCV endpoints only return candles inside
# [since, since + limit days) (ccxt sets an explicit end bound). A short or
# empty page therefore does NOT mean the history has ended: it is normal for
# assets listed after `since`. The pager must step to the next window instead.
WINDOWED_EXCHANGES = frozenset({"kucoin", "okx", "coinbase", "coinbaseexchange"})
MAX_OHLCV_PAGES = 100
# A run where more than this share of assets (that have candidate markets)
# had EVERY market fetch fail is a partial run: it must fail loudly instead of
# publishing an archive that looks like a complete daily update.
MAX_FAILED_SYMBOL_RATIO = 0.25
# An asset whose newest stored point is at most this many days old was trading
# recently, so every venue suddenly returning NO candles (without raising) is an
# incomplete collection, not "this asset has no history".
EXPECTED_LIVE_DAYS = 7
# Health is judged on days that are actually publishable (corroborated by at
# least MIN_INDEPENDENT_EXCHANGES trusted venues after identity and outlier
# screening), never on raw candle counts. The newest observed days may be
# uncorroborated for up to this many days (one venue publishing its latest daily
# candle later than another) without the asset counting as incomplete.
TAIL_LAG_DAYS = 1

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("plutus-market-history")


def symbols_from_app() -> list[str]:
    source = APP_JS.read_text(encoding="utf-8")
    match = re.search(r"var\s+SYMBOL_MAP\s*=\s*\{([\s\S]*?)\n\};", source)
    if not match:
        raise RuntimeError("Could not read SYMBOL_MAP from " + str(APP_JS.relative_to(ROOT)))
    return list(dict.fromkeys(re.findall(r"^\s*([A-Z0-9]+)\s*:", match.group(1), re.M)))


# Retired tickers (ASSET_SUCCESSIONS in js/prices/symbols.js: MATIC became POL
# on its migration day) are delisted from most venues, so the usual market
# lists offer nothing for them. These venue markets still serve their daily
# candles: symbol -> ((venue, ccxt client, market symbol, market id), ...).
# The venue is the trusted exchange the market belongs to, the provenance the
# archive records: Coinbase's two APIs count as ONE venue. A market missing
# from its client's list is added under its exchange-native id. Checked on
# 2026-12-15: Coinbase Exchange MATIC-USD (from 2021-03-11) and Bitfinex
# tMATIC:USD (from 2021-09-22) agree within 0.5% on common days.
RETIRED_MARKETS = {
    "MATIC": (
        ("coinbase", "coinbaseexchange", "MATIC/USD", "MATIC-USD"),
        ("bitfinex", "bitfinex", "MATIC/USD", "tMATIC:USD"),
    ),
}
SUCCESSION_ENTRY = re.compile(
    r"\{\s*from:\s*'([A-Z0-9]+)',\s*to:\s*'([A-Z0-9]+)',\s*day:\s*'(\d{4}-\d{2}-\d{2})'\s*\}")


def successions_from_app() -> dict[str, dict[str, str]]:
    """Retired ticker -> {"to": successor, "day": first day of the successor}.

    A retired ticker's archive holds only the days before `day`: from that day
    on the app prices the asset from its successor's market."""
    source = APP_JS.read_text(encoding="utf-8")
    match = re.search(r"var\s+ASSET_SUCCESSIONS\s*=\s*\[([\s\S]*?)\n\];", source)
    if not match:
        return {}
    return {old: {"to": new, "day": day} for old, new, day in SUCCESSION_ENTRY.findall(match.group(1))}


def retired_market(client, market_symbol: str, market_id: str, symbol: str) -> str | None:
    """The client's market for a retired ticker, added to its list when the
    venue no longer lists it (its candles stay served by the native id)."""
    market = client.markets.get(market_symbol)
    if market is None:
        quote = market_symbol.split("/")[1]
        template = next((m for m in client.markets.values() if m.get("spot") and m.get("quote") == quote), None)
        if template is None:
            return None
        market = dict(template)
        market.update(id=market_id, symbol=market_symbol, base=symbol, baseId=symbol, active=False)
        client.markets[market_symbol] = market
        by_id = getattr(client, "markets_by_id", None)
        if isinstance(by_id, dict):
            by_id.setdefault(market_id, []).append(market)
    if not market.get("spot") or market.get("id") != market_id or not market_matches_symbol(market, symbol):
        return None
    return market_symbol


def median(values: list[float]) -> float | None:
    values = sorted(value for value in values if math.isfinite(value) and value > 0)
    if not values:
        return None
    middle = len(values) // 2
    return values[middle] if len(values) % 2 else (values[middle - 1] + values[middle]) / 2


def filter_observations(rows: list[tuple[float, float, str]], symbol: str) -> list[tuple[float, float, str]]:
    # Two trusted venues establish the reference price. Long-tail venues
    # cannot establish or influence the published price.
    anchors = [row for row in rows if row[2] in TRUSTED_EXCHANGES]
    if len({row[2] for row in anchors}) < MIN_TRUSTED_EXCHANGES:
        return []
    reference = median([row[0] for row in anchors])
    if reference is None:
        return []
    # Only trusted anchors contribute to the published price. Long-tail
    # venues cannot influence the published price.
    return [row for row in anchors if abs(row[0] / reference - 1) <= MAX_DEVIATION]


def market_matches_symbol(market: dict, symbol: str) -> bool:
    base = str(market.get("base") or "").upper()
    base_id = str(market.get("baseId") or "").upper()
    # Both normalized base and exchange-native asset ID must match.
    return base == symbol and base_id in ({symbol} | BASE_ID_ALIASES.get(symbol, set()))


def weighted_median(rows: list[tuple[float, float]]) -> float | None:
    valid = sorted(
        (price, max(weight, 1e-12))
        for price, weight in rows
        if math.isfinite(price) and price > 0 and math.isfinite(weight) and weight >= 0
    )
    if not valid:
        return None
    # With two venues, trading volume cannot break the tie: use the ordinary
    # midpoint so one venue's reported volume cannot choose the whole result.
    if len(valid) == 2:
        return (valid[0][0] + valid[1][0]) / 2
    if len(valid) >= 3:
        # Winsorize at the median venue volume. A single venue can never have
        # more weight than the combined weight of the other accepted venues.
        volume_cap = (median([weight for _, weight in valid]) or 1e-12) * MAX_WEIGHT_MULTIPLE
        valid = [(price, min(weight, volume_cap)) for price, weight in valid]
    total = sum(weight for _, weight in valid)
    running = 0.0
    for price, weight in valid:
        running += weight
        if running >= total / 2:
            return price
    return valid[-1][0]


def publishable_venues(observations: list[tuple[float, float, str]], symbol: str) -> set[str]:
    """Venues behind a publishable daily price, or an empty set when the day cannot be published.

    This is THE publish rule (used by the aggregation loop and by health): trusted
    venues only, outliers removed against the trusted median, and at least
    MIN_INDEPENDENT_EXCHANGES distinct venues must remain. One venue can never
    count twice, however many symbols, pages or duplicate records it returned."""
    venues = {row[2] for row in filter_observations(observations, symbol)}
    return venues if len(venues) >= MIN_INDEPENDENT_EXCHANGES else set()


def assess_publishable_days(by_day: dict, symbol: str, held_days: set) -> dict:
    """Judge one asset's fetch window on publishable days.

    by_day:    day -> raw observations (close, volume, exchange_id) from this run.
    held_days: days inside the window that the archive already publishes.

    History is only expected from the first publishable day on: earlier days are
    pre-listing / pre-corroboration (legitimate no-history, not failures). After
    that, every day up to the last publishable day must be published (interior
    gap = incomplete), and only TAIL_LAG_DAYS of newest observed days may lack
    corroboration. Statuses:
      "complete"            every required day is published
      "no_observations"     no venue returned any valid candle (see classify_asset_fetch)
      "uncorroborated"      candles exist but no day reaches the venue minimum
      "incomplete"          some required day is missing or uncorroborated
    """
    observed = sorted(by_day)
    published_now = {d for d, obs in by_day.items() if publishable_venues(obs, symbol)}
    published = published_now | set(held_days)
    result = {
        "observedDays": len(observed), "corroboratedDays": len(published_now),
        "uncorroboratedDays": len(observed) - len(published_now & set(observed)),
        "missingDays": [], "tailUncorroborated": 0, "status": "complete",
    }
    if not observed:
        result["status"] = "no_observations"
        return result
    if not published:
        result["status"] = "uncorroborated"
        return result
    first, last = min(published), max(published)
    result["missingDays"] = [d for d in range(first, last + 1) if d not in published]
    result["tailUncorroborated"] = sum(1 for d in observed if d > last and d not in published)
    if result["missingDays"] or result["tailUncorroborated"] > TAIL_LAG_DAYS:
        result["status"] = "incomplete"
    return result


def candle_rows(exchange, market: str, since_ms: int) -> list[list[float]]:
    cursor = since_ms
    end_ms = int(datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0).timestamp() * 1000)
    rows_by_day: dict[int, list[tuple[float, float]]] = {}
    seen_stamps: set[int] = set()
    pages = 0
    page_limit = min(int(exchange.options.get("fetchOHLCVLimit", PAGE_LIMITS.get(exchange.id, 1000)) or PAGE_LIMITS.get(exchange.id, 1000)), PAGE_LIMITS.get(exchange.id, 1000))
    windowed = exchange.id in WINDOWED_EXCHANGES
    # One day of overlap between windows so an exclusive/inclusive boundary
    # difference between venues can never drop a candle; duplicates are skipped.
    window_step_ms = max(DAY_MS, (page_limit - 1) * DAY_MS)
    while cursor < end_ms and pages < MAX_OHLCV_PAGES:
        batch = exchange.fetch_ohlcv(market, timeframe="1d", since=cursor, limit=page_limit)
        pages += 1
        advanced = cursor
        for row in batch or []:
            if not row or len(row) < 6:
                continue
            stamp, close, volume = int(row[0]), float(row[4] or 0), float(row[5] or 0)
            if not math.isfinite(close) or not math.isfinite(volume) or close <= 0 or volume < 0 or stamp < since_ms or stamp >= end_ms:
                continue
            advanced = max(advanced, stamp + DAY_MS)
            if stamp in seen_stamps:
                continue
            seen_stamps.add(stamp)
            day = stamp // DAY_MS
            rows_by_day.setdefault(day, []).append((close, max(close * volume, 1e-12)))
        if windowed:
            cursor += window_step_ms
            continue
        if not batch or advanced <= cursor:
            break
        cursor = advanced
        if len(batch) < page_limit:
            break
    return [[day * DAY_MS + DAY_MS - 1,
             sum(price * weight for price, weight in values) / sum(weight for _, weight in values),
             sum(weight for _, weight in values)]
            for day, values in sorted(rows_by_day.items())]


def validate_archive(archive: dict, today: datetime | None = None) -> None:
    if archive.get('schema') != 1 or archive.get('currency') != 'USD':
        raise ValueError('Archive schema or currency is invalid')
    assets = archive.get('assets')
    if not isinstance(assets, dict) or not assets:
        raise ValueError('Archive contains no assets')
    current_day = (today or datetime.now(timezone.utc)).date()
    for symbol, asset in assets.items():
        points = asset.get('points') if isinstance(asset, dict) else None
        if not isinstance(points, list) or not points:
            raise ValueError(f'{symbol}: missing daily points')
        previous_day = None
        for row in points:
            if not isinstance(row, list) or len(row) < 3:
                raise ValueError(f'{symbol}: malformed point')
            stamp, price, confidence = int(row[0]), float(row[1]), int(row[2])
            if not math.isfinite(price) or price <= 0 or confidence < MIN_TRUSTED_EXCHANGES:
                raise ValueError(f'{symbol}: invalid price or insufficient source confidence')
            sources = row[3] if len(row) > 3 else None
            if not isinstance(sources, list) or len(sources) != confidence:
                raise ValueError(f'{symbol}: missing or inconsistent per-day exchange provenance')
            if len(set(sources)) != len(sources) or not set(sources).issubset(TRUSTED_EXCHANGES):
                raise ValueError(f'{symbol}: untrusted or duplicate per-day exchange provenance')
            if stamp % DAY_MS != DAY_MS - 1:
                raise ValueError(f'{symbol}: timestamp is not a UTC daily close')
            day = stamp // DAY_MS
            if previous_day is not None and day <= previous_day:
                raise ValueError(f'{symbol}: daily points are not strictly ordered')
            if datetime.fromtimestamp(stamp / 1000, timezone.utc).date() > current_day:
                raise ValueError(f'{symbol}: future-dated observation')
            previous_day = day

def count_missing_days(points: list) -> int:
    """Calendar days absent between the first and last stored point."""
    days = sorted({int(row[0]) // DAY_MS for row in points if isinstance(row, list) and row})
    return (days[-1] - days[0] + 1 - len(days)) if days else 0


def classify_asset_fetch(market_count: int, market_failures: int, usable_rows: int,
                         expected_live: bool) -> str:
    """Classify one asset's collection outcome.

    "ok":         at least one venue returned usable candles.
    "failed":     every venue raised.
    "no_data":    no usable candles although some venue raised, or although the
                  asset is expected to be live (recent history or an active
                  market). Venues answered with nothing, which is not a fetch
                  error but is just as incomplete.
    "no_history": every venue answered cleanly with nothing and nothing says
                  this asset should have data (new, delisted or inactive).
    """
    if usable_rows > 0:
        return "ok"
    if market_count and market_failures >= market_count:
        return "failed"
    if market_failures > 0 or expected_live:
        return "no_data"
    return "no_history"


def check_run_health(attempted: int, failed: int, empty: int = 0, uncorroborated: int = 0) -> None:
    """Refuse to publish when too many assets lack publishable, corroborated data."""
    unhealthy = failed + empty + uncorroborated
    if attempted and unhealthy / attempted > MAX_FAILED_SYMBOL_RATIO:
        raise RuntimeError(
            f"{unhealthy} of {attempted} assets had no usable market data "
            f"({failed} with every fetch failing, {empty} with only empty responses, "
            f"{uncorroborated} without enough corroborated days); "
            "refusing to publish a partial update over the last good archive"
        )


def write_archive_atomically(archive: dict, output: Path) -> None:
    """Write beside the target, flush to disk, then rename over it.

    A crash or error at any point leaves the previous archive untouched and
    removes the temporary file, so a half-written archive is never published.
    """
    output.parent.mkdir(parents=True, exist_ok=True)
    temp = output.with_suffix(".json.tmp")
    try:
        with open(temp, "w", encoding="utf-8") as handle:
            handle.write(json.dumps(archive, separators=(",", ":"), sort_keys=True) + "\n")
            handle.flush()
            os.fsync(handle.fileno())
        temp.replace(output)
    except BaseException:
        try:
            temp.unlink()
        except OSError:
            pass
        raise


ASSET_FILE_SYMBOL = re.compile(r"^[A-Z0-9._-]{1,24}$")


def write_asset_files(archive: dict, folder: Path) -> int:
    """Publish the archive per asset as well: market-history/assets/<SYM>.json
    plus an index, so a browser downloads only the assets it holds (the whole
    daily.json is several megabytes). Each file is written atomically; a
    symbol that is not a plain ticker gets no file (it stays in daily.json).
    Returns how many asset files were written."""
    assets_dir = folder / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)
    index = {}
    written = 0
    for symbol, asset in sorted(archive.get("assets", {}).items()):
        if not ASSET_FILE_SYMBOL.match(symbol):
            log.warning("%s: no per-asset file (unexpected characters); daily.json still holds it", symbol)
            continue
        points = asset.get("points") or []
        coverage = archive.get("coverage", {}).get(symbol, {})
        write_archive_atomically({
            "schema": 1,
            "currency": archive.get("currency", "USD"),
            "symbol": symbol,
            "points": points,
            "coverage": coverage,
        }, assets_dir / f"{symbol}.json")
        index[symbol] = {
            "days": len(points),
            "first": coverage.get("first"),
            "last": coverage.get("last"),
        }
        written += 1
    write_archive_atomically({
        "schema": 1,
        "kind": "index",
        "currency": archive.get("currency", "USD"),
        "assets": index,
    }, assets_dir / "index.json")
    return written


def load_previous() -> tuple[dict, dict, int]:
    if not OUTPUT.exists():
        return {}, {}, 0
    try:
        previous = json.loads(OUTPUT.read_text(encoding="utf-8"))
        return previous.get("assets", {}), previous.get("coverage", {}), int(previous.get("collectorVersion", 0))
    except (OSError, ValueError, AttributeError):
        log.warning("Previous archive could not be read; starting a clean collection")
        return {}, {}, 0


def main() -> int:
    symbols = symbols_from_app()
    successions = {sym: entry for sym, entry in successions_from_app().items() if sym in symbols}
    old_assets, old_coverage, previous_version = load_previous()
    rebuild_archive = previous_version < COLLECTOR_VERSION
    # Recency of each asset's stored history, kept even when a rebuild discards
    # the points, so an asset that was trading is still expected to have data.
    today_day = datetime.now(timezone.utc).date().toordinal()
    recent_assets = set()
    for sym, entry in old_assets.items():
        pts = entry.get("points", []) if isinstance(entry, dict) else []
        days = [int(r[0]) // DAY_MS for r in pts if isinstance(r, list) and r]
        if days:
            last_ordinal = datetime.fromtimestamp(max(days) * DAY_MS / 1000, timezone.utc).date().toordinal()
            if today_day - last_ordinal <= EXPECTED_LIVE_DAYS:
                recent_assets.add(sym)
    if rebuild_archive:
        log.info("Collector version changed; rebuilding all historical observations with the current validation policy")
        old_assets, old_coverage = {}, {}
    now = datetime.now(timezone.utc).date()
    initial_start = now - timedelta(days=INITIAL_DAYS)
    clients = {}
    for exchange_id in EXCHANGES:
        try:
            client = getattr(ccxt, exchange_id)({"enableRateLimit": True, "timeout": 20000})
            client.load_markets()
            clients[exchange_id] = client
            log.info("%s markets loaded", exchange_id)
        except Exception as exc:
            log.warning("%s unavailable: %s", exchange_id, exc)
    if not clients:
        raise RuntimeError("No public exchange market lists could be loaded")

    market_index: dict[str, list[tuple[int, str, object, str]]] = defaultdict(list)
    quote_rank = {quote: i for i, quote in enumerate(QUOTES)}
    exchange_rank = {name: i for i, name in enumerate(EXCHANGES)}
    for exchange_id, client in clients.items():
        for market in client.markets.values():
            # Keep inactive/delisted spot markets in the candidate set too:
            # some exchanges retain historical OHLCV after trading is disabled.
            # Fetch failures are isolated per market below; active status alone
            # is not a reason to discard otherwise correctly identified history.
            if not market.get("spot"):
                continue
            base, quote = market.get("base"), market.get("quote")
            if not base or quote not in quote_rank:
                continue
            # Require the exchange's normalized base identifier to match the
            # application ticker exactly; never infer identity from display names.
            if str(base).upper() not in symbols or not market_matches_symbol(market, str(base).upper()):
                continue
            market_index[str(base).upper()].append(
                (quote_rank[quote] * 10 + exchange_rank[exchange_id], market["symbol"], client, exchange_id)
            )
    # Retired tickers: the venue markets that still serve their history.
    extra_clients = {}
    for symbol in successions:
        for venue, client_id, market_symbol, market_id in RETIRED_MARKETS.get(symbol, ()):
            if venue not in TRUSTED_EXCHANGES or venue not in exchange_rank:
                continue
            client = clients.get(client_id) or extra_clients.get(client_id)
            if client is None:
                try:
                    client = getattr(ccxt, client_id)({"enableRateLimit": True, "timeout": 20000})
                    client.load_markets()
                    extra_clients[client_id] = client
                    log.info("%s markets loaded (retired tickers)", client_id)
                except Exception as exc:
                    log.warning("%s unavailable: %s", client_id, exc)
                    continue
            market = retired_market(client, market_symbol, market_id, symbol)
            if market is None:
                log.warning("%s: %s %s is not a %s market", symbol, client_id, market_symbol, symbol)
                continue
            quote = market_symbol.split("/")[1]
            market_index[symbol].append(
                (quote_rank.get(quote, len(QUOTES)) * 10 + exchange_rank[venue], market, client, venue))

    archive = {
        "schema": 1, "collectorVersion": COLLECTOR_VERSION, "currency": "USD",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "source": "CCXT public spot OHLCV; minimum two trusted exchanges; trusted-only unweighted outlier screen and winsorized volume-weighted median (equal-weight midpoint for two venues); USDT/USDC treated at USD parity; each daily point includes contributing exchange IDs",
        "rangeStart": initial_start.isoformat(), "assets": {}, "coverage": {},
    }

    attempted_symbols = 0
    failed_symbols = 0
    empty_symbols = 0
    uncorroborated_symbols = 0
    try:
        for symbol in symbols:
            old_rows = old_assets.get(symbol, {}).get("points", [])
            old_by_day = {int(row[0]) // DAY_MS: row for row in old_rows
                          if isinstance(row, list) and len(row) >= 2}
            # A retired ticker's history ends the day before its successor's
            # first day; once stored whole, it never changes again.
            cut_day = None
            if symbol in successions:
                cut_day = int(datetime.strptime(successions[symbol]["day"], "%Y-%m-%d").replace(
                    tzinfo=timezone.utc).timestamp()) * 1000 // DAY_MS
                if old_by_day and not rebuild_archive and max(old_by_day) == cut_day - 1 and \
                        count_missing_days([old_by_day[d] for d in sorted(old_by_day)]) == 0:
                    archive["assets"][symbol] = {"points": [old_by_day[d] for d in sorted(old_by_day)]}
                    archive["coverage"][symbol] = old_coverage.get(symbol, {})
                    log.info("%s: retired on %s; stored history is complete", symbol, successions[symbol]["day"])
                    continue
            if old_by_day and not rebuild_archive:
                last_day = max(old_by_day)
                start_date = max(initial_start, datetime.fromtimestamp(last_day * DAY_MS / 1000, timezone.utc).date() - timedelta(days=3))
            else:
                start_date = initial_start
            since_ms = int(datetime.combine(start_date, datetime.min.time(), timezone.utc).timestamp() * 1000)

            candidates = sorted(market_index.get(symbol, []), key=lambda item: item[0])
            chosen, used = [], set()
            for _, market, client, venue in candidates:
                if venue in used:
                    continue
                chosen.append((venue, market, client))
                used.add(venue)
                if len(chosen) >= MAX_MARKETS_PER_ASSET:
                    break
            if not chosen:
                log.warning("%s: no supported USD/USDT/USDC spot market", symbol)
                if old_by_day:
                    archive["assets"][symbol] = {"points": [old_by_day[d] for d in sorted(old_by_day)]}
                    archive["coverage"][symbol] = old_coverage.get(symbol, {})
                continue

            by_day: dict[int, list[tuple[float, float, str]]] = defaultdict(list)
            attempted_symbols += 1
            market_failures = 0
            usable_rows = 0
            responded, valid_venues = set(), set()
            for exchange_id, market, client in chosen:
                try:
                    rows = candle_rows(client, market, since_ms)
                    if cut_day is not None:
                        rows = [row for row in rows if int(row[0]) // DAY_MS < cut_day]
                    responded.add(exchange_id)
                    if rows:
                        valid_venues.add(exchange_id)
                    usable_rows += len(rows)
                    log.info("%s %s: %d daily candles", symbol, exchange_id, len(rows))
                    for stamp, close, quote_volume in rows:
                        by_day[int(stamp) // DAY_MS].append((float(close), float(quote_volume), exchange_id))
                except Exception as exc:
                    market_failures += 1
                    log.warning("%s %s %s: %s", symbol, exchange_id, market, exc)
            # A retired ticker is never expected to be trading.
            expected_live = cut_day is None and (symbol in recent_assets or any(
                (getattr(client, "markets", {}).get(market) or {}).get("active") is True
                for _, market, client in chosen))
            outcome = classify_asset_fetch(len(chosen), market_failures, usable_rows, expected_live)
            if outcome == "failed":
                failed_symbols += 1
            elif outcome == "no_data":
                empty_symbols += 1
                log.warning("%s: %d usable candles from %d venues (%d raised); counted as an incomplete collection",
                            symbol, usable_rows, len(chosen), market_failures)
            elif outcome == "no_history":
                log.info("%s: every venue returned no candles and nothing says it should have any; treated as no history", symbol)

            # Health is decided on publishable (corroborated) days, not raw candles.
            since_day = since_ms // DAY_MS
            held_in_window = {d for d in old_by_day if d >= since_day}
            health = assess_publishable_days(by_day, symbol, held_in_window)
            log.info("%s: venues selected=%d responded=%d with-candles=%d; days observed=%d corroborated=%d status=%s",
                     symbol, len(chosen), len(responded), len(valid_venues), health["observedDays"],
                     health["corroboratedDays"], health["status"])
            if outcome == "ok" and health["status"] in ("uncorroborated", "incomplete"):
                uncorroborated_symbols += 1
                log.warning("%s: %s - %d observed days uncorroborated, %d interior days missing, %d newest uncorroborated; counted as incomplete",
                            symbol, health["status"], health["uncorroboratedDays"], len(health["missingDays"]), health["tailUncorroborated"])

            sources = set()
            for day, observations in sorted(by_day.items()):
                # A trusted venue set establishes identity/price context before
                # any volume is considered. Long-tail venues cannot set the
                # reference even when they report fabricated trading volume.
                accepted = filter_observations(observations, symbol)
                venues = {row[2] for row in accepted}
                if not publishable_venues(observations, symbol):
                    continue
                typical_volume = median([row[1] for row in accepted]) or 1.0
                weighted = [(price, min(max(volume, 1e-12), typical_volume * MAX_WEIGHT_MULTIPLE))
                            for price, volume, _ in accepted]
                close = weighted_median(weighted)
                if close is None:
                    continue
                # Row[2] stores independent venue count as a confidence score.
                new_row = [day * DAY_MS + DAY_MS - 1, round(close, 12), len(venues), sorted(venues)]
                old_row = old_by_day.get(day)
                if old_row and len(old_row) > 2 and int(old_row[2]) > len(venues):
                    continue
                old_by_day[day] = new_row
                sources.update(venues)

            merged = [old_by_day[d] for d in sorted(old_by_day)]
            if merged:
                archive["assets"][symbol] = {"points": merged}
                old_meta = old_coverage.get(symbol, {})
                archive["coverage"][symbol] = {
                    "days": len(merged),
                    "missingDays": count_missing_days(merged),
                    "uncorroboratedDays": health["uncorroboratedDays"],
                    "first": datetime.fromtimestamp(merged[0][0] / 1000, timezone.utc).date().isoformat(),
                    "last": datetime.fromtimestamp(merged[-1][0] / 1000, timezone.utc).date().isoformat(),
                    "exchanges": sorted(set(old_meta.get("exchanges", [])) | sources),
                }
            else:
                log.warning("%s: no independently corroborated prices; no data published", symbol)
    finally:
        for client in list(clients.values()) + list(extra_clients.values()):
            try:
                client.close()
            except Exception:
                pass

    # Health first: it names WHY nothing is publishable. The empty-archive guard stays as a backstop.
    check_run_health(attempted_symbols, failed_symbols, empty_symbols, uncorroborated_symbols)
    if not archive["assets"]:
        raise RuntimeError("Collector produced an empty archive; refusing to overwrite last good data")
    validate_archive(archive)
    for symbol, meta in archive["coverage"].items():
        if meta.get("missingDays"):
            log.warning("%s: %d calendar days are missing inside the stored range", symbol, meta["missingDays"])
    write_archive_atomically(archive, OUTPUT)
    log.info("Wrote %s (%d assets)", OUTPUT, len(archive["assets"]))
    files = write_asset_files(archive, OUTPUT.parent)
    log.info("Wrote %d per-asset files and their index", files)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        log.exception("Market-history collection failed")
        sys.exit(1)
