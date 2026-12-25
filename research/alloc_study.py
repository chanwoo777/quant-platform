"""Part 2 of research/PROTOCOL.md: do risk forecasts build better portfolios?

    python research/alloc_study.py ohlc.pkl out_dir [--holdout]

Without --holdout only the development period is shown, so the choice is made before the later years are looked at.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.cluster.hierarchy import leaves_list, linkage
from scipy.optimize import minimize
from scipy.spatial.distance import squareform

ASSETS = ["SPY", "IWM", "EFA", "EEM", "VNQ", "TLT", "IEF", "LQD", "HYG", "TIP", "GLD", "DBC"]
CASH = "BIL"
CAP = 0.35
COST = 0.0010
DEV = ("2008-07-01", "2017-12-31")
HOLD = ("2018-01-01", "2026-12-31")


def ledoit_wolf(x: np.ndarray) -> np.ndarray:
    """Shrink the sample covariance towards a scaled identity (Ledoit and Wolf 2004), on standardised returns."""
    x = x - x.mean(0)
    n, p = x.shape
    s = x.T @ x / n
    mu = np.trace(s) / p
    d2 = ((s - mu * np.eye(p)) ** 2).sum() / p
    b2 = min(((x[:, :, None] * x[:, None, :] - s) ** 2).sum() / (n * n * p), d2)
    k = b2 / d2 if d2 > 0 else 1.0
    return k * mu * np.eye(p) + (1 - k) * s


def cap_weights(w: np.ndarray, cap: float = CAP) -> np.ndarray:
    w = np.clip(w, 0, None)
    w = w / w.sum()
    for _ in range(50):
        over = w > cap + 1e-12
        if not over.any():
            break
        spare = w[over].sum() - cap * over.sum()
        w[over] = cap
        rest = ~over & (w < cap)
        w[rest] += spare * w[rest] / w[rest].sum()
    return w


def inverse_vol(cov):
    return cap_weights(1 / np.sqrt(np.diag(cov)))


def min_variance(cov):
    n = len(cov)
    scale = np.trace(cov) / n
    r = minimize(lambda w: w @ cov @ w / scale, np.full(n, 1 / n), jac=lambda w: 2 * cov @ w / scale, method="SLSQP",
                 bounds=[(0, CAP)] * n, constraints={"type": "eq", "fun": lambda w: w.sum() - 1, "jac": lambda w: np.ones(n)},
                 options={"maxiter": 300, "ftol": 1e-12})
    return cap_weights(r.x)


def equal_risk(cov):
    """Every asset adds the same risk (Spinu's convex form, solved by cyclical coordinate descent)."""
    n = len(cov)
    x = 1 / np.sqrt(np.diag(cov))
    for _ in range(500):
        old = x.copy()
        for i in range(n):
            b = cov[i] @ x - cov[i, i] * x[i]
            x[i] = (-b + np.sqrt(b * b + 4 * cov[i, i] / n)) / (2 * cov[i, i])
        if np.abs(x - old).max() < 1e-10 * x.max():
            break
    return cap_weights(x)


def hrp(cov):
    """Hierarchical risk parity (Lopez de Prado 2016)."""
    sd = np.sqrt(np.diag(cov))
    corr = np.clip(cov / np.outer(sd, sd), -1, 1)
    dist = np.sqrt((1 - corr) / 2)
    np.fill_diagonal(dist, 0)
    order = leaves_list(linkage(squareform(dist, checks=False), "single")).tolist()
    w = np.ones(len(cov))

    def var(c):
        sub = cov[np.ix_(c, c)]
        iv = 1 / np.diag(sub)
        iv /= iv.sum()
        return iv @ sub @ iv

    stack = [order]
    while stack:
        c = stack.pop()
        if len(c) < 2:
            continue
        a, b = c[:len(c) // 2], c[len(c) // 2:]
        va, vb = var(a), var(b)
        w[a] *= vb / (va + vb)
        w[b] *= va / (va + vb)
        stack += [a, b]
    return cap_weights(w)


METHODS = {"Inverse volatility": inverse_vol, "Minimum variance": min_variance, "Equal risk": equal_risk, "HRP": hrp}


def covariance(ret: pd.DataFrame, var: pd.Series | None) -> np.ndarray:
    """Shrunk correlation from two years of weekly-overlapping returns; volatility trailing, or from the forecast."""
    x = ret.iloc[-504:]
    z = x / x.std()
    c = ledoit_wolf(z.to_numpy())
    d = np.sqrt(np.diag(c))
    c = c / np.outer(d, d)
    sd = np.sqrt(var.to_numpy()) if var is not None else ret.iloc[-63:].std().to_numpy()
    return c * np.outer(sd, sd) * 252


def simulate(targets: pd.DataFrame, ret: pd.DataFrame) -> tuple[pd.Series, float]:
    """Targets decided at a close are traded at the next close; weights drift in between; cost per dollar traded."""
    w = np.zeros(ret.shape[1])
    out, traded = np.empty(len(ret)), 0.0
    pending = None
    dec = {d: targets.loc[d].to_numpy() for d in targets.index}
    R = ret.to_numpy()
    for i, day in enumerate(ret.index):
        g = w @ R[i]
        w = w * (1 + R[i]) / (1 + g) if w.sum() > 0 else w
        if pending is not None:
            turn = np.abs(pending - w).sum()
            g = (1 + g) * (1 - COST * turn) - 1
            traded += turn
            w, pending = pending.copy(), None
        if day in dec:
            pending = dec[day]
        out[i] = g
    return pd.Series(out, ret.index), traded


def stats(r: pd.Series, cash: pd.Series) -> dict:
    ex = r - cash.reindex(r.index)
    eq = (1 + r).cumprod()
    yrs = len(r) / 252
    worst = r.rolling(21).apply(lambda x: np.prod(1 + x) - 1, raw=True)
    return {"cagr": eq.iloc[-1] ** (1 / yrs) - 1, "vol": r.std() * 252 ** 0.5, "sharpe": ex.mean() / ex.std() * 252 ** 0.5,
            "max_dd": (eq / eq.cummax().clip(lower=1) - 1).min(), "worst_month": worst.min()}


def sharpe_gap(a: pd.Series, b: pd.Series, cash: pd.Series, n: int = 4000, block: int = 21, seed: int = 7):
    """Stationary block bootstrap of the Sharpe difference a minus b."""
    rng = np.random.default_rng(seed)
    c = cash.reindex(a.index).to_numpy()
    X = np.column_stack([a.to_numpy() - c, b.to_numpy() - c])
    T = len(X)

    def sh(x):
        return x.mean(0) / x.std(0) * 252 ** 0.5

    gaps = np.empty(n)
    for k in range(n):
        idx = np.empty(T, dtype=int)
        starts = rng.random(T) < 1 / block
        starts[0] = True
        jump = rng.integers(0, T, T)
        pos = np.flatnonzero(starts)
        seg = np.repeat(np.arange(len(pos)), np.diff(np.append(pos, T)))
        idx = (jump[pos][seg] + np.arange(T) - pos[seg]) % T
        s = sh(X[idx])
        gaps[k] = s[0] - s[1]
    s = sh(X)
    return s[0] - s[1], np.quantile(gaps, 0.025), np.quantile(gaps, 0.975)


def build(d: pd.DataFrame, forecast: pd.DataFrame | None, only: list[str] | None = None):
    """Every method's daily returns after costs, from the first month end with enough history (`only`: just these methods)."""
    close = d["Close"][ASSETS + [CASH]].loc["2007-06-01":].ffill()
    ret = close.pct_change().fillna(0)
    month_ends = close.groupby(close.index.to_period("M")).tail(1).index
    month_ends = [t for t in month_ends if t >= pd.Timestamp("2008-06-01")]
    monthly = close.loc[close.groupby(close.index.to_period("M")).tail(1).index, ASSETS]
    # a first partial history month is fine: the average needs ten month ends
    above = monthly >= monthly.rolling(10, min_periods=10).mean()
    tg: dict[str, dict] = {}
    for t in month_ends:
        x = ret.loc[:t, ASSETS]
        n = len(ASSETS)
        base = {"Equal weight": np.full(n, 1 / n), "60/40": np.array([0.6 if a == "SPY" else 0.4 if a == "IEF" else 0 for a in ASSETS])}
        for src in ("trailing", "forecast"):
            if src == "forecast" and forecast is None:
                continue
            var = forecast[ASSETS].loc[:t].iloc[-1] if src == "forecast" else None
            if var is not None and not np.isfinite(var).all():
                continue
            cov = covariance(x, var)
            for name, fn in METHODS.items():
                base[f"{name} ({src})"] = fn(cov)
        base["Equal weight + trend"] = base["Equal weight"]
        for k in [k for k in base if "(" in k]:
            base[k + " + trend"] = base[k]
        up = above.loc[t].to_numpy() if t in above.index else np.ones(n, bool)
        for k, w in base.items():
            w = np.append(w, 0.0)
            if k.endswith("+ trend"):
                off = ~up
                w[-1] = w[:-1][off].sum()
                w[:-1][off] = 0
            tg.setdefault(k, {})[t] = w
    cols = ASSETS + [CASH]
    res, turn = {}, {}
    for k, v in tg.items():
        if only and k not in only:
            continue
        r, tr = simulate(pd.DataFrame(v, index=cols).T, ret[cols])
        res[k], turn[k] = r, tr / (len(r) / 252) / 2
    return pd.DataFrame(res), turn, ret[CASH], tg


def main():
    d = pd.read_pickle(sys.argv[1])
    out = Path(sys.argv[2])
    pick = (out / "chosen_vol.txt").read_text().strip() if (out / "chosen_vol.txt").exists() else None
    fc = pd.read_pickle(out / f"{pick}_21_final.pkl") if pick else None
    res, turn, cash, _ = build(d, fc)
    res.to_pickle(out / "alloc_returns.pkl")
    cash.to_pickle(out / "alloc_cash.pkl")
    periods = {"development": DEV} | ({"hold-out": HOLD} if "--holdout" in sys.argv else {})
    for name, (a, b) in periods.items():
        t = pd.DataFrame({k: stats(res[k].loc[a:b], cash) | {"turnover": turn[k]} for k in res}).T
        print(f"\n{name} {a} to {b}")
        print(t.sort_values("sharpe", ascending=False).round(3).to_string())
        t.to_csv(out / f"alloc_{name}.csv")


if __name__ == "__main__":
    main()
