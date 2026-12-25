"""The forward record of the published chart signals: what the page showed each night, written down before anyone
could know how it turned out, then scored against the S&P 500.

One row per night, method and stock, for the ten buys a visitor sees first (US-listed, no penny or OTC stocks, the
page's default filters). Rows are only ever added: a night that is already in the file is never written again. Scores
start at the close after the signal was published, because nobody could buy at the close the signal was made from.
"""

from __future__ import annotations

import csv
from pathlib import Path

import numpy as np
import pandas as pd

COLS = ["date", "method", "rank", "symbol", "price", "score"]
PICKS = 10
HORIZONS = (5, 20)
COST = 0.001
MIN_NIGHTS = 20  # nights to have before the page calls the average meaningful


def picks(doc: dict) -> list[dict]:
    rows = []
    for method, m in sorted(doc["methods"].items()):
        shown = [x for x in m["buys"] if x.get("market") == "US" and not x.get("penny") and not x.get("otc")][:PICKS]
        rows += [{"date": doc["as_of"], "method": method, "rank": i + 1, "symbol": x["s"], "price": x["price"], "score": x.get("score")}
                 for i, x in enumerate(shown)]
    return rows


def append(doc: dict, path: Path) -> int:
    """Add tonight's picks; 0 when this date is already logged."""
    old = pd.read_csv(path, dtype={"date": str}) if path.exists() else pd.DataFrame(columns=COLS)
    if not doc.get("as_of") or (old["date"] >= doc["as_of"]).any():
        return 0
    rows = picks(doc)
    new = not path.exists()
    with path.open("a", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, COLS)
        if new:
            w.writeheader()
        w.writerows(rows)
    return len(rows)


def score(path: Path, close: pd.DataFrame, spy: pd.Series) -> dict:
    """Average result per method, bought at the next close and held 5 or 20 sessions, minus the index's."""
    if not path.exists():
        return {"nights": 0, "since": None, "methods": {}}
    log = pd.read_csv(path, dtype={"date": str})
    out: dict = {"nights": int(log["date"].nunique()), "since": log["date"].min(), "min_nights": MIN_NIGHTS, "methods": {}}
    days = spy.index
    for method, g in log.groupby("method"):
        res = {}
        for h in HORIZONS:
            gaps, nights = [], set()
            for r in g.itertuples():
                i = days.searchsorted(pd.Timestamp(r.date), side="right")  # the session after the signal
                if i + h >= len(days) or r.symbol not in close:
                    continue
                a, b = close[r.symbol].get(days[i]), close[r.symbol].get(days[i + h])
                if a is None or b is None or not (np.isfinite(a) and np.isfinite(b)) or a <= 0:
                    continue
                gaps.append((b / a) * (1 - COST) ** 2 - spy.iloc[i + h] / spy.iloc[i])
                nights.add(r.date)
            res[str(h)] = {"picks": len(gaps), "nights": len(nights), "excess": round(float(np.mean(gaps)), 5) if gaps else None,
                           "beat": round(float(np.mean(np.array(gaps) > 0)), 4) if gaps else None}
        out["methods"][method] = res
    return out
