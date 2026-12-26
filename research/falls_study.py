"""What past market falls did to every listing, and which stand-in suits one that did not exist. research/PROTOCOL.md, part 9.

    python -m research.falls_study fetch      # adjusted closes at the falls' first and last days (resumes where it stopped)
    python -m research.falls_study choose
    python -m research.falls_study judge      # once
    python -m research.falls_study build      # quant/universe/past_falls.json for the site
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / "data" / "cache" / "falls"
OUT = ROOT / "research" / "falls.json"
FALLS = [("2008-08-11", "2009-03-09"), ("2011-04-29", "2011-10-03"), ("2018-09-20", "2018-12-24"), ("2020-02-19", "2020-03-23"), ("2022-01-03", "2022-10-12"), ("2025-02-19", "2025-04-08")]
CHOOSE, JUDGE = [0, 1, 2], [3, 4, 5]
CURRENCIES = ["KRW", "EUR", "JPY", "GBP", "CNY", "HKD", "INR", "TWD", "AUD", "CAD", "CHF", "SEK", "NOK", "DKK"]
STALE, MAX_UP, MIN_PEERS = 7, 3.0, 5


def universe() -> pd.DataFrame:
    doc = json.loads((ROOT / "data" / "site" / "data" / "global.json").read_text(encoding="utf-8"))
    return pd.DataFrame(doc["rows"], columns=doc["cols"]).drop_duplicates("s").set_index("s")


def at_dates(close: pd.DataFrame) -> pd.DataFrame:
    """The last close on or before each fall's first and last day, no older than STALE days: rows symbols, columns '0a', '0b', ..."""
    out = {}
    for i, days in enumerate(FALLS):
        for tag, day in zip("ab", days):
            t = pd.Timestamp(day)
            w = close.loc[(close.index <= t) & (close.index >= t - pd.Timedelta(days=STALE))]
            out[f"{i}{tag}"] = w.ffill().iloc[-1] if len(w) else pd.Series(np.nan, index=close.columns)
    return pd.DataFrame(out)


def fetch(batch: int = 60) -> None:
    import yfinance as yf

    CACHE.mkdir(parents=True, exist_ok=True)
    symbols = [*universe().index, *(f"{c}=X" for c in CURRENCIES)]
    for i in range(0, len(symbols), batch):
        path = CACHE / f"{i:06d}.parquet"
        if path.exists():
            continue
        some = symbols[i:i + batch]
        for attempt in range(3):
            d = yf.download(some, start="2008-07-25", interval="1d", auto_adjust=True, actions=False, progress=False, threads=6, timeout=40)
            close = d["Close"] if d is not None and len(d) else pd.DataFrame()
            if len(close) and close.notna().any().mean() > 0.5:
                break
            time.sleep(60 * (attempt + 1))
        else:
            raise SystemExit(f"Yahoo stopped answering at {i}; run again later")
        close.index = pd.DatetimeIndex(close.index).tz_localize(None).normalize()
        at_dates(close.reindex(columns=some)).to_parquet(path)
        print(i, int(close.notna().any().sum()), "of", len(some), flush=True)
        time.sleep(1)


def moves() -> pd.DataFrame:
    p = pd.concat([pd.read_parquet(f) for f in sorted(CACHE.glob("*.parquet"))])
    p = p.where(p > 0)
    r = pd.DataFrame({i: p[f"{i}b"] / p[f"{i}a"] - 1 for i in range(len(FALLS))})
    return r.where(r <= MAX_UP)


def betas(names) -> pd.Series:
    from quant.universe.together import returns

    r = returns(pd.read_parquet(ROOT / "data" / "universe" / "close.parquet")).iloc[-250:].rolling(5).sum().iloc[4:]
    spy = r["SPY"] - r["SPY"].mean()
    return ((r.sub(r.mean())).mul(spy, axis=0).sum(min_count=200) / (spy**2).sum()).reindex(names)


def group(u: pd.DataFrame) -> pd.Series:
    return u.a + "|" + u.m + "|" + u.sec.fillna("")


def stand_ins(r: pd.DataFrame, u: pd.DataFrame, b: pd.Series) -> dict[str, pd.DataFrame]:
    g = group(u)
    peers = {}
    for i in r:
        x = r[i].reindex(u.index)
        got = pd.Series(np.nan, index=u.index)
        for _, idx in g.groupby(g).groups.items():
            v = x[idx].dropna()
            for s in idx:
                rest = v.drop(s) if s in v.index else v
                if len(rest) >= MIN_PEERS:
                    got[s] = rest.median()
        peers[i] = got
    peers = pd.DataFrame(peers)
    spy = r.loc["SPY"]
    beta = pd.DataFrame({i: (b * spy[i]).clip(lower=-0.99) for i in r}).reindex(u.index)
    return {"SPY": pd.DataFrame({i: spy[i] for i in r}, index=u.index), "peers": peers, "beta": beta, "half": (peers + beta) / 2}


def score(which: list[int]) -> dict:
    u = universe()
    r = moves()
    est, real = stand_ins(r, u, betas(u.index)), r.reindex(u.index)
    ready = pd.concat([e[which].notna() for e in est.values()], keys=est).groupby(level=1).all().reindex(u.index)
    out = {}
    for k, e in est.items():
        err = (e[which] - real[which]).abs().where(ready)
        per = {kind: err[u.a == a].median() for a, kind in (("s", "stocks"), ("e", "funds"))}
        out[k] = {"error": round(float(np.mean([x.mean() for x in per.values()])), 4), **{kind: {FALLS[i][0]: round(float(x[i]), 4) for i in which} for kind, x in per.items()}}
    out["listings"] = {FALLS[i][0]: int((real[i].notna() & ready[i]).sum()) for i in which}
    return out


FED = {"KRW": "DEXKOUS", "HKD": "DEXHKUS", "INR": "DEXINUS", "TWD": "DEXTAUS", "SEK": "DEXSDUS", "NOK": "DEXNOUS", "JPY": "DEXJPUS", "CNY": "DEXCHUS", "CAD": "DEXCAUS", "CHF": "DEXSZUS", "DKK": "DEXDNUS"}
WRONG = {("2181.T", 0), ("HKLD.L", 1)}  # a share price a hundredfold or more out on one of the two days: an unadjusted split in the source


def fed_moves(code: str) -> list[float]:
    """A currency's return against the dollar in each fall, from the Federal Reserve's H.10 release (FRED, units per dollar, no key)."""
    d = pd.read_csv(f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={code}&cosd=2008-08-01&coed=2025-04-10", index_col=0, parse_dates=True)
    x = pd.to_numeric(d[code], errors="coerce").dropna()
    return [float(x.loc[:a].iloc[-1] / x.loc[:b].iloc[-1] - 1) for a, b in FALLS]


def build() -> None:
    """quant/universe/past_falls.json: every listing's return in each fall in thousandths, estimates marked in the first number (bit i for fall i)."""
    u, r = universe(), moves()
    for s, i in WRONG:
        r.loc[s, i] = np.nan
    yahoo = {c: [1 / (1 + r.loc[f"{c}=X", i]) - 1 for i in r] for c in CURRENCIES}
    fx, gaps = {}, {}
    for c, own in yahoo.items():
        fed = fed_moves(FED[c]) if c in FED else own
        gaps[c] = max(abs(x - y) for x, y in zip(own, fed) if np.isfinite(x))
        fx[c] = [round(10000 * (x if np.isfinite(x) else y)) for x, y in zip(own, fed)]
    print("largest gap between Yahoo and the Federal Reserve:", {c: round(g, 4) for c, g in gaps.items() if c in FED}, fx["KRW"])
    r = r.reindex(u.index)
    est = stand_ins(r, u, pd.Series(np.nan, index=u.index))["peers"]
    out = {}
    for s in u.index:
        row = [r.at[s, i] if np.isfinite(r.at[s, i]) else est.at[s, i] for i in r]
        mask = sum(1 << i for i in r if not np.isfinite(r.at[s, i]) and np.isfinite(est.at[s, i]))
        if any(np.isfinite(x) for x in row):
            out[s] = [mask, *(None if not np.isfinite(x) else round(1000 * x) for x in row)]
    judged = json.loads(OUT.read_text(encoding="utf-8"))
    doc = {"built": f"{pd.Timestamp.now():%Y-%m-%d}", "falls": FALLS, "error": judged["judge"][judged["chosen"]]["error"], "fx": fx, "s": out}
    path = ROOT / "quant" / "universe" / "past_falls.json"
    path.write_text(json.dumps(doc, separators=(",", ":"), ensure_ascii=False) + "\n", encoding="utf-8")
    print(len(out), "listings", path.stat().st_size // 1024, "KB; estimated:", {i: sum(x[0] >> i & 1 for x in out.values()) for i in r}, "blank:", {i: sum(x[i + 1] is None for x in out.values()) for i in r})


def main(stage: str) -> None:
    if stage == "fetch":
        return fetch()
    if stage == "build":
        return build()
    if stage == "choose":
        res = score(CHOOSE)
        doc = {"choose": res, "chosen": min(("peers", "beta", "half"), key=lambda k: res[k]["error"])}
    else:
        doc = json.loads(OUT.read_text(encoding="utf-8"))
        if "judge" in doc:
            raise SystemExit("already judged; the rules allow one run")
        doc["judge"] = score(JUDGE)
        doc["passed"] = doc["judge"][doc["chosen"]]["error"] < doc["judge"]["SPY"]["error"]
    OUT.write_text(json.dumps(doc, indent=1) + "\n", encoding="utf-8")
    print(json.dumps(doc, indent=1))


if __name__ == "__main__":
    main(sys.argv[1])
