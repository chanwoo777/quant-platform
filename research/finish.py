"""Applies the rules of research/PROTOCOL.md to the finished runs, in order, and writes research/results.json.

    python research/finish.py ohlc.pkl out_dir volatility    # after vol_study --score: choose the forecast, save it for the allocation test
    python research/finish.py ohlc.pkl out_dir results DATE  # after alloc_study --holdout: write results.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from research import alloc_study, vol_study  # noqa: E402

OUT = Path(__file__).with_name("results.json")


def choose_forecast(s: pd.DataFrame) -> tuple[str, str]:
    """(lowest development QLIKE at 21 sessions, the forecast adopted). One that includes Chronos-3 must also beat
    log-HAR alone in the hold-out and in the clean stretch; otherwise the best of the others is used."""
    q = s[s.horizon == 21].pivot(index="model", columns="period", values="qlike")
    best = q["development"].idxmin()
    if "chronos3" not in best or (q.loc[best, ["hold-out", "clean"]] < q.loc["log-HAR", ["hold-out", "clean"]]).all():
        return best, best
    return best, q.loc[[m for m in q.index if "chronos3" not in m], "development"].idxmin()


def final_forecast(out: Path, prices: pd.DataFrame, pick: str, h: int = 21) -> pd.DataFrame:
    """The chosen forecast of daily variance on the study's every-fifth-session grid, corrected for its past bias."""
    v = vol_study.daily_variance(prices.drop(columns="BIL", level=1))
    grid = v.loc["2008-06-01":].index[::5]
    y = vol_study.targets(v)[h].reindex(grid)
    f = [np.log(vol_study.debias(pd.read_pickle(out / f"{'log-HAR' if k == 'HAR' else k}_{h}.pkl").reindex(grid), y, h))
         for k in (pick.split("+") if "+" in pick else [pick])]
    return np.exp(sum(f) / len(f))


def rows(out: Path) -> list[dict]:
    keep = ["cagr", "vol", "sharpe", "max_dd", "worst_month", "turnover"]
    dev, hold = (pd.read_csv(out / f"alloc_{p}.csv", index_col=0)[keep] for p in ("development", "hold-out"))
    return [{"method": m, "dev": dev.loc[m].round(4).to_dict(), "hold": hold.loc[m].round(4).to_dict()} for m in dev.sort_values("sharpe", ascending=False).index]


def main():
    prices, out, step = pd.read_pickle(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
    s = pd.read_csv(out / "vol_scores.csv")
    best, pick = choose_forecast(s)
    if step == "volatility":
        f = final_forecast(out, prices, pick)
        f.to_pickle(out / f"{pick}_21_final.pkl")
        (out / "chosen_vol.txt").write_text(pick)
        print(f"lowest development error: {best}; adopted: {pick}; forecast {f.shape}, first {f[alloc_study.ASSETS].dropna().index[0]:%Y-%m-%d}")
        return
    R = rows(out)
    chosen = R[0]["method"]
    res, cash = pd.read_pickle(out / "alloc_returns.pkl"), pd.read_pickle(out / "alloc_cash.pkl")
    a, b = alloc_study.HOLD
    x = res.loc[a:b]
    gap = {k: [round(float(g), 3) for g in alloc_study.sharpe_gap(x[chosen], x[m], cash)] for k, m in (("equal", "Equal weight"), ("mix", "60/40"))}
    # Why the chosen rule did what it did: what it held, and the year bonds and shares fell together.
    _, _, _, tg = alloc_study.build(prices, final_forecast(out, prices, pick) if "(forecast)" in chosen else None, only=[chosen])
    held = pd.DataFrame(tg[chosen], index=[*alloc_study.ASSETS, alloc_study.CASH]).T.loc[a:b].mean()
    year = {k: round(float((1 + res[m].loc["2022"]).prod() - 1), 4) for k, m in (("model", chosen), ("equal", "Equal weight"), ("mix", "60/40"))}
    c = cash.loc[a:b]
    why = {"bonds": round(float(held[["TLT", "IEF", "LQD", "HYG", "TIP"]].sum()), 4), "bills": round(float(held["BIL"]), 4), "shares": round(float(held[["SPY", "IWM", "EFA", "EEM"]].sum()), 4),
           "cash_cagr": round(float((1 + c).prod() ** (252 / len(c)) - 1), 4), "y2022": year}
    old = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    doc = {"decided": sys.argv[4], "volatility": {
        "chosen": pick, "dev_best": best, "rows": [{k: None if isinstance(v, float) and np.isnan(v) else round(v, 5) if isinstance(v, float) else v for k, v in r.items()} for r in s.to_dict("records")],
        # research/short_history.py: the version every stock page uses, on 60 stocks after 2018
        "site": old.get("volatility", {}).get("site", {"qlike21": 0.2893, "avg21": 0.3724, "coverage": 0.914})},
        "allocation": {"chosen": chosen, "development": list(alloc_study.DEV), "holdout": [a, f"{res.index[-1]:%Y-%m-%d}"], "tried": len(R), "rows": R, "gap": gap, "why": why}}
    OUT.write_text(json.dumps(doc, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(chosen, gap)


if __name__ == "__main__":
    main()
