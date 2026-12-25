"""Market-wide candlestick buy / sell signals: every US stock with a ticker (Nasdaq, NYSE, Cboe, the OTC
markets and SEC registrants with no exchange, penny stocks included) plus the stocks of the global universe.

    python -m quant.universe.signals          # update the price store, scan, write data/signals/signals.json
    python -m quant.universe.signals --stored # scan the prices already stored

The nightly cycle runs it after the universe refresh. Daily open / high / low / close / volume for about a year
are kept in wide Parquet tables in data/signals/ (the universe store keeps only close and volume). The scan runs
the site's own engine, Q.candleSignals in docs/assets/quant.js, under Node.js, so the Stock page and the charts
use exactly the same rule; tests/test_signals_js.py checks the engine and tests/test_signal_scan.py this module.

Penny stocks (under $5) and OTC stocks are included and flagged: their prices can be stale, gapped or thinly
traded, which makes candlestick patterns less reliable, and the page says so.
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

log = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[2]
QUANT_JS = ROOT / "docs" / "assets" / "quant.js"
RUNNER_JS = Path(__file__).with_name("signal_runner.js")
SEC_TICKERS = "https://www.sec.gov/files/company_tickers_exchange.json"
FIELDS = ("open", "high", "low", "close", "volume")
KEEP_DAYS = 320  # the 200-day average plus room for its warm-up
MIN_BARS = 120
FRESH = 3  # a buy or sell counts as current for 3 sessions
TOP = 40  # ranked buys and sells kept per method and group (US exchange-listed at $5 or more; everything else): the page
# shows ten after its filters, and by default it shows the first group
PENNY = 5.0  # SEC Rule 3a51-1: under $5 a share
US_TICKER = re.compile(r"^[A-Z]{1,5}(-[A-Z]{1,2})?$")
# Left out of the rankings (still scanned): blank-check shells, whose units sit near $10 until a deal and flip
# trend signals on cent-wide moves, sub-penny quotes and stocks that barely trade.
SHELL = re.compile(r"acquisition|blank check|spac|capital merger|merger corp", re.I)
MIN_PRICE, MIN_ADV = 0.01, 5_000.0
MIN_COVERAGE = 0.9  # share of an exchange's stocks that need a day's close for it to count (a normal day has 93-100%)
MAX_BEHIND = 2  # weekdays that day may trail the last finished one: Yahoo leaves the newest candle blank for hours, plus a holiday
COST = 0.001  # charged on each buy and each sell in the published results
LIQUID_ADV = 1_000_000.0  # those results use US-listed stocks at $5 or more that trade at least this much a day
MIN_TRADES = 20  # fewer closed trades than this say nothing about a stock, so the page hides the win rate
WORKERS = max(1, min(4, (os.cpu_count() or 2) // 2))  # Node.js processes at once; half the processors stay free
MAX_BAD_BARS = 3  # more impossible candles than this (a close above the high, say): the history is downloaded again
# When each market's daily candle is final (local time, with room for the closing auction and the data feed).
CLOSES = {"US": ("America/New_York", 16.5), "Canada": ("America/Toronto", 16.5), "Europe": ("Europe/Berlin", 18.5),
          "Japan": ("Asia/Tokyo", 16.0), "Korea": ("Asia/Seoul", 16.0), "Taiwan": ("Asia/Taipei", 14.5),
          "China/HK": ("Asia/Hong_Kong", 16.75), "India": ("Asia/Kolkata", 16.0), "Australia": ("Australia/Sydney", 16.75)}


class StalePrices(RuntimeError):
    """The last day most stocks have a close for is too old, so a scan would show old signals as current."""


def rankable(row: dict) -> bool:
    if SHELL.search(row.get("n") or ""):
        return False
    if row.get("price") is not None and row["price"] < MIN_PRICE:
        return False
    return row.get("adv") is None or row["adv"] >= MIN_ADV


def store_dir() -> Path:
    from quant.config import get_settings

    path = get_settings().data_dir / "signals"
    path.mkdir(parents=True, exist_ok=True)
    return path


# --- which stocks -----------------------------------------------------------------------------------

def parse_sec_tickers(doc: dict) -> pd.DataFrame:
    """SEC company_tickers_exchange.json -> symbol, name, venue (Nasdaq, NYSE, CBOE, OTC, or "no exchange")."""
    rows = []
    for cik, name, ticker, exchange in doc.get("data", []):
        sym = str(ticker or "").strip().upper().replace(".", "-")
        if US_TICKER.match(sym):
            rows.append({"symbol": sym, "name": str(name or "").strip(), "venue": exchange or "no exchange", "market": "US"})
    return pd.DataFrame(rows, columns=["symbol", "name", "venue", "market"]).drop_duplicates("symbol")


def us_stocks() -> pd.DataFrame:
    from quant.config import get_settings
    from quant.ingestion.http import make_session

    resp = make_session(get_settings().sec_user_agent).get(SEC_TICKERS, timeout=60)
    resp.raise_for_status()
    return parse_sec_tickers(resp.json())


def universe_stocks() -> pd.DataFrame:
    """The global universe's stocks (all markets), as the nightly universe refresh found them."""
    from sqlalchemy import select

    from quant.db import init_db, session_scope
    from quant.universe.models import Instrument

    with session_scope(init_db()) as s:
        rows = s.execute(select(Instrument.symbol, Instrument.name, Instrument.exchange, Instrument.market)
                         .where(Instrument.asset_class == "stock", Instrument.active.is_(True))).all()
    return pd.DataFrame([{"symbol": r.symbol, "name": r.name or "", "venue": r.exchange or "", "market": r.market or ""} for r in rows],
                        columns=["symbol", "name", "venue", "market"])


def fund_symbols() -> list[str]:
    """The universe's liquid ETFs: their candles are stored for the risk forecast (quant/universe/risk.py), not scanned."""
    from sqlalchemy import select

    from quant.db import init_db, session_scope
    from quant.universe.models import Instrument

    try:
        with session_scope(init_db()) as s:
            return list(s.scalars(select(Instrument.symbol).where(Instrument.asset_class == "etf", Instrument.active.is_(True))))
    except Exception as exc:
        log.warning("signal scan: no fund list (%s: %s)", type(exc).__name__, exc)
        return []


def symbol_list() -> pd.DataFrame:
    """Every stock to scan: the universe's rows win for names and markets; the SEC list adds the rest of the US."""
    frames = []
    for fn in (universe_stocks, us_stocks):
        try:
            frames.append(fn())
        except Exception as exc:
            log.warning("signal scan: %s unavailable (%s: %s)", fn.__name__, type(exc).__name__, exc)
    if not frames:
        raise RuntimeError("no stock list could be loaded")
    return pd.concat(frames).drop_duplicates("symbol").reset_index(drop=True)


# --- prices -----------------------------------------------------------------------------------------

def load(field: str) -> pd.DataFrame:
    path = store_dir() / f"{field}.parquet"
    if not path.exists():
        return pd.DataFrame(index=pd.DatetimeIndex([], name="date"))
    df = pd.read_parquet(path)
    df.index = pd.DatetimeIndex(df.index, name="date")
    return df


def save_all(tables: dict[str, pd.DataFrame]) -> None:
    """Write every table beside the old one first, then swap them in together: a run cut off while saving used to
    leave new opens and highs next to old closes, which fakes candles."""
    for f, df in tables.items():
        df.sort_index().astype("float32").to_parquet(store_dir() / f"{f}.parquet.new")
    for f in tables:
        os.replace(store_dir() / f"{f}.parquet.new", store_dir() / f"{f}.parquet")


def broken_symbols(store: dict[str, pd.DataFrame], limit: int = MAX_BAD_BARS) -> list[str]:
    """Symbols with more than `limit` impossible candles: a high under the open or close, or a low over them."""
    close = store["close"]
    if not len(close.columns):
        return []
    o, h, lo = (store[f].reindex(index=close.index, columns=close.columns) for f in ("open", "high", "low"))
    bad = (h < close * 0.999) | (h < o * 0.999) | (lo > close * 1.001) | (lo > o * 1.001)
    n = bad.sum()
    return list(n[n > limit].index)


def download(symbols: list[str], period: str, chunk: int = 200, pause: float = 1.0) -> dict[str, pd.DataFrame]:
    """Batch-download daily OHLCV (split- and dividend-adjusted). Failed symbols are simply absent."""
    import yfinance as yf

    from quant.universe.prices import _normalise_index

    parts: dict[str, list[pd.DataFrame]] = {f: [] for f in FIELDS}
    started = time.perf_counter()
    for i in range(0, len(symbols), chunk):
        batch = symbols[i:i + chunk]
        data = None
        for attempt in range(3):
            try:
                data = yf.download(batch, period=period, interval="1d", auto_adjust=True, actions=False,
                                   progress=False, threads=True, group_by="column", timeout=30)
                if len(batch) < 20 or not data.empty:
                    break
                log.warning("signal prices: batch %d came back empty; retrying", i // chunk)  # a lost connection
            except Exception as exc:
                log.warning("signal prices: batch %d failed (%s); retrying", i // chunk, exc)
            if attempt < 2:
                time.sleep(10 * (attempt + 1))
        if data is None or data.empty:
            continue
        for field in FIELDS:
            part = data[field.capitalize()]
            if isinstance(part, pd.Series):
                part = part.to_frame(batch[0])
            parts[field].append(_normalise_index(part.dropna(how="all", axis=1)))
        if (i // chunk) % 10 == 0:
            log.info("signal prices: %d/%d symbols (%s) in %.0fs", min(i + chunk, len(symbols)), len(symbols), period,
                     time.perf_counter() - started)
        time.sleep(pause)
    out = {}
    for field, frames in parts.items():
        df = pd.concat(frames, axis=1) if frames else pd.DataFrame()
        out[field] = df.loc[:, ~df.columns.duplicated()] if len(df.columns) else df
    return out


def update(symbols: list[str], full_period: str = "15mo", refresh_period: str = "5d", fetch=download, today=None) -> dict:
    """New symbols get ~15 months, known ones the last 5 sessions (the last month after a gap in the runs);
    symbols no longer listed are dropped and damaged histories are fetched again in full."""
    stored = {f: load(f) for f in FIELDS}
    broken = broken_symbols(stored)
    for f in FIELDS:
        stored[f] = stored[f].drop(columns=[c for c in broken if c in stored[f].columns])
    have = stored["close"].notna().sum(axis=1)
    if len(have):  # 5 sessions no longer reach back to the last night most stocks were stored: leave no hole
        full_night = have[have >= have.max() * 0.5].index.max()
        if (pd.Timestamp(today or datetime.now().date()) - full_night).days > 5:
            refresh_period = "1mo"
    known = set(stored["close"].columns)
    new, old = [s for s in symbols if s not in known], [s for s in symbols if s in known]
    fresh = fetch(old, refresh_period) if old else {f: pd.DataFrame() for f in FIELDS}
    # A split or dividend re-adjusts past prices: those symbols are fetched again in full, or old and new
    # candles would not line up and fake a pattern.
    from quant.universe.prices import merge_fresh, rebased_symbols

    rebased = rebased_symbols(stored["close"], fresh["close"]) if len(fresh["close"].columns) else []
    for f in FIELDS:
        stored[f] = stored[f].drop(columns=[c for c in rebased if c in stored[f].columns])
    full = fetch(new + rebased, full_period) if new or rebased else {f: pd.DataFrame() for f in FIELDS}
    keep, out = set(symbols), {}
    for f in FIELDS:
        df = stored[f]
        for add in (full[f], fresh[f]):
            df = merge_fresh(add, df)  # fresh values win over stored ones
        df = df[[c for c in df.columns if c in keep]]
        if len(df):
            df = df.loc[df.index >= df.index.max() - pd.Timedelta(days=int(KEEP_DAYS * 1.45))]
        out[f] = df
    save_all(out)
    return {"symbols": len(symbols), "new": len(new) - len(broken), "refreshed": len(old), "rebased": len(rebased), "repaired": len(broken),
            "period": refresh_period, "stored": int(len(out["close"].columns))}


# --- what each method really earned -----------------------------------------------------------------

def benchmark() -> pd.Series:
    """SPY's closes (dividends included) from the universe store; empty when it isn't there."""
    try:
        from quant.universe.prices import load as load_prices

        close = load_prices("close")
        return close["SPY"].dropna() if "SPY" in close else pd.Series(dtype=float)
    except Exception:
        log.exception("signal results: no benchmark")
        return pd.Series(dtype=float)


def method_results(trades: list[list], spy: pd.Series) -> dict | None:
    """Closed trades [bought, sold, return] -> how the method did after costs, beside holding the index over exactly
    the same days. Every trade counts once; trades overlap, so these are averages per trade, not a portfolio."""
    if not trades or not len(spy):
        return None
    t = pd.DataFrame(trades, columns=["buy", "sell", "ret"])
    on = lambda col: spy.reindex(pd.DatetimeIndex(t[col]), method="ffill").to_numpy()  # noqa: E731
    index = on("sell") / on("buy") - 1
    net = (1 + t["ret"].to_numpy()) * (1 - COST) ** 2 - 1
    ok = np.isfinite(index) & np.isfinite(net)
    if not ok.any():
        return None
    net, index = net[ok], index[ok]
    # Median and mean both: a few trades that multiply many times over pull the mean far from the usual trade.
    return {"trades": int(len(net)), "win": round(float((net > 0).mean()), 4), "median": round(float(np.median(net)), 5),
            "mean": round(float(np.clip(net, -1, np.quantile(net, 0.999)).mean()), 5), "index_mean": round(float(index.mean()), 5),
            "beat": round(float((net > index).mean()), 4), "from": str(t["buy"].min()), "to": str(t["sell"].max())}


# --- the scan ---------------------------------------------------------------------------------------

def final_date(market: str, now: datetime) -> pd.Timestamp:
    """The last date whose daily candle is final in this market: today only once its close has passed."""
    tz, hour = CLOSES.get(market, CLOSES["US"])
    local = now.astimezone(ZoneInfo(tz))
    day = pd.Timestamp(local.date())
    return day if local.hour + local.minute / 60 >= hour else day - pd.Timedelta(days=1)


def exchange_of(sym: str) -> str:
    """Yahoo's exchange suffix ("KS", "T", "L"); "" for the US. Exchanges keep their own holidays."""
    return sym.rsplit(".", 1)[1] if "." in sym else ""


def latest_sessions(names: pd.DataFrame, close: pd.DataFrame, now: datetime) -> dict[str, dict]:
    """Per exchange: the newest finished day that MIN_COVERAGE of its stocks have a close for (OTC ones aside, which
    may go days without a trade), and how many weekdays that is behind. Every stock is scanned as of that day, so a
    newest day only some of them have yet is left for the next run."""
    info = names[names["symbol"].isin(close.columns)]
    out = {}
    for exchange, g in info.groupby(info["symbol"].map(exchange_of)):
        listed = g.loc[~g["venue"].isin(["OTC", "no exchange"]), "symbol"].tolist() or g["symbol"].tolist()
        final = final_date(g["market"].iloc[0], now)
        have = close.loc[close.index <= final, listed].tail(10).notna()
        live = have.loc[:, have.any()]
        if not len(live.columns):
            continue
        share = live.mean(axis=1)
        covered = share[share >= MIN_COVERAGE]
        session = covered.index.max() if len(covered) else share.idxmax()
        behind = int(np.busday_count(session.date(), final.date()))
        out[exchange] = {"session": session, "coverage": float(share[session]), "stocks": int(len(live.columns)), "behind": behind,
                         "ok": bool(len(covered)) and behind <= MAX_BEHIND}
    return out


def series_for(store: dict[str, pd.DataFrame], sym: str, session: pd.Timestamp | None = None) -> dict | None:
    """One stock's last KEEP_DAYS rows as the engine's {time, open, high, low, close, volume}, or None. With
    `session`, later (unfinished) candles are left out and a stock without that session's close gives None."""
    cols = {f: store[f][sym] for f in FIELDS if sym in store[f].columns}
    if not {"open", "high", "low", "close"} <= set(cols):
        return None
    index = cols["close"].index
    if not all(c.index.equals(index) for c in cols.values()):
        for c in cols.values():
            index = index.union(c.index)
        cols = {f: c.reindex(index) for f, c in cols.items()}
    # Plain arrays: this runs for 16,000 stocks, and a DataFrame for each took longer than the signal engine.
    data = {f: c.to_numpy(dtype=float) for f, c in cols.items()}
    keep = ~np.isnan(np.stack([data[f] for f in ("open", "high", "low", "close")])).any(axis=0)
    if session is not None:
        keep &= np.asarray(index <= session)
    rows = np.flatnonzero(keep)
    if not len(rows) or (session is not None and index[rows[-1]] != session):
        return None
    if len(rows) < MIN_BARS or (data["close"][rows] <= 0).any():
        return None
    rows = rows[-KEEP_DAYS:]
    out: dict = {"time": np.datetime_as_string(index.to_numpy()[rows], unit="D").tolist()}
    for f in FIELDS:
        out[f] = [round(x, 6) if math.isfinite(x) else None for x in data[f][rows].tolist()] if f in data else None
    return out


def run_engine(batch: list[dict], node: str | None = None) -> dict:
    """Every method of Q.SIGNAL_METHODS under Node.js for each {s, d} in batch ->
    {"results": {method: [summary of a current action]}, "holding": {method: open positions}}."""
    node = node or shutil.which("node")
    if not node:
        raise RuntimeError("Node.js is needed to run the signal engine (docs/assets/quant.js)")
    with tempfile.TemporaryDirectory() as tmp:
        src, dst = Path(tmp) / "in.json", Path(tmp) / "out.json"
        src.write_text(json.dumps(batch), encoding="utf-8")
        flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
        subprocess.run([node, str(RUNNER_JS), str(QUANT_JS), str(src), str(dst), str(FRESH)], check=True, capture_output=True,
                       stdin=subprocess.DEVNULL, timeout=900, creationflags=flags)
        return json.loads(dst.read_text(encoding="utf-8"))


def rank(rows: list[dict], side: str) -> list[dict]:
    """Current signals on one side, best first: score, then how recent, then this rule's past win rate on the
    stock (counted once it has two closed trades), then dollar volume (easier to trade)."""
    cur = [r for r in rows if r.get("side") == side and r["bars_ago"] < FRESH and rankable(r)]
    win = lambda r: r["win"] if r.get("trades", 0) >= 2 and r.get("win") is not None else 0.5  # noqa: E731
    return sorted(cur, key=lambda r: (-(r.get("score") or 0), r["bars_ago"], -win(r), -(r.get("adv") or 0)))


def published(ranked: list[dict]) -> list[dict]:
    """The rows the site gets, in rank order: the first TOP of the ordinary US listings and the first TOP of the rest."""
    plain = [r for r in ranked if r.get("market") == "US" and not r.get("penny") and not r.get("otc")][:TOP]
    other = [r for r in ranked if r.get("market") != "US" or r.get("penny") or r.get("otc")][:TOP]
    keep = {id(r) for r in plain + other}
    return [r for r in ranked if id(r) in keep]


def scan(names: pd.DataFrame, store: dict[str, pd.DataFrame] | None = None, engine=run_engine, chunk: int = 1500,
         now: datetime | None = None, spy: pd.Series | None = None) -> dict:
    """Every method on every stock with its exchange's latest covered day and enough candles -> per method, the best
    current buys and sells. Raises StalePrices when that day is too old for the US; another exchange that falls behind
    is left out."""
    store = store or {f: load(f) for f in FIELDS}
    sessions = latest_sessions(names, store["close"], now or datetime.now(timezone.utc))
    us = sessions.get("")
    if us and not us["ok"]:
        raise StalePrices(f"the last day {us['coverage']:.0%} of US stocks have a close for is {us['session']:%Y-%m-%d}, {us['behind']} weekdays behind; "
                          "keeping the last scan")
    for ex, x in sessions.items():
        if not x["ok"]:
            log.warning("signal scan: .%s left out: %.0f%% of its %d stocks reach %s, %d weekdays behind", ex, 100 * x["coverage"], x["stocks"],
                        f"{x['session']:%Y-%m-%d}", x["behind"])
    current = {ex: x["session"] for ex, x in sessions.items() if x["ok"]}
    broken = set(broken_symbols(store))
    info = names.set_index("symbol")
    results: dict[str, list[dict]] = {}
    holding: dict[str, int] = {}
    adv_cache: dict[str, float | None] = {}
    scanned = 0

    def adv_of(sym: str) -> float | None:
        if sym not in adv_cache:
            close = store["close"][sym].dropna().loc[:current[exchange_of(sym)]].tail(20)
            vol = store["volume"][sym].reindex(close.index)
            v = float((close * vol).mean()) if len(close) else None
            adv_cache[sym] = round(v, 0) if v and np.isfinite(v) else None
        return adv_cache[sym]

    syms = [s for s in info.index if s in store["close"].columns and exchange_of(s) in current and s not in broken]

    def liquid(s: str, d: dict) -> bool:
        m = info.loc[s]
        return bool(m["market"] == "US" and m["venue"] not in ("OTC", "no exchange") and d["close"][-1] >= PENNY and (adv_of(s) or 0) >= LIQUID_ADV
                    and not SHELL.search(str(m["name"] or "")))

    def work(i: int) -> tuple[int, dict]:
        batch = [{"s": s, "d": d, "t": liquid(s, d)} for s in syms[i:i + chunk] if (d := series_for(store, s, current[exchange_of(s)]))]
        return len(batch), engine(batch) if batch else {}

    with ThreadPoolExecutor(WORKERS) as pool:  # each batch is its own Node.js process
        done = list(pool.map(work, range(0, len(syms), chunk)))
    trades: dict[str, list] = {}
    for n_batch, out in done:
        scanned += n_batch
        for method, t in out.get("trades", {}).items():
            trades.setdefault(method, []).extend(t)
        for method, n in out.get("holding", {}).items():
            holding[method] = holding.get(method, 0) + n
        for method, rows in out.get("results", {}).items():
            for r in rows:
                meta = info.loc[r["s"]]
                venue = str(meta["venue"] or "")
                results.setdefault(method, []).append(dict(r, n=str(meta["name"] or ""), venue=venue, market=str(meta["market"] or ""), adv=adv_of(r["s"]),
                                                           penny=bool(r["price"] < PENNY) if meta["market"] == "US" else False,
                                                           otc=venue in ("OTC", "no exchange")))
    methods = {}
    spy = benchmark() if spy is None else spy
    for method in set(results) | set(holding):
        rows = results.get(method, [])
        buys, sells = rank(rows, "buy"), rank(rows, "sell")
        methods[method] = {"buys": published(buys), "sells": published(sells), "n_buys": len(buys), "n_sells": len(sells), "holding": holding.get(method, 0),
                           "results": method_results(trades.get(method, []), spy)}
    # For the alerts (quant/alerts.py), never published: every signal of the last two sessions, ranked or not.
    newest = [{k: r.get(k) for k in ("s", "side", "date", "price", "stop")} | {"method": m} for m, rows in results.items() for r in rows if r["bars_ago"] <= 1]
    last = us["session"] if us else max(current.values(), default=pd.NaT)
    return {"generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "as_of": f"{last:%Y-%m-%d}" if pd.notna(last) else None, "fresh_sessions": FRESH, "penny_under": PENNY,
            "cost": COST, "min_trades": MIN_TRADES,
            "sessions": {ex or "US": {"date": f"{x['session']:%Y-%m-%d}", "coverage": round(x["coverage"], 3), "behind": x["behind"], "used": x["ok"]}
                         for ex, x in sorted(sessions.items())},
            "counts": {"listed": int(len(names)), "scanned": scanned,
                       "us": int((names["market"] == "US").sum()), "otc": int(names["venue"].isin(["OTC", "no exchange"]).sum())},
            "methods": methods, "newest": newest}


def small_listings(names: pd.DataFrame, close: pd.DataFrame, risk: dict) -> dict:
    """US stocks with a risk forecast, for the pages of those the screener leaves out: {symbol: [name, last close, forecast, 1 if OTC]}.
    A stock that has not traded in the last five sessions is left out."""
    info = names[(names["market"] == "US") & names["symbol"].isin(risk["vol"]) & names["symbol"].isin(close.columns)].set_index("symbol")
    last = close[info.index].tail(5).ffill().iloc[-1]
    return {"as_of": risk["as_of"], "s": {s: [m["name"] if isinstance(m["name"], str) else "", float(f"{last[s]:.6g}"), risk["vol"][s], int(m["venue"] in ("OTC", "no exchange"))]
                                         for s, m in info.iterrows() if last[s] > 0}}


def run(refresh: bool = True) -> dict:
    names = symbol_list()
    log.info("signal scan: %d stocks (%d US, %d OTC or no exchange)", len(names), (names["market"] == "US").sum(),
             names["venue"].isin(["OTC", "no exchange"]).sum())
    stats = update(list(dict.fromkeys(names["symbol"].tolist() + fund_symbols()))) if refresh else {}
    if stats:
        log.info("signal scan: prices stored for %(stored)d stocks and funds (%(period)s refresh, %(rebased)d re-adjusted, %(repaired)d repaired)", stats)
    doc = scan(names)
    doc["update"] = stats
    (store_dir() / "fresh.json").write_text(json.dumps(doc.pop("newest")), encoding="utf-8")
    try:
        from quant.universe import risk

        r = risk.forecast_all({f: load(f) for f in FIELDS})
        r["as_of"] = doc["as_of"]
        (store_dir() / "risk.json").write_text(json.dumps(r), encoding="utf-8")
        for m in doc["methods"].values():
            for x in m["buys"] + m["sells"]:
                x["fv"] = r["vol"].get(x["s"])
        (store_dir() / "small.json").write_text(json.dumps(small_listings(names, load("close"), r), ensure_ascii=False), encoding="utf-8")
        log.info("forecast risk: %d stocks and funds", len(r["vol"]))
    except Exception:
        log.exception("the risk forecast failed; the site keeps the last one")
    try:
        from quant.universe import signal_log

        signal_log.append(doc, store_dir() / "forward.csv")
        doc["forward"] = signal_log.score(store_dir() / "forward.csv", load("close"), benchmark())
    except Exception:
        log.exception("the forward log of chart signals failed")
    (store_dir() / "signals.json").write_text(json.dumps(doc), encoding="utf-8")
    log.info("signal scan: %d scanned; current buys by method: %s", doc["counts"]["scanned"],
             ", ".join(f"{k} {v['n_buys']}" for k, v in sorted(doc["methods"].items())))
    return doc


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")
    for noisy in ("yfinance", "urllib3", "peewee"):
        logging.getLogger(noisy).setLevel(logging.ERROR)
    d = run(refresh="--stored" not in sys.argv)
    print(json.dumps(d["counts"]))
