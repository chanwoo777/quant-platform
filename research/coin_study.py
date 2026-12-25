"""Does the site's risk formula, fitted on funds and stocks, also work for coins? research/PROTOCOL.md, part 6.

    python -m research.coin_study coins.pkl      # downloads the candles once, then scores
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

from quant.universe import risk
from quant.universe.model_portfolio import fetch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "research"))
from vol_study import dm, qlike  # noqa: E402

H, PER_YEAR = 21, 365


def candidates(n: int = 60) -> list[str]:
    doc = json.loads((ROOT / "data" / "site" / "data" / "global.json").read_text(encoding="utf-8"))
    u = pd.DataFrame(doc["rows"], columns=doc["cols"])
    return list(u[u.a == "c"].sort_values("cap", ascending=False).s[:n])


def score(d: pd.DataFrame) -> dict:
    keep, F, Y, M = [], {k: {} for k in ("formula", "21 days", "63 days")}, {}, {}
    for s in candidates():
        if s not in d["Close"] or len(keep) == 40:
            continue
        x = d.xs(s, axis=1, level=1)[["Open", "High", "Low", "Close"]].dropna()
        x = x[(x > 0).all(axis=1)]
        if len(x) < 3 * PER_YEAR or np.log(x.Close).diff().abs().mean() < 0.01:
            continue
        keep.append(s)
        v = pd.Series(risk.daily_variance(*[x[c] for c in x]), index=x.index)
        v.iloc[0] = np.nan
        o = [x[c].to_numpy() for c in x]
        f = pd.Series(np.nan, index=x.index)
        for i in range(risk.HAR["anchor"], len(x), 1):
            if x.index[i].toordinal() % 5 == 0 and x.index[i] >= pd.Timestamp("2019-01-01"):
                got = risk.forecast(*[a[max(0, i - 319): i + 1] for a in o], horizon=H)
                f.iloc[i] = np.nan if got is None else got**2 / 252
        F["formula"][s], F["21 days"][s], F["63 days"][s] = f, v.rolling(21).mean(), v.rolling(63).mean()
        Y[s] = v[::-1].rolling(H).mean()[::-1].shift(-1)
        M[s] = np.log(x.Close).shift(-H) - np.log(x.Close)
    F, y, move = {k: pd.DataFrame(x) for k, x in F.items()}, pd.DataFrame(Y), pd.DataFrame(M)
    have = F["formula"].notna() & y.notna() & F["63 days"].notna()
    grid = have.index[have.any(axis=1)]
    y = y.where(have).loc[grid]
    L = {k: qlike(x.where(have).loc[grid], y) for k, x in F.items()}
    z = (move / np.sqrt(F["formula"] * H)).where(have).loc[grid].stack().dropna()  # this pandas keeps missing cells
    out = {"coins": keep, "forecasts": int(have.sum().sum()), "from": f"{grid[0]:%Y-%m-%d}", "to": f"{grid[-1]:%Y-%m-%d}"}
    out["qlike"] = {k: round(float(x.mean(axis=1).mean()), 4) for k, x in L.items()}
    out["t"] = {k: round(float(dm(L["formula"], L[k], 5)), 2) for k in ("21 days", "63 days")}
    out["actual_over_forecast"] = round(float((y.sum() / F["formula"].where(have).loc[grid].sum()).median()), 3)
    out["held_90"] = round(float((z.abs() < 1.645).mean()), 4)
    out["pass"] = bool(out["qlike"]["formula"] < min(out["qlike"]["21 days"], out["qlike"]["63 days"]) and out["t"]["21 days"] < -2
                       and 0.8 <= out["actual_over_forecast"] <= 1.25 and 0.85 <= out["held_90"] <= 0.95)
    return out


if __name__ == "__main__":
    path = Path(sys.argv[1])
    if not path.exists():
        fetch(candidates(), start="2017-06-01", missing_ok=30).to_pickle(path)
    res = score(pd.read_pickle(path))
    (ROOT / "research" / "coins.json").write_text(json.dumps(res, indent=1) + "\n", encoding="utf-8")
    print(json.dumps(res, indent=1))
