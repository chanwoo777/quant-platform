"""Do the stock pages' 90% ranges hold outside large companies? research/PROTOCOL.md, part 7.

    python -m research.small_study
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

from quant.universe import risk
from quant.universe.signals import FIELDS, load

ROOT = Path(__file__).resolve().parents[1]
H = 21


def groups(symbols: list[str]) -> pd.Series:
    doc = json.loads((ROOT / "data" / "site" / "data" / "global.json").read_text(encoding="utf-8"))
    u = pd.DataFrame(doc["rows"], columns=doc["cols"]).drop_duplicates("s").set_index("s")

    def one(s: str) -> str:
        if s not in u.index:
            return "Other markets" if "." in s else "US preferred shares" if "-P" in s else "US, size not recorded"
        r = u.loc[s]
        if r.a == "e":
            return "Funds"
        if r.m != "US":
            return r.m if r.m in ("Korea", "Japan") else "Other markets"
        if "-P" in s:
            return "US preferred shares"
        return "US, size not recorded" if not np.isfinite(r.cap or np.nan) else "US large" if r.cap > 10 else "US middle" if r.cap >= 2 else "US small"
    return pd.Series({s: one(s) for s in symbols})


def main() -> dict:
    store = {f: load(f) for f in FIELDS}
    close, n = store["close"], len(store["close"])
    store = {f: x.reindex(index=close.index, columns=close.columns) for f, x in store.items()}
    v = {}
    a = {f: store[f].to_numpy(dtype=float) for f in ("open", "high", "low", "close")}
    for j, s in enumerate(close.columns):
        x = [a[f][:, j] for f in ("open", "high", "low", "close")]
        ok = np.isfinite(np.stack(x)).all(axis=0) & (np.stack(x) > 0).all(axis=0)
        if ok.sum() > risk.HAR["anchor"]:
            v[s] = pd.Series(risk.daily_variance(*[c[ok] for c in x]), index=close.index[ok])
    group, rows = groups(list(v)), []
    for i in range(n - 1 - H, risk.HAR["anchor"], -5):
        got = risk.forecast_all({f: x.iloc[: i + 1] for f, x in store.items()})["vol"]
        for s, vol in got.items():
            own = v.get(s)
            if own is None:
                continue
            k = own.index.searchsorted(close.index[i], side="right")
            after, before = own.iloc[k: k + H], own.iloc[k - H: k]
            if len(after) < H or len(before) < H or not np.isfinite(before).all():
                continue  # the 21 sessions after the forecast, in the stock's own market days
            p0, p1 = close[s].loc[before.index[-1]], close[s].loc[after.index[-1]]
            rows.append((str(close.index[i])[:10], s, "US penny" if group[s].startswith("US") and "preferred" not in group[s] and p0 < 5 else group[s],
                         vol**2 / 252, after.mean(), before.mean(), np.log(p1 / p0)))
    d = pd.DataFrame(rows, columns=["date", "s", "group", "f", "y", "avg", "move"])
    q = lambda f, y: y / f - np.log(y / f) - 1  # noqa: E731
    d["inside"], d["q"], d["q21"] = (d.move / np.sqrt(d.f * H)).abs() < 1.645, q(d.f, d.y), q(d.avg, d.y)
    out = {"dates": sorted(d.date.unique()), "groups": {}}
    for g, x in [("All", d), *d.groupby("group")]:
        per = x.groupby("s")[["y", "f"]].sum()
        by = x.groupby("date").inside.mean()
        out["groups"][g] = {"stocks": int(x.s.nunique()), "forecasts": len(x), "held_90": round(float(x.inside.mean()), 4), "worst_date": round(float(by.min()), 4),
                            "actual_over_forecast": round(float((per.y / per.f).median()), 3), "qlike": round(float(x.q.mean()), 4), "qlike_21_days": round(float(x.q21.mean()), 4),
                            "qlike_middle": round(float(x.q.median()), 4), "qlike_21_days_middle": round(float(x.q21.median()), 4)}
    return out


if __name__ == "__main__":
    res = main()
    (ROOT / "research" / "small.json").write_text(json.dumps(res, indent=1) + "\n", encoding="utf-8")
    print(res["dates"])
    print(pd.DataFrame(res["groups"]).T.to_string())
