"""Part 3 of research/PROTOCOL.md: does the Portfolio lab's risk dial hold the swing it is asked for, and does it help?

    python research/dial_study.py ohlc.pkl [results.json]

With a results file the table is saved into it under "dial".
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, "research")
from alloc_study import ASSETS, CASH, DEV, HOLD, covariance, sharpe_gap, simulate, stats  # noqa: E402
from short_history import forecasts  # noqa: E402
from vol_study import daily_variance, targets  # noqa: E402

MIXES = {"60/40": {"SPY": 0.6, "IEF": 0.4}, "Equal weight": {s: 1 / len(ASSETS) for s in ASSETS}}
LIMITS = (0.06, 0.08, 0.10)


def shares(w: np.ndarray, ret: pd.DataFrame, var: pd.DataFrame, limit: float, ends) -> pd.Series:
    """The part of the money left in the portfolio at each month end."""
    out = {}
    for t in ends:
        v = var.loc[:t].iloc[-1]
        if np.isfinite(v).all():
            out[t] = min(1.0, limit / float(np.sqrt(w @ covariance(ret.loc[:t], v) @ w)))
    return pd.Series(out)


def run(w: np.ndarray, k: pd.Series, ret: pd.DataFrame) -> pd.Series:
    t = pd.DataFrame({d: np.append(w * x, 1 - x) for d, x in k.items()}, index=ASSETS + [CASH]).T
    return simulate(t, ret)[0]


def main():
    d = pd.read_pickle(sys.argv[1])
    v = daily_variance(d.drop(columns=CASH, level=1))
    r = np.log(d["Close"].drop(columns=CASH)).diff()
    har = forecasts(v, r, targets(v)[21], 21)[0][ASSETS]   # the coefficients come from all 89 assets, as on the site
    avg = v[ASSETS].rolling(21).mean()
    close = d["Close"][ASSETS + [CASH]].loc["2007-06-01":].ffill()
    ret = close.pct_change().fillna(0)
    ends = [t for t in close.groupby(close.index.to_period("M")).tail(1).index if t >= pd.Timestamp("2008-06-01")]
    rows = []
    for name, mix in MIXES.items():
        w = np.array([mix.get(s, 0.0) for s in ASSETS])
        plain = run(w, pd.Series(1.0, ends), ret)
        for limit in LIMITS:
            k = {"model": shares(w, ret[ASSETS], har, limit, ends), "average": shares(w, ret[ASSETS], avg, limit, ends)}
            dial = {q: run(w, x, ret) for q, x in k.items()}
            for period, (a, b) in (("development", DEV), ("hold-out", HOLD)):
                a = max(pd.Timestamp(a), k["model"].index[0] + pd.offsets.BDay(2))
                cash = ret[CASH]
                mean = float(k["model"].loc[:b].loc[a - pd.offsets.MonthEnd(1):].mean())
                fixed = run(w, pd.Series(mean, ends), ret)
                x = {"none": plain, "model": dial["model"], "average": dial["average"], "fixed": fixed}
                s = {q: stats(z.loc[a:b], cash) for q, z in x.items()}
                quarter = {q: z.loc[a:b].groupby(z.loc[a:b].index.to_period("Q")).std() * 252 ** 0.5 for q, z in x.items()}
                rows.append({"mix": name, "limit": limit, "period": period, "from": f"{a:%Y-%m-%d}", "share": round(mean, 4),
                             "quarters": len(quarter["model"]),
                             "over": {q: int((z > 1.25 * limit).sum()) for q, z in quarter.items()},
                             "worst_quarter": {q: round(float(z.max()), 4) for q, z in quarter.items()},
                             **{q: {m: round(float(y), 4) for m, y in z.items()} for q, z in s.items()},
                             "gap_fixed": [round(float(z), 3) for z in sharpe_gap(x["model"].loc[a:b], fixed.loc[a:b], cash)],
                             "gap_average": [round(float(z), 3) for z in sharpe_gap(x["model"].loc[a:b], dial["average"].loc[a:b], cash)]})
    for p in ("development", "hold-out"):
        print(f"\n{p}, from {[q['from'] for q in rows if q['period'] == p][0]}")
        for q in [q for q in rows if q["period"] == p]:
            print(f"  {q['mix']:13s} limit {q['limit']:.0%} share {q['share']:.0%} | swing none {q['none']['vol']:.1%} model {q['model']['vol']:.1%} avg {q['average']['vol']:.1%} fixed {q['fixed']['vol']:.1%}"
                  f" | quarters over 1.25x of {q['quarters']}: none {q['over']['none']} model {q['over']['model']} avg {q['over']['average']} fixed {q['over']['fixed']} | worst quarter model {q['worst_quarter']['model']:.0%} fixed {q['worst_quarter']['fixed']:.0%}"
                  f"\n      sharpe none {q['none']['sharpe']:.2f} model {q['model']['sharpe']:.2f} avg {q['average']['sharpe']:.2f} fixed {q['fixed']['sharpe']:.2f} gap {q['gap_fixed']}"
                  f" | cagr none {q['none']['cagr']:.1%} model {q['model']['cagr']:.1%} fixed {q['fixed']['cagr']:.1%} | worst fall none {q['none']['max_dd']:.0%} model {q['model']['max_dd']:.0%} avg {q['average']['max_dd']:.0%} fixed {q['fixed']['max_dd']:.0%}")
    if len(sys.argv) > 2:
        p = Path(sys.argv[2])
        doc = json.loads(p.read_text(encoding="utf-8"))
        doc["dial"] = rows
        p.write_text(json.dumps(doc, indent=1, allow_nan=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
