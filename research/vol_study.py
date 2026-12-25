"""Part 1 of research/PROTOCOL.md: which model forecasts risk best?

    python research/vol_study.py ohlc.pkl out_dir                       the simple models
    python research/vol_study.py ohlc.pkl out_dir --fm MODEL_DIR etf    Chronos-3 (and again with "stock")
    python research/vol_study.py ohlc.pkl out_dir --score               the comparison
"""
from __future__ import annotations

import sys
import time
from pathlib import Path
import numpy as np
import pandas as pd

HORIZONS = (5, 21)
DEV = ("2010-01-01", "2017-12-31")
HOLD = ("2018-01-01", "2026-12-31")
CLEAN = ("2025-01-16", "2026-12-31")
FLOOR = 1e-7
ETFS = set("SPY QQQ IWM MDY EFA EEM VGK EWJ EWY VNQ TLT IEF SHY LQD HYG TIP GLD SLV DBC USO XLK XLF XLE XLV XLU XLI XLP XLY XLB".split())


def daily_variance(d: pd.DataFrame) -> pd.DataFrame:
    """Overnight return squared plus the Rogers-Satchell range variance of the session."""
    o, h, lo, c = (np.log(d[f].where(d[f] > 0)) for f in ("Open", "High", "Low", "Close"))
    h, lo = np.maximum(h, np.maximum(o, c)), np.minimum(lo, np.minimum(o, c))
    rs = (h - o) * (h - c) + (lo - o) * (lo - c)
    return ((o - c.shift()) ** 2 + rs).clip(lower=FLOOR)


def targets(v):  # mean variance over t+1..t+h, dated t
    return {h: v.rolling(h).mean().shift(-h) for h in HORIZONS}


def har_features(v, r):
    def lv(n):
        return np.log(v.rolling(n).mean())

    neg = np.log((r.clip(upper=0) ** 2).rolling(5).mean() + FLOOR)
    return {"d": lv(1), "w": lv(5), "m": lv(21), "q": lv(63), "neg": neg}


def pooled_har(v, r, y, h):
    """Refit every 63 sessions on everything known by then, all assets pooled, each asset's own long-run mean."""
    f = har_features(v, r)
    base = np.log(v.expanding(252).mean())
    ly = np.log(y) - base
    X = {k: x - base for k, x in f.items()}
    out = pd.DataFrame(np.nan, index=v.index, columns=v.columns)
    dates = v.index
    for i in range(756, len(dates), 63):
        end = i - h                      # the outcome of row end is known at row i
        yy = ly.iloc[:end].to_numpy().ravel()
        A = np.column_stack([np.ones(yy.size)] + [X[k].iloc[:end].to_numpy().ravel() for k in X])
        ok = np.isfinite(yy) & np.isfinite(A).all(1)
        A, yy = A[ok], yy[ok]
        beta = np.linalg.solve(A.T @ A + 1e-6 * np.eye(A.shape[1]), A.T @ yy)
        rows = slice(i, min(i + 63, len(dates)))
        B = beta[0] + sum(b * X[k].iloc[rows].to_numpy() for b, k in zip(beta[1:], X))
        out.iloc[rows] = np.exp(B + base.iloc[rows].to_numpy())
    return out


def chronos(v, dates, model_dir, ctx=512, batch=256):
    """Zero-shot on log variance: the mean of the path of medians, for both horizons, on the given dates."""
    import torch
    from chronos import Chronos3Pipeline
    torch.set_num_threads(3)
    pipe = Chronos3Pipeline.from_pretrained(str(model_dir), device_map="cpu")
    lv = np.log(v).to_numpy(dtype="float32")
    pos = v.index.get_indexer(dates)
    jobs = [(i, j) for i in pos for j in range(lv.shape[1]) if i >= ctx and np.isfinite(lv[i - ctx + 1:i + 1, j]).all()]
    res = {h: np.full(lv.shape, np.nan) for h in HORIZONS}
    t = time.time()
    for k in range(0, len(jobs), batch):
        part = jobs[k:k + batch]
        x = torch.from_numpy(np.stack([lv[i - ctx + 1:i + 1, j] for i, j in part]))
        # cross_learning off: series in a batch would otherwise see each other, and a batch mixes dates (look-ahead)
        q, _ = pipe.predict_quantiles(x[:, None, :], prediction_length=max(HORIZONS), quantile_levels=[0.1, 0.5, 0.9],
                                      cross_learning=False, batch_size=batch)
        q = torch.stack(q).squeeze(1).numpy()
        sd = (q[..., 2] - q[..., 0]) / 2.563          # log-normal mean from the 10-90% range
        path = np.exp(q[..., 1] + 0.5 * sd ** 2)
        for h in HORIZONS:
            for (i, j), val in zip(part, path[:, :h].mean(1)):
                res[h][i, j] = val
        if k % (batch * 20) == 0:
            print(f"  {k}/{len(jobs)} {time.time() - t:.0f}s", flush=True)
    return {h: pd.DataFrame(a, index=v.index, columns=v.columns) for h, a in res.items()}


def debias(f, y, h, step=5):
    """Same rule for all, on the every-fifth-session grid: scale by the average ratio over settled forecasts."""
    ratio = (y / f).clip(upper=20).shift(-(-h // step))
    return f * ratio.rolling(52, min_periods=12).mean()


def qlike(f, y):
    x = y / f
    return x - np.log(x) - 1


def dm(a, b, lags):
    """Diebold-Mariano t of the daily cross-sectional mean loss difference (a minus b), Newey-West."""
    d = (a - b).mean(axis=1).dropna().to_numpy()
    m, e, n = d.mean(), d - d.mean(), len(d)
    s = e @ e / n + 2 * sum((1 - k / (lags + 1)) * (e[k:] @ e[:-k]) / n for k in range(1, lags + 1))
    return m / np.sqrt(s / n)


def score(out: Path, v, y):
    grid = v.loc["2008-06-01":].index[::5]
    rows = []
    for h in HORIZONS:
        F = {k: pd.read_pickle(out / f"{k}_{h}.pkl").reindex(grid) for k in ("avg21", "avg63", "ewma94", "log-HAR", "chronos3")
             if (out / f"{k}_{h}.pkl").exists()}
        yy = y[h].reindex(grid)
        F = {k: debias(f, yy, h) for k, f in F.items()}
        if "chronos3" in F:
            F["HAR+chronos3"] = np.exp((np.log(F["log-HAR"]) + np.log(F["chronos3"])) / 2)
        ok = yy.notna()
        for f in F.values():
            ok &= f.notna()
        L = {k: qlike(f.where(ok), yy.where(ok)) for k, f in F.items()}
        for name, (a, b) in {"development": DEV, "hold-out": HOLD, "clean": CLEAN}.items():
            for k, x in L.items():
                x = x.loc[a:b]
                rows.append({"horizon": h, "period": name, "model": k, "qlike": x.mean(axis=1).mean(), "n": int(x.notna().sum().sum()),
                             "dm_vs_har": np.nan if k == "log-HAR" else dm(x, L["log-HAR"].loc[a:b], 5),
                             "wins_vs_har": np.nan if k == "log-HAR" else float((x.mean() < L["log-HAR"].loc[a:b].mean()).mean())})
    return pd.DataFrame(rows)


def main():
    d, out, fm = pd.read_pickle(sys.argv[1]), Path(sys.argv[2]), "--fm" in sys.argv
    d = d.drop(columns="BIL", level=1)          # Treasury bills are the cash asset, their "variance" is tick noise
    v, r = daily_variance(d), np.log(d["Close"]).diff()
    y = targets(v)
    if fm:
        dates = v.loc["2008-06-01":].index[::5]        # every fifth session keeps the run affordable
        shard = sys.argv[sys.argv.index("--fm") + 2] if len(sys.argv) > sys.argv.index("--fm") + 2 else "all"
        etf = [c for c in v.columns if c in ETFS]
        cols = {"etf": etf, "stock": [c for c in v.columns if c not in etf], "all": list(v.columns)}[shard]
        for h, a in chronos(v[cols], dates, sys.argv[sys.argv.index("--fm") + 1]).items():
            a.to_pickle(out / f"chronos3_{h}_{shard}.pkl")
        return
    if "--score" in sys.argv:
        s = score(out, v, y)
        s.to_csv(out / "vol_scores.csv", index=False)
        print(s.round(4).to_string(index=False))
        return
    for h in HORIZONS:
        F = {"avg21": v.rolling(21).mean(), "avg63": v.rolling(63).mean(), "ewma94": v.ewm(alpha=0.06, min_periods=63).mean(),
             "log-HAR": pooled_har(v, r, y[h], h)}
        for k, f in F.items():
            f.to_pickle(out / f"{k}_{h}.pkl")
    print("saved", len(v))


if __name__ == "__main__":
    main()
