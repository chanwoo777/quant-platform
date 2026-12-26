"""Does counting currencies improve the tracker's forecast swing? research/PROTOCOL.md, part 10.

    python -m research.fx_study choose
    python -m research.fx_study judge      # once
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

from quant.universe import currencies as cu
from quant.universe import together as tg
from research.together_study import CHOOSE, JUDGE, N, TEST, qlike

ROOT = Path(__file__).resolve().parents[1]
OUT, FX = ROOT / "research" / "fx.json", ROOT / "data" / "cache" / "fx_study.parquet"
WINDOWS = (21, 63, 250)
HOMES = ("KRW", "USD", "EUR", "JPY")


def kinds(u: pd.DataFrame, names: list[str]) -> dict[str, tuple[list[str], tuple[str, ...]]]:
    x = u.reindex(names)
    big = x[x.a == "s"].sort_values("cap", ascending=False)
    us, kr = list(big[big.m == "US"].index[:500]), list(big[big.m == "Korea"].index[:200])
    world = [s for _, g in big[~big.m.isin(["US"])].groupby("m") for s in g.index[:60]]
    return {"US stocks in won": (us, ("KRW",)), "Korean stocks in dollars": (kr, ("USD",)), "World mix": (us[:200] + world, HOMES)}


def score(r: pd.DataFrame, fxr: pd.DataFrame, u: pd.DataFrame, origins, methods) -> pd.DataFrame:
    rows = []
    for t in origins:
        fit, test = r.iloc[t - tg.WINDOW:t], r.iloc[t:t + TEST]
        five = test.rolling(5).sum().iloc[4:]
        both = pd.concat([fit, fxr.iloc[t - tg.WINDOW:t].add_prefix("$")], axis=1)
        load = tg.loadings(both, tg.FACTORS, tg.HORIZON)
        fx5 = fxr.iloc[t:t + TEST].rolling(5).sum().iloc[4:]
        fvol = {m: cu.volatility(fxr.iloc[t - tg.WINDOW:t], m) for m in methods if m != "ignored"}
        names = [s for s in load.index if s in test and test[s].notna().all() and five[s].std() > 1e-6]
        sd, rng = five[names].std() * np.sqrt(252 / 5), np.random.default_rng(2000 + t)
        for kind, (pool, homes) in kinds(u, names).items():
            for n in range(N):
                home = homes[n % len(homes)]
                pick = list(rng.choice(pool, size=rng.integers(4, 13), replace=False))
                w = rng.dirichlet(np.full(len(pick), 2.0))
                cur = [{"GBp": "GBP"}.get(c, c) for c in u.cur[pick]]
                money = {}
                for c, x in [*zip(cur, w), (home, -1.0)]:
                    if c != "USD":
                        money[c] = money.get(c, 0) + x
                actual = five[pick].to_numpy() @ w + sum(x * fx5[c].to_numpy() for c, x in money.items())
                real = float(actual.std(ddof=1)) * np.sqrt(252 / 5)
                for m in methods:
                    if m == "ignored":
                        v = tg.portfolio_vol(w, sd[pick].to_numpy(), tg.correlation(load.loc[pick].to_numpy()))
                    else:
                        cs = list(money)
                        v = tg.portfolio_vol(np.array([*w, *money.values()]), np.array([*sd[pick], *fvol[m][cs]]), tg.correlation(load.loc[[*pick, *(f"${c}" for c in cs)]].to_numpy()))
                    rows.append((t, kind, str(m), qlike(real**2, v**2), v / real))
    return pd.DataFrame(rows, columns=["t", "kind", "method", "qlike", "ratio"])


def table(d: pd.DataFrame) -> dict:
    g = d.groupby(["method", "kind"]).agg(q=("qlike", "mean"), ratio=("ratio", "median"))
    return {m: {"qlike": round(float(x.q.mean()), 4), "kinds": {k: [round(float(a), 4) for a in row] for (_, k), row in x.iterrows()}} for m, x in g.groupby(level=0)}


def main(stage: str) -> None:
    r = tg.returns(pd.read_parquet(ROOT / "data" / "universe" / "close.parquet"))
    fx = pd.read_parquet(FX) if FX.exists() else cu.update(FX, "2024-10-01")
    fxr = cu.returns(fx, r.index).fillna(0)
    doc = json.loads((ROOT / "data" / "site" / "data" / "global.json").read_text(encoding="utf-8"))
    u = pd.DataFrame(doc["rows"], columns=doc["cols"]).drop_duplicates("s").set_index("s")
    if stage == "choose":
        res = table(score(r, fxr, u, CHOOSE, ["ignored", *WINDOWS]))
        out = {"choose_dates": [f"{r.index[t]:%Y-%m-%d}" for t in CHOOSE], "choose": res, "window": int(min((str(m) for m in WINDOWS), key=lambda m: res[m]["qlike"]))}
    else:
        out = json.loads(OUT.read_text(encoding="utf-8"))
        if "judge" in out:
            raise SystemExit("already judged; the rules allow one run")
        res = table(score(r, fxr, u, JUDGE, ["ignored", out["window"]]))
        mine = res[str(out["window"])]
        out |= {"judge_dates": [f"{r.index[t]:%Y-%m-%d}" for t in JUDGE], "judge": res,
                "passed": bool(mine["qlike"] < res["ignored"]["qlike"] and all(0.85 <= x[1] <= 1.15 for x in mine["kinds"].values()))}
    OUT.write_text(json.dumps(out, indent=1) + "\n", encoding="utf-8")
    print(json.dumps(out))


if __name__ == "__main__":
    main(sys.argv[1])
