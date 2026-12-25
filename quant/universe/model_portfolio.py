"""The Portfolio lab's nightly numbers: 60/40, equal weight and the rule picked by the test in research/PROTOCOL.md.

    python -m quant.universe.model_portfolio     # fetch prices, compute weights and history, write data/model/model.json

The rule was chosen on mid-2008 to 2017 and then run once on the years after, where it came last (research/alloc_study.py).
The page shows all three side by side; this module runs the study's own functions, so the site shows what was tested. Weights are decided on a month's last close and traded at
the next one, with 0.1% taken off everything bought or sold. Long only, no fund above 35%. It is an experiment in
measuring risk, not a recommendation.
"""

from __future__ import annotations

import json
import logging
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

from quant.universe import risk

log = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[2]
RULES = ROOT / "research" / "results.json"  # the study's outcome: the chosen rule, and every number the page quotes
FIELDS = ("Open", "High", "Low", "Close")
START = "2005-01-01"
MAX_AGE = 5  # weekdays: older prices than this are not shown as tonight's


def folder() -> Path:
    from quant.config import get_settings

    path = get_settings().data_dir / "cache" / "model"  # kept with the working data between cloud runs
    path.mkdir(parents=True, exist_ok=True)
    return path


def fetch(symbols: list[str], batch: int = 6, tries: int = 3, pause: float = 2.0, start: str = START, missing_ok: int = 0) -> pd.DataFrame:
    """Daily candles since `start`, adjusted for splits and dividends: columns (field, symbol)."""
    import yfinance as yf

    parts, left = {}, list(symbols)
    for attempt in range(tries):
        for i in range(0, len(left), batch):
            got = yf.download(left[i:i + batch], start=start, interval="1d", auto_adjust=True, actions=False, progress=False, threads=2, group_by="column", timeout=30)
            for s in left[i:i + batch]:
                if got is not None and len(got) and ("Close", s) in got and got["Close", s].notna().sum() > 300:
                    parts[s] = got.xs(s, axis=1, level=1)[list(FIELDS)]
            time.sleep(pause)
        left = [s for s in left if s not in parts]
        if not left:
            break
        time.sleep(15 * (attempt + 1))
    if len(left) > missing_ok:
        raise RuntimeError(f"no prices for {', '.join(left)}")
    d = pd.concat(parts, axis=1).swaplevel(axis=1).sort_index(axis=1)
    d.index = pd.DatetimeIndex(d.index).tz_localize(None).normalize()
    return d


def final_rows(d: pd.DataFrame, now: datetime | None = None) -> pd.DataFrame:
    """Finished US sessions that every fund has a whole candle for."""
    from quant.universe.signals import final_date

    d = d.loc[d.index <= final_date("US", now or datetime.now(timezone.utc))]
    last = d["Close"].notna().all(axis=1)
    return d.loc[: last[last].index[-1]]


def candles(d: pd.DataFrame, s: str) -> list[np.ndarray]:
    x = d.xs(s, axis=1, level=1)[list(FIELDS)].dropna()
    return [x[f].to_numpy() for f in FIELDS]


def risk_shares(w: np.ndarray, cov: np.ndarray) -> np.ndarray:
    """Each fund's share of the portfolio's variance; they add up to 1."""
    m = w * (cov @ w)
    return m / m.sum() if m.sum() > 0 else m


def market_falls(close: pd.Series, returns: pd.DataFrame, depth: float = 0.15) -> list[dict]:
    """Every fall of at least `depth` from a high in `close`, and what each portfolio returned from that high to the low.

    A fall runs until a new high, so one long decline counts once, at its lowest point.
    """
    close = close.dropna()
    peak, out = close.cummax(), []
    for _, x in close.groupby((close >= peak).cumsum()):  # each group starts at a high and holds the days below it
        low = x.idxmin()
        fall = float(x[low] / x.iloc[0] - 1)
        if fall > -depth:
            continue
        span = returns.loc[(returns.index > x.index[0]) & (returns.index <= low)]
        after = close.loc[low:]
        back = after[after >= x.iloc[0]]
        out.append({"from": f"{x.index[0]:%Y-%m-%d}", "to": f"{low:%Y-%m-%d}", "recovered": f"{back.index[0]:%Y-%m-%d}" if len(back) else None,
                    "market": round(fall, 4), **{k: round(float((1 + span[k]).prod() - 1), 4) for k in returns}})
    return out


def document(d: pd.DataFrame, rules: dict, forecast: pd.DataFrame | None = None) -> dict:
    from research import alloc_study as study

    funds, method = study.ASSETS, rules["allocation"]["chosen"]
    label = {"model": method, "equal": "Equal weight", "mix": "60/40"}
    res, _, cash, targets = study.build(d, forecast, only=list(label.values()))
    ends = sorted(targets[method])
    today = res.index[-1]
    decided = ends[-1]
    if decided == today and (today + pd.offsets.BDay(1)).month == today.month:  # an unfinished month: nothing decided yet
        decided = ends[-2]
    ret = d["Close"][funds].ffill().pct_change().fillna(0)
    vols = {s: risk.forecast(*candles(d, s)) for s in funds}
    ago = {s: risk.forecast(*[x[:-21] for x in candles(d, s)]) for s in funds}
    corr_cov = study.covariance(ret, pd.Series({s: (vols[s] or 0.15) ** 2 / 252 for s in funds})[funds])  # forecast volatility, two-year correlation

    def holds(name: str) -> dict:
        w, before = (np.asarray(targets[name][t], dtype=float) for t in (decided, ends[ends.index(decided) - 1]))
        share = risk_shares(w[:-1], corr_cov)
        return {"method": name, "vol": round(float(np.sqrt(w[:-1] @ corr_cov @ w[:-1])), 4), "cash": round(float(w[-1]), 4), "cash_before": round(float(before[-1]), 4),
                "funds": {s: [round(float(x), 4) for x in (w[i], before[i], share[i])] for i, s in enumerate(funds) if w[i] > 5e-5 or before[i] > 5e-5}}

    first = pd.Timestamp(rules["allocation"]["development"][0])
    grow = (1 + res.loc[first:]).cumprod() * 100
    monthly = grow.groupby(grow.index.to_period("M")).tail(1)
    chosen_on = pd.Timestamp(rules["decided"])
    since = res.loc[res.index > chosen_on]
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "as_of": f"{today:%Y-%m-%d}", "decided": f"{decided:%Y-%m-%d}", "method": method,
        "funds": [{"s": s, "vol": None if vols[s] is None else round(vols[s], 4), "vol_month_ago": None if ago[s] is None else round(ago[s], 4)} for s in funds],
        "portfolios": {k: holds(v) for k, v in label.items()},  # funds: [weight, a month earlier, share of the risk]
        "growth": {"dates": [f"{t:%Y-%m-%d}" for t in monthly.index], **{k: [round(float(x), 2) for x in monthly[v]] for k, v in label.items()}},
        "falls": market_falls(d["Close"]["SPY"].loc[first:], res.rename(columns={v: k for k, v in label.items()})[list(label)]),
        "since_choice": {"from": f"{chosen_on:%Y-%m-%d}", "sessions": int(len(since)), **{k: round(float((1 + since[v]).prod() - 1), 5) for k, v in label.items()}},
        "study": rules,
    }


def run() -> dict | None:
    if not RULES.exists():
        log.warning("model portfolio: no study result (%s)", RULES.name)
        return None
    from research import alloc_study as study

    rules = json.loads(RULES.read_text(encoding="utf-8"))
    need = [*study.ASSETS, study.CASH]
    d = final_rows(fetch(need))
    age = int(np.busday_count(d.index[-1].date(), datetime.now(timezone.utc).date()))
    if age > MAX_AGE:
        raise RuntimeError(f"the funds' newest whole day is {d.index[-1]:%Y-%m-%d}, {age} weekdays old; keeping the last portfolio")
    doc = document(d, rules)
    path = folder() / "model.json"
    tmp = path.with_suffix(".new")
    tmp.write_text(json.dumps(doc, allow_nan=False), encoding="utf-8")
    tmp.replace(path)
    log.info("portfolio lab as of %s, forecast volatility: %s", doc["as_of"], ", ".join(f"{p['method']} {100 * p['vol']:.1f}%" for p in doc["portfolios"].values()))
    return doc


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")
    out = run()
    if out:
        print(json.dumps({k: v for k, v in out.items() if k not in ("growth", "study")}, indent=1))
