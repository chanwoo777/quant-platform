"""Forecast risk for every scanned stock and every liquid ETF: how much its price is likely to swing over the next month.

The model is a log-HAR regression on daily high-low-open-close ranges (Corsi 2009, with the last week's losses as an
extra input). It was chosen by the test in research/PROTOCOL.md; research/short_history.py checks the version used
here, whose long-run anchor is the last 252 sessions because the nightly price store keeps about 320. After 2018, on
60 stocks it had never been fitted to, it beat the trailing averages people normally use, and its 90% ranges held
92% of outcomes a month later. It says how far a price may move, never which way.

The coefficients are fixed in risk_har.json (fitted on 89 funds and stocks since 2005) and refitted by hand.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path

import numpy as np
import pandas as pd

log = logging.getLogger(__name__)

HAR = json.loads(Path(__file__).with_name("risk_har.json").read_text(encoding="utf-8"))
FLOOR = 1e-7
BANDS = (0.10, 0.20, 0.30, 0.50)  # a year's volatility: calm, mild, moderate, rough, very rough
MAX_VOL = 3.0  # above 300% a year the price series itself is the problem


def band(vol: float | None) -> int | None:
    """1 (calm) to 5 (very rough)."""
    return None if vol is None or not np.isfinite(vol) else 1 + sum(vol >= b for b in BANDS)


def daily_variance(o, h, lo, c) -> np.ndarray:
    """Overnight move squared plus the Rogers-Satchell variance of the session; the first day has no overnight move."""
    o, h, lo, c = (np.log(np.asarray(x, dtype=float)) for x in (o, h, lo, c))
    h, lo = np.maximum(h, np.maximum(o, c)), np.minimum(lo, np.minimum(o, c))
    v = np.full(len(c), np.nan)
    v[1:] = (o[1:] - c[:-1]) ** 2 + ((h - o) * (h - c) + (lo - o) * (lo - c))[1:]
    return np.maximum(v, FLOOR)


def forecast(o, h, lo, c, horizon: int = 21) -> float | None:
    """Forecast volatility a year, over the next `horizon` sessions, from one asset's candles (oldest first)."""
    n = HAR["anchor"]
    v = daily_variance(o, h, lo, c)[1:]
    if len(v) < n or not np.isfinite(v[-n:]).all():
        return None
    r = np.diff(np.log(np.asarray(c, dtype=float)))
    base = np.log(v[-n:].mean())
    x = {"d": np.log(v[-1]), "w": np.log(v[-5:].mean()), "m": np.log(v[-21:].mean()), "q": np.log(v[-63:].mean()),
         "neg": np.log((np.minimum(r[-5:], 0) ** 2).mean() + FLOOR)}
    m = HAR["horizons"][str(horizon)]
    y = m["beta"][0] + sum(b * (x[k] - base) for b, k in zip(m["beta"][1:], HAR["features"]))
    vol = float(np.sqrt(np.exp(y + base) * m["smear"] * 252))
    return vol if np.isfinite(vol) and vol <= MAX_VOL else None


def forecast_all(store: dict[str, pd.DataFrame], min_fresh: float = 0.9) -> dict:
    """{"as_of", "vol": {symbol: forecast volatility a year}} for every stock with a year of whole candles and at
    least `min_fresh` of its last 60 sessions traded (a stock that rarely trades has no meaningful range)."""
    close = store["close"]
    data = {f: store[f].reindex(index=close.index, columns=close.columns).to_numpy(dtype=float) for f in ("open", "high", "low", "close", "volume")}
    vols = {}
    for j, sym in enumerate(close.columns):
        cols = [data[f][:, j] for f in ("open", "high", "low", "close")]
        ok = np.isfinite(np.stack(cols)).all(axis=0) & (np.stack(cols) > 0).all(axis=0)
        if ok.sum() <= HAR["anchor"]:
            continue
        bars = [x[ok] for x in cols]
        still = (bars[1] == bars[2])[-60:]  # high equals low: nobody traded, or one trade
        if still.mean() > 1 - min_fresh:
            continue
        v = forecast(*bars)
        if v is not None:
            vols[sym] = round(v, 4)
    return {"as_of": f"{close.index[-1]:%Y-%m-%d}", "horizon": 21, "bands": list(BANDS), "fitted_to": HAR["fitted_to"], "vol": vols}


def run() -> dict:
    from quant.universe.signals import FIELDS, load, store_dir

    doc = forecast_all({f: load(f) for f in FIELDS})
    last = store_dir() / "signals.json"
    if last.exists():  # the scan's date: some markets trade on days the US doesn't
        doc["as_of"] = json.loads(last.read_text(encoding="utf-8"))["as_of"]
    (store_dir() / "risk.json").write_text(json.dumps(doc), encoding="utf-8")
    log.info("forecast risk: %d stocks and funds", len(doc["vol"]))
    return doc


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    d = run()
    v = pd.Series(d["vol"])
    print(d["as_of"], len(v), v.describe().round(3).to_dict(), v.map(band).value_counts().sort_index().to_dict())
    print({s: d["vol"].get(s) for s in ("AAPL", "NVDA", "KO", "TSLA", "005930.KS", "GME")})
