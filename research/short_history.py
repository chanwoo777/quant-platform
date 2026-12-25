"""Can the risk model run on the nightly price store, which keeps only 320 sessions a stock?

    python research/short_history.py ohlc.pkl                                      the test
    python research/short_history.py ohlc.pkl --save quant/universe/risk_har.json  the coefficients the site uses

The main study anchors each asset to its whole history. Here the anchor is the last 252 sessions, so the same formula
works for all ~11,000 stocks. Coefficients come only from the years before each forecast, as in vol_study.py. The
question is simple: on the 60 stocks after 2018, does it beat the trailing averages people normally use, are its
forecasts the right size, and do the ranges built from it hold the share of outcomes they claim?
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, "research")
from vol_study import ETFS, HOLD, daily_variance, dm, har_features, qlike, targets  # noqa: E402

ANCHOR = 252


def forecasts(v, r, y, h):
    f, base = har_features(v, r), np.log(v.rolling(ANCHOR).mean())
    X = {k: (x - base) for k, x in f.items()}
    ly = np.log(y) - base
    out = pd.DataFrame(np.nan, index=v.index, columns=v.columns)
    beta = None
    for i in range(756, len(v), 63):
        yy = ly.iloc[: i - h].to_numpy().ravel()
        A = np.column_stack([np.ones(yy.size)] + [x.iloc[: i - h].to_numpy().ravel() for x in X.values()])
        ok = np.isfinite(yy) & np.isfinite(A).all(1)
        beta = np.linalg.solve(A[ok].T @ A[ok] + 1e-6 * np.eye(A.shape[1]), A[ok].T @ yy[ok])
        res = yy[ok] - A[ok] @ beta
        smear = np.exp(res).mean()                         # from the mean of the log to the mean (Duan 1983)
        rows = slice(i, min(i + 63, len(v)))
        out.iloc[rows] = np.exp(beta[0] + sum(b * x.iloc[rows].to_numpy() for b, x in zip(beta[1:], X.values())) + base.iloc[rows].to_numpy()) * smear
    return out, beta, smear


def save(path, v, r, y):
    """Coefficients from every year there is, for forecasts made after them."""
    out = {"fitted_to": f"{v.index[-1]:%Y-%m-%d}", "assets": int(v.shape[1]), "anchor": ANCHOR, "features": ["d", "w", "m", "q", "neg"], "horizons": {}}
    for h in (5, 21):
        f, base = har_features(v, r), np.log(v.rolling(ANCHOR).mean())
        yy = (np.log(y[h]) - base).to_numpy().ravel()
        A = np.column_stack([np.ones(yy.size)] + [(f[k] - base).to_numpy().ravel() for k in out["features"]])
        ok = np.isfinite(yy) & np.isfinite(A).all(1)
        beta = np.linalg.solve(A[ok].T @ A[ok], A[ok].T @ yy[ok])
        out["horizons"][str(h)] = {"beta": [round(float(b), 6) for b in beta], "smear": round(float(np.exp(yy[ok] - A[ok] @ beta).mean()), 6)}
    Path(path).write_text(json.dumps(out, indent=1) + "\n", encoding="utf-8")
    print(json.dumps(out))


def main():
    d = pd.read_pickle(sys.argv[1]).drop(columns="BIL", level=1)
    v = daily_variance(d)
    r = np.log(d["Close"]).diff()
    y = targets(v)
    if "--save" in sys.argv:
        save(sys.argv[sys.argv.index("--save") + 1], v, r, y)
        return
    stocks = [c for c in v.columns if c not in ETFS]
    grid = v.loc[HOLD[0]:HOLD[1]].index[::5]
    for h in (5, 21):
        f, beta, smear = forecasts(v, r, y[h], h)
        F = {"short-history HAR": f, "average, last 21 days": v.rolling(21).mean(), "average, last 63 days": v.rolling(63).mean(),
             "RiskMetrics": v.ewm(alpha=0.06, min_periods=63).mean(), "average, last year": v.rolling(252).mean()}
        yy = y[h].loc[grid, stocks]
        L = {k: qlike(x.loc[grid, stocks], yy) for k, x in F.items()}
        print(f"\n{h} sessions, {len(stocks)} stocks, {int(yy.notna().sum().sum())} forecasts, coefficients {np.round(beta, 3)}, smear {smear:.3f}")
        for k, x in L.items():
            ratio = (yy.sum() / F[k].loc[grid, stocks].where(yy.notna()).sum())
            t = np.nan if k == "short-history HAR" else dm(L["short-history HAR"], x, 5)
            print(f"  {k:24s} QLIKE {x.mean(axis=1).mean():.4f}  actual/forecast variance {ratio.median():.2f}  DM t of HAR minus it {t:.1f}  "
                  f"HAR better on {(L['short-history HAR'].mean() < x.mean()).mean():.0%} of stocks")
        move = np.log(d["Close"]).shift(-h) - np.log(d["Close"])
        for who, cols in (("stocks", stocks), ("funds", [c for c in v.columns if c in ETFS])):
            z = (move / np.sqrt(f * h)).loc[grid, cols].stack().dropna()
            tr = (move / np.sqrt(v.rolling(252).mean() * h)).loc[grid, cols].stack().dropna()
            print(f"  {who}: ends inside 1 sd {100 * (z.abs() < 1).mean():.1f}% (normal 68.3), 1.645 sd {100 * (z.abs() < 1.645).mean():.1f}% (90), 2 sd "
                  f"{100 * (z.abs() < 2).mean():.1f}% (95.4); with last year's volatility {100 * (tr.abs() < 1).mean():.1f} / {100 * (tr.abs() < 1.645).mean():.1f}")


if __name__ == "__main__":
    main()
