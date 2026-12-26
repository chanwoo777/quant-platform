"""Exchange rates as assets: what one unit of each currency has been worth in US dollars, for the tracker's currency risk.

The rules and the test are in research/PROTOCOL.md, part 10 (research/fx_study.py).
"""

from __future__ import annotations

import logging
from pathlib import Path

import numpy as np
import pandas as pd

log = logging.getLogger(__name__)

CURRENCIES = ["KRW", "EUR", "JPY", "GBP", "CNY", "HKD", "INR", "TWD", "AUD", "CAD", "CHF", "SEK", "NOK", "DKK"]
WINDOW = 21  # sessions behind each currency's volatility, picked by the test
MAX_JUMP = 0.12  # a one-day move beyond this in these currencies is a bad tick


def clean(units_per_usd: pd.DataFrame) -> pd.DataFrame:
    """US dollars per unit, without ticks that jump away and come back."""
    x = 1 / units_per_usd.where(units_per_usd > 0)
    middle = x.rolling(5, center=True, min_periods=2).median()
    return x.where((x / middle - 1).abs() <= MAX_JUMP)


def fetch(start: str) -> pd.DataFrame:
    """Daily US dollars per unit of each currency since `start`, one column each."""
    import yfinance as yf

    d = yf.download([f"{c}=X" for c in CURRENCIES], start=start, interval="1d", auto_adjust=False, progress=False, threads=2, timeout=30)["Close"]
    d.index = pd.DatetimeIndex(d.index).tz_localize(None).normalize()
    d = d.rename(columns=lambda s: s[:3]).reindex(columns=CURRENCIES)
    return clean(d[d.index.dayofweek < 5])


def update(path: Path, start: str) -> pd.DataFrame:
    """Refresh the stored rates. A currency Yahoo doesn't answer for keeps its stored history."""
    new = fetch(start)
    if path.exists():
        old = pd.read_parquet(path)
        new = new.combine_first(old)
    missing = [c for c in CURRENCIES if new[c].notna().sum() < 200]
    if missing:
        raise RuntimeError(f"too little exchange-rate history for {', '.join(missing)}")
    new = new.loc[new.index >= pd.Timestamp(start)]
    path.parent.mkdir(parents=True, exist_ok=True)
    new.to_parquet(path)
    log.info("exchange rates: %d currencies to %s", new.shape[1], f"{new.index[-1]:%Y-%m-%d}")
    return new


def run() -> pd.DataFrame:
    """The nightly refresh: two and a half years of daily rates in data/universe/fx.parquet."""
    from quant.universe.signals import store_dir

    return update(store_dir().parent / "universe" / "fx.parquet", f"{pd.Timestamp.now() - pd.DateOffset(months=30):%Y-%m-%d}")


def returns(fx: pd.DataFrame, index: pd.DatetimeIndex) -> pd.DataFrame:
    """Daily log returns of each currency against the dollar on `index` (the holdings' weekdays)."""
    x = fx.reindex(index.union(fx.index)).ffill(limit=10).reindex(index)
    return np.log(x).diff()


def volatility(r: pd.DataFrame, window: int) -> pd.Series:
    """Yearly volatility from the five-day returns of the last `window` sessions."""
    return r.iloc[-window:].rolling(5).sum().iloc[4:].std() * np.sqrt(252 / 5)
