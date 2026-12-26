"""Should Korean stocks get narrower 90% ranges? research/PROTOCOL.md, part 8.

    python -m research.korea_study choose     # forecasts made 2011 to 2018
    python -m research.korea_study judge      # January 2019 to July 2026, once
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

from quant.universe import risk

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / "data" / "cache" / "korea_ohlc.pkl"
OUT = ROOT / "research" / "korea.json"
H, Z, ANCHOR = 21, 1.645, risk.HAR["anchor"]
CHOOSE, JUDGE = ("2011-01", "2018-12"), ("2019-01", "2026-07")
X = ["d", "w", "m", "q", "neg"]


def prices() -> pd.DataFrame:
    if not CACHE.exists():
        from quant.universe.model_portfolio import fetch

        doc = json.loads((ROOT / "data" / "site" / "data" / "global.json").read_text(encoding="utf-8"))
        u = pd.DataFrame(doc["rows"], columns=doc["cols"])
        CACHE.parent.mkdir(parents=True, exist_ok=True)
        fetch(sorted(u[u.m == "Korea"].s.unique()), batch=10, start="2010-01-01", missing_ok=25).to_pickle(CACHE)
    return pd.read_pickle(CACHE)


def table(d: pd.DataFrame) -> pd.DataFrame:
    """One row for each stock and month end: the formula's inputs, the variance that followed and the price move."""
    rows = []
    for s in d["Close"].columns:
        c = pd.DataFrame({f: d[f][s] for f in ("Open", "High", "Low", "Close")}).dropna()
        c = c[(c > 0).all(axis=1)]
        if len(c) < 300:
            continue
        v = pd.Series(risk.daily_variance(*[c[f] for f in ("Open", "High", "Low", "Close")]), index=c.index)
        lp = np.log(c["Close"])
        still = (c["High"] == c["Low"]).rolling(60).mean()
        f = pd.DataFrame({"d": np.log(v), "w": np.log(v.rolling(5).mean()), "m": np.log(v.rolling(21).mean()), "q": np.log(v.rolling(63).mean()),
                          "neg": np.log((np.minimum(lp.diff(), 0) ** 2).rolling(5).mean() + risk.FLOOR), "base": np.log(v.rolling(ANCHOR).mean()),
                          "y": np.log(v[::-1].rolling(H).mean()[::-1].shift(-1)), "move": lp.shift(-H) - lp})
        f["month"] = c.index.to_period("M").astype(str)
        f = f[still <= 0.1].dropna()
        last = f.groupby("month").tail(1)
        month_end = c.groupby(c.index.to_period("M")).tail(1).index
        rows.append(last[last.index.isin(month_end)].assign(s=s))
    t = pd.concat(rows).reset_index(names="date")
    t[X] = t[X].sub(t.base, axis=0)
    return t


def fit(t: pd.DataFrame) -> dict:
    a, y = np.column_stack([np.ones(len(t)), t[X]]), (t.y - t.base).to_numpy()
    b = np.linalg.lstsq(a, y, rcond=None)[0]
    return {"beta": b.tolist(), "smear": float(np.exp(y - a @ b).mean())}


SITE = {k: risk.HAR["horizons"][str(H)][k] for k in ("beta", "smear")}


def swing(t: pd.DataFrame, m: dict) -> np.ndarray:
    """Forecast standard deviation of the next 21 sessions' move."""
    y = m["beta"][0] + t[X].to_numpy() @ np.array(m["beta"][1:]) + t.base.to_numpy()
    return np.sqrt(np.exp(y) * m["smear"] * H)


def width(t: pd.DataFrame, m: dict) -> float:
    return float(np.quantile(t.move.abs() / swing(t, m), 0.90))


def models(train: pd.DataFrame) -> dict:
    own = fit(train)
    return {"A": (SITE, Z), "B": (SITE, width(train, SITE)), "C": (own, Z), "D": (own, width(train, own))}


def score(t: pd.DataFrame, m: dict, z: float) -> pd.DataFrame:
    half = z * swing(t, m)
    return pd.DataFrame({"month": t.month, "inside": t.move.abs() <= half, "score": 2 * half + 20 * np.maximum(t.move.abs() - half, 0), "half": half}, index=t.index)


def summary(x: pd.DataFrame, a: pd.DataFrame) -> dict:
    diff = (x.score - a.score).groupby(x.month).mean()
    return {"held": round(float(x.inside.mean()), 4), "score": round(float(x.score.mean()), 5), "half_width": round(float(x.half.median()), 4),
            "worst_month": round(float(x.groupby("month").inside.mean().min()), 4), "months": int(len(diff)), "forecasts": len(x),
            "t_against_a": None if x is a else round(float(diff.mean() / (diff.std() / np.sqrt(len(diff)))), 2)}


def main(stage: str) -> None:
    t = table(prices())
    early, late = t[t.month.between(*CHOOSE)], t[t.month.between(*JUDGE)]
    print("stocks", t.s.nunique(), "choosing rows", len(early), "judging rows", len(late))
    if stage == "choose":
        parts = {k: [] for k in "ABCD"}
        for year, test in early.groupby(early.month.str[:4]):
            for k, (m, z) in models(early[early.month.str[:4] != year]).items():
                parts[k].append(score(test, m, z))
        got = {k: pd.concat(p) for k, p in parts.items()}
        res = {k: summary(x, got["A"]) for k, x in got.items()}
        doc = {"stocks": int(early.s.nunique()), "choose_years": CHOOSE, "judge_years": JUDGE, "choose": res, "chosen": min(res, key=lambda k: res[k]["score"]),
               "widths": {k: round(z, 3) for k, (_, z) in models(early).items()}}
    else:
        doc = json.loads(OUT.read_text(encoding="utf-8"))
        if "judge" in doc:
            raise SystemExit("already judged; the rules allow one run")
        got = {k: score(late, m, z) for k, (m, z) in models(early).items()}
        doc["judge"] = {k: summary(x, got["A"]) for k, x in got.items()}
        doc["judge_stocks"] = int(late.s.nunique())
        doc["by_year"] = {k: x.groupby(x.month.str[:4]).inside.mean().round(3).to_dict() for k, x in got.items() if k in ("A", doc["chosen"])}
        c, a = doc["judge"][doc["chosen"]], doc["judge"]["A"]
        doc["passed"] = bool(doc["chosen"] != "A" and 0.87 <= c["held"] <= 0.93 and c["score"] < a["score"] and c["t_against_a"] < -2)
        m, z = models(pd.concat([early, late]))[doc["chosen"]]
        doc["final"] = {**m, "width": round(z, 4)}
    OUT.write_text(json.dumps(doc, indent=1) + "\n", encoding="utf-8")
    print(json.dumps(doc, indent=1))


if __name__ == "__main__":
    main(sys.argv[1])
