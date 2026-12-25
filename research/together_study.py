"""Do holdings move together as much as the Portfolio tracker assumes? The test in research/PROTOCOL.md, part 5.

    python -m research.together_study choose     # the choosing windows only
    python -m research.together_study judge      # the judging windows, for the chosen method and the two simple ones
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

from quant.universe import together as tg

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "research" / "together.json"
TEST = 63
CHOOSE = range(250, 335, 21)
JUDGE = range(397, 503, 21)
KS, HORIZONS = (1, 3, 5, 10), (2, 5)
STOCK, ETF = "s", "e"
N = 500  # random portfolios of each kind at each date
CORE_COINS = {"BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD", "BNB-USD", "ADA-USD", "DOGE-USD"}


def kinds(universe: pd.DataFrame, names: list[str]) -> dict[str, list[list[str]]]:
    u = universe.reindex(names)
    big = u[u.a == STOCK].sort_values("cap", ascending=False)
    us, kr = big[big.m == "US"].index[:500], big[big.m == "Korea"].index[:200]
    etf, coins = list(u[u.a == ETF].index), [s for s in names if s in CORE_COINS]
    sector = [list(g.index[:40]) for _, g in big[big.m == "US"].groupby("sec") if len(g) >= 40]
    return {"US stocks": [list(us)], "Korean stocks": [list(kr)], "One US sector": sector, "Mixed": [list(us) + list(kr) + etf[:300] + coins * 20]}


def qlike(real: float, fit: float) -> float:
    x = real / fit
    return x - np.log(x) - 1


def score(r: pd.DataFrame, universe: pd.DataFrame, origins, methods) -> pd.DataFrame:
    rows = []
    for t in origins:
        fit, test = r.iloc[t - tg.WINDOW:t], r.iloc[t:t + TEST]
        five = test.rolling(5).sum().iloc[4:]
        loads = {m: tg.loadings(fit, *m) for m in methods if isinstance(m, tuple)}
        full = tg.standardise(fit, 5)
        names = [s for s in full.columns if test[s].notna().all() and five[s].std() > 1e-6]
        z5, sd, rng = full[names], five[names].std(), np.random.default_rng(1000 + t)
        ref = z5[rng.permutation(names)[:800]].to_numpy()
        c = ref.T @ ref
        flat = float((c.sum() - len(c)) / (len(c) * (len(c) - 1)))
        for kind, pools in kinds(universe, names).items():
            for _ in range(N):
                pool = pools[rng.integers(len(pools))]
                pick = list(dict.fromkeys(rng.choice(pool, size=rng.integers(4, 13), replace=len(set(pool)) < 13)))
                if len(pick) < 3:
                    continue
                w = rng.dirichlet(np.full(len(pick), 2.0))
                vol = sd[pick].to_numpy()  # the test window's own volatility: only the correlations are on trial
                real = float((five[pick].to_numpy() @ w).std(ddof=1))
                for m in methods:
                    corr = np.ones((len(pick),) * 2) if m == "together" else np.where(np.eye(len(pick)) > 0, 1, flat) if m == "constant" else tg.correlation(loads[m].loc[pick].to_numpy())
                    v = tg.portfolio_vol(w, vol, corr)
                    rows.append((t, kind, str(m), qlike(real**2, v**2), v / real))
    return pd.DataFrame(rows, columns=["t", "kind", "method", "qlike", "ratio"])


def table(d: pd.DataFrame) -> dict:
    g = d.groupby(["method", "kind"]).agg(qlike=("qlike", "mean"), ratio=("ratio", "median"), lo=("ratio", lambda x: x.quantile(0.1)), hi=("ratio", lambda x: x.quantile(0.9)))
    return {m: {"qlike": round(float(x.qlike.mean()), 4), "kinds": {k: [round(float(v), 3) for v in row] for (_, k), row in x.iterrows()}} for m, x in g.groupby(level=0)}


def main(part: str) -> None:
    close = pd.read_parquet(ROOT / "data" / "universe" / "close.parquet")
    r = tg.returns(close)
    doc = json.loads((ROOT / "data" / "site" / "data" / "global.json").read_text(encoding="utf-8"))
    universe = pd.DataFrame(doc["rows"], columns=doc["cols"]).set_index("s")
    out = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    if part == "choose":
        methods = ["together", "constant", *[(k, h) for k in KS for h in HORIZONS]]
        res = table(score(r, universe, CHOOSE, methods))
        best = min((m for m in res if m not in ("together", "constant")), key=lambda m: res[m]["qlike"])
        out = {"sessions": len(r), "choose": res, "chosen": best, "choose_dates": [f"{r.index[t]:%Y-%m-%d}" for t in CHOOSE]}
    else:
        best = tuple(int(x) for x in out["chosen"].strip("()").split(","))
        d = score(r, universe, JUDGE, ["together", "constant", best])
        by = d.groupby(["t", "method"]).qlike.mean().unstack()
        out |= {"judge": table(d), "judge_dates": [f"{r.index[t]:%Y-%m-%d}" for t in JUDGE], "judge_by_date": {f"{r.index[t]:%Y-%m-%d}": {k: round(float(v), 4) for k, v in row.items()} for t, row in by.iterrows()}}
    OUT.write_text(json.dumps(out, indent=1), encoding="utf-8")
    print(json.dumps(out if part == "choose" else {k: v for k, v in out.items() if k.startswith("judge")}, indent=1))


if __name__ == "__main__":
    main(sys.argv[1])
