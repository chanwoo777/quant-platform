"""Market-wide candlestick buy / sell signals: every US stock with a ticker (Nasdaq, NYSE, Cboe, the OTC
markets and SEC registrants with no exchange, penny stocks included) plus the stocks of the global universe.

    python -m quant.universe.signals          # update the price store, scan, write data/signals/signals.json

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
import re
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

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
TOP = 60  # ranked buys and sells kept per method in the published file; the page shows the best 10 after its filters
PENNY = 5.0  # SEC Rule 3a51-1: under $5 a share
US_TICKER = re.compile(r"^[A-Z]{1,5}(-[A-Z]{1,2})?$")
# Left out of the rankings (still scanned): blank-check shells, whose units sit near $10 until a deal and flip
# trend signals on cent-wide moves, sub-penny quotes and stocks that barely trade.
SHELL = re.compile(r"acquisition|blank check|spac|capital merger|merger corp", re.I)
MIN_PRICE, MIN_ADV = 0.01, 5_000.0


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


def save(field: str, df: pd.DataFrame) -> None:
    df.sort_index().astype("float32").to_parquet(store_dir() / f"{field}.parquet")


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
                break
            except Exception as exc:
                log.warning("signal prices: batch %d failed (%s); retrying", i // chunk, exc)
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


def update(symbols: list[str], full_period: str = "15mo", refresh_period: str = "5d", fetch=download) -> dict:
    """New symbols get ~15 months, known ones the last 5 sessions; symbols no longer listed are dropped."""
    stored = {f: load(f) for f in FIELDS}
    known = set(stored["close"].columns)
    new, old = [s for s in symbols if s not in known], [s for s in symbols if s in known]
    fresh = fetch(old, refresh_period) if old else {f: pd.DataFrame() for f in FIELDS}
    # A split or dividend re-adjusts past prices: those symbols are fetched again in full, or old and new
    # candles would not line up and fake a pattern.
    from quant.universe.prices import rebased_symbols

    rebased = rebased_symbols(stored["close"], fresh["close"]) if len(fresh["close"].columns) else []
    for f in FIELDS:
        stored[f] = stored[f].drop(columns=[c for c in rebased if c in stored[f].columns])
    full = fetch(new + rebased, full_period) if new or rebased else {f: pd.DataFrame() for f in FIELDS}
    keep = set(symbols)
    for f in FIELDS:
        df = stored[f]
        for add in (full[f], fresh[f]):
            if len(add.columns):
                df = add.combine_first(df) if len(df.columns) else add  # fresh values win over stored ones
        df = df[[c for c in df.columns if c in keep]]
        if len(df):
            df = df.loc[df.index >= df.index.max() - pd.Timedelta(days=int(KEEP_DAYS * 1.45))]
        save(f, df)
    return {"symbols": len(symbols), "new": len(new), "refreshed": len(old), "rebased": len(rebased), "stored": int(len(stored["close"].columns))}


# --- the scan ---------------------------------------------------------------------------------------

def series_for(store: dict[str, pd.DataFrame], sym: str) -> dict | None:
    """One stock's last KEEP_DAYS rows as the engine's {time, open, high, low, close, volume}, or None."""
    df = pd.DataFrame({f: store[f][sym] for f in FIELDS if sym in store[f].columns}).dropna(subset=["open", "high", "low", "close"])
    if len(df) < MIN_BARS or (df["close"] <= 0).any():
        return None
    df = df.tail(KEEP_DAYS)
    out = {"time": [f"{t:%Y-%m-%d}" for t in df.index]}
    for f in FIELDS:
        out[f] = [round(float(x), 6) if np.isfinite(x) else None for x in df[f].to_numpy()] if f in df else None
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


def scan(names: pd.DataFrame, store: dict[str, pd.DataFrame] | None = None, engine=run_engine, chunk: int = 1500) -> dict:
    """Every method on every stock with enough candles -> per method, the best current buys and sells."""
    store = store or {f: load(f) for f in FIELDS}
    info = names.set_index("symbol")
    results: dict[str, list[dict]] = {}
    holding: dict[str, int] = {}
    adv_cache: dict[str, float | None] = {}
    scanned = 0

    def adv_of(sym: str) -> float | None:
        if sym not in adv_cache:
            close = store["close"][sym].dropna().tail(20)
            vol = store["volume"][sym].reindex(close.index)
            v = float((close * vol).mean()) if len(close) else None
            adv_cache[sym] = round(v, 0) if v and np.isfinite(v) else None
        return adv_cache[sym]

    syms = [s for s in info.index if s in store["close"].columns]
    for i in range(0, len(syms), chunk):
        batch = [{"s": s, "d": d} for s in syms[i:i + chunk] if (d := series_for(store, s))]
        scanned += len(batch)
        if not batch:
            continue
        out = engine(batch)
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
    for method in set(results) | set(holding):
        rows = results.get(method, [])
        buys, sells = rank(rows, "buy"), rank(rows, "sell")
        methods[method] = {"buys": buys[:TOP], "sells": sells[:TOP], "n_buys": len(buys), "n_sells": len(sells), "holding": holding.get(method, 0)}
    last = store["close"].index.max()
    return {"generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "as_of": f"{last:%Y-%m-%d}" if pd.notna(last) else None, "fresh_sessions": FRESH, "penny_under": PENNY,
            "counts": {"listed": int(len(names)), "scanned": scanned,
                       "us": int((names["market"] == "US").sum()), "otc": int(names["venue"].isin(["OTC", "no exchange"]).sum())},
            "methods": methods}


def run() -> dict:
    names = symbol_list()
    log.info("signal scan: %d stocks (%d US, %d OTC or no exchange)", len(names), (names["market"] == "US").sum(),
             names["venue"].isin(["OTC", "no exchange"]).sum())
    stats = update(names["symbol"].tolist())
    doc = scan(names)
    doc["update"] = stats
    (store_dir() / "signals.json").write_text(json.dumps(doc), encoding="utf-8")
    log.info("signal scan: %d scanned; current buys by method: %s", doc["counts"]["scanned"],
             ", ".join(f"{k} {v['n_buys']}" for k, v in sorted(doc["methods"].items())))
    return doc


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")
    for noisy in ("yfinance", "urllib3", "peewee"):
        logging.getLogger(noisy).setLevel(logging.ERROR)
    d = run()
    print(json.dumps(d["counts"]))
