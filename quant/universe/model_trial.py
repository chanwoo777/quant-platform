"""The newer model on trial (research/PROTOCOL.md, part 4): each night the site's risk formula, Chronos-3 mini and their
average forecast the next 5 and 21 sessions for the study's 89 funds and stocks, and earlier forecasts are scored.

    python -m quant.universe.model_trial          tonight's forecasts and the score so far
    python -m quant.universe.model_trial --seed ohlc.pkl study_dir   once: the study's last forecasts, for bias correction

Forecasts are stored the night they are made, in the working data (data/cache/model/trial.json), and never changed.
Nothing here feeds the stock pages: the formula stays until the protocol's one decision date.
"""
from __future__ import annotations

import json
import logging
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

from quant.universe import risk
from quant.universe.model_portfolio import FIELDS, folder

log = logging.getLogger(__name__)

FUNDS = "SPY QQQ IWM MDY EFA EEM VGK EWJ EWY VNQ TLT IEF SHY LQD HYG TIP GLD SLV DBC USO XLK XLF XLE XLV XLU XLI XLP XLY XLB".split()
STOCKS = ("AAPL MSFT AMZN GOOGL NVDA JPM BAC WFC C GS XOM CVX COP JNJ PFE MRK LLY ABT UNH PG KO PEP WMT COST HD LOW MCD NKE DIS CMCSA T VZ INTC CSCO "
          "ORCL IBM QCOM TXN ADBE CRM BA CAT DE GE HON UPS LMT MMM F GM SO DUK NEE AMT SPG FCX NEM LIN AMD NFLX").split()
SHOWN = ("SPY", "IWM", "EFA", "EEM", "VNQ", "TLT", "IEF", "LQD", "HYG", "TIP", "GLD", "DBC")
MODELS = ("formula", "newer", "average")
HORIZONS = (5, 21)
MODEL, REVISION = "amazon/chronos-3-mini", "beab35ff4ac40b6a0c1c814cc2911c87af64cc2f"  # one fixed version for the whole trial
CONTEXT = 512
BIAS_WINDOW, BIAS_MIN = 300, 12
NIGHTS = 250  # settled 5-session forecasts before the one decision
SEED = Path(__file__).with_name("trial_seed.json")


def variances(d: pd.DataFrame, symbols=None) -> pd.DataFrame:
    """Daily variance per symbol, on days with a whole candle."""
    out = {}
    for s in symbols or dict.fromkeys(d.columns.get_level_values(1)):
        x = d.xs(s, axis=1, level=1)[list(FIELDS)].dropna()
        out[s] = pd.Series(risk.daily_variance(*(x[f].to_numpy() for f in FIELDS)), x.index).iloc[1:]
    return pd.DataFrame(out)


def formula(d: pd.DataFrame, day: pd.Timestamp) -> dict[str, dict[int, float]]:
    """The site's forecast as a daily variance, from candles up to `day`."""
    out = {}
    for s in dict.fromkeys(d.columns.get_level_values(1)):
        x = d.xs(s, axis=1, level=1)[list(FIELDS)].loc[:day].dropna()
        vol = {h: risk.forecast(*(x[f].to_numpy() for f in FIELDS), horizon=h) for h in HORIZONS}
        if all(vol.values()):
            out[s] = {h: v ** 2 / 252 for h, v in vol.items()}
    return out


def newer(v: pd.DataFrame, day: pd.Timestamp, pipe=None) -> dict[str, dict[int, float]]:
    """Chronos-3 on log variance, one series at a time (nothing shared across series): the mean of the path."""
    import torch

    if pipe is None:
        from chronos import Chronos3Pipeline

        pipe = Chronos3Pipeline.from_pretrained(MODEL, revision=REVISION, device_map="cpu")
    series = {s: np.log(v[s].loc[:day].dropna().to_numpy(dtype="float32"))[-CONTEXT:] for s in v}
    names = [s for s, x in series.items() if len(x) == CONTEXT and np.isfinite(x).all()]
    if not names:
        return {}
    q, _ = pipe.predict_quantiles(torch.from_numpy(np.stack([series[s] for s in names]))[:, None, :], prediction_length=max(HORIZONS),
                                  quantile_levels=[0.1, 0.5, 0.9], cross_learning=False, batch_size=len(names))
    q = torch.stack(q).squeeze(1).numpy()
    path = np.exp(q[..., 1] + 0.5 * ((q[..., 2] - q[..., 0]) / 2.563) ** 2)  # log-normal mean from the 10-90% range
    return {s: {h: float(path[i, :h].mean()) for h in HORIZONS} for i, s in enumerate(names)}


def outcomes(v: pd.DataFrame, h: int) -> pd.DataFrame:
    """Average variance of the next h sessions, dated by the day before them."""
    return v.rolling(h).mean().shift(-h)


def bias(raw: list[dict], y: dict[int, pd.DataFrame], days: pd.DatetimeIndex) -> dict[str, dict[str, list[float]]]:
    """{symbol: {horizon: [formula factor, newer factor]}}: average of actual over forecast, settled ones only."""
    start, got = days[-min(BIAS_WINDOW, len(days))], {}
    for row in raw:
        t = pd.Timestamp(row["d"])
        if t < start or t not in days:
            continue
        for s, by_h in row["raw"].items():
            for h, pair in by_h.items():
                actual = y[int(h)].at[t, s] if s in y[int(h)] else np.nan
                if np.isfinite(actual):
                    got.setdefault((s, h), []).append([min(actual / f, 20.0) for f in pair])
    out: dict = {}
    for (s, h), ratios in got.items():
        if len(ratios) >= BIAS_MIN:
            out.setdefault(s, {})[h] = [float(x) for x in np.mean(ratios, axis=0)]
    return out


def qlike(f: float, y: float) -> float:
    return y / f - np.log(y / f) - 1


def t_stat(x: np.ndarray, lags: int) -> float | None:
    """Diebold-Mariano t of a mean loss difference, Newey-West."""
    n = len(x)
    if n < max(30, 2 * lags):
        return None
    e = x - x.mean()
    s = e @ e / n + 2 * sum((1 - k / (lags + 1)) * (e[k:] @ e[:-k]) / n for k in range(1, lags + 1))
    return float(x.mean() / np.sqrt(s / n)) if s > 0 else None


def score(rows: list[dict], y: dict[int, pd.DataFrame]) -> dict:
    out = {}
    for h in HORIZONS:
        dates, losses = [], []
        for row in rows:
            t = pd.Timestamp(row["d"])
            if t not in y[h].index:
                continue
            got = [[qlike(f, y[h].at[t, s]) for f in by_h[str(h)]] for s, by_h in row["f"].items() if s in y[h] and np.isfinite(y[h].at[t, s])]
            if got:
                dates.append(row["d"])
                losses.append(np.mean(got, axis=0))
        L = np.array(losses).reshape(-1, len(MODELS))
        out[str(h)] = {"nights": len(L), "dates": dates, "loss": {m: [round(float(x), 5) for x in L[:, i]] for i, m in enumerate(MODELS)},
                       "mean": {m: round(float(L[:, i].mean()), 5) if len(L) else None for i, m in enumerate(MODELS)},
                       "t": {m: t_stat(L[:, i] - L[:, 0], h) for i, m in enumerate(MODELS) if i}}
    return out


def tonight(d: pd.DataFrame, v: pd.DataFrame, y: dict, past: list[dict], day: pd.Timestamp, pipe=None, now: datetime | None = None) -> dict:
    """One night's row: raw forecasts, and the corrected ones that will be scored."""
    a, b = formula(d, day), newer(v, day, pipe)
    k = bias(past, y, v.index)
    raw = {s: {str(h): [a[s][h], b[s][h]] for h in HORIZONS} for s in a if s in b}
    f = {}
    for s, by_h in raw.items():
        if s in k and all(h in k[s] for h in by_h):
            fixed = {h: [x * z for x, z in zip(pair, k[s][h])] for h, pair in by_h.items()}
            f[s] = {h: [float(f"{x:.5g}") for x in (*p, np.sqrt(p[0] * p[1]))] for h, p in fixed.items()}
    return {"d": f"{day:%Y-%m-%d}", "made_at": (now or datetime.now(timezone.utc)).isoformat(timespec="seconds"),
            "raw": {s: {h: [float(f"{x:.5g}") for x in p] for h, p in by_h.items()} for s, by_h in raw.items()}, "f": f}


def candles(symbols: list[str]) -> pd.DataFrame:
    from quant.universe.model_portfolio import fetch
    from quant.universe.signals import final_date

    start = f"{datetime.now(timezone.utc).year - 4}-01-01"
    d = fetch(symbols, batch=12, start=start, missing_ok=len(symbols) // 10)
    d = d.loc[d.index <= final_date("US", datetime.now(timezone.utc))]
    whole = d["Close"].notna().mean(axis=1) >= 0.9
    return d.loc[: whole[whole].index[-1]]


def run(d: pd.DataFrame | None = None, pipe=None, path: Path | None = None) -> dict:
    path = path or folder() / "trial.json"
    rows = json.loads(path.read_text(encoding="utf-8"))["rows"] if path.exists() else []
    d = candles([*FUNDS, *STOCKS]) if d is None else d
    v, day = variances(d), d.index[-1]
    y = {h: outcomes(v, h) for h in HORIZONS}
    if not rows or rows[-1]["d"] < f"{day:%Y-%m-%d}":  # one row a session, made once, never remade
        seed = json.loads(SEED.read_text(encoding="utf-8"))["rows"] if SEED.exists() else []
        row = tonight(d, v, y, [*seed, *rows], day, pipe)
        if len(row["f"]) >= 0.8 * d["Close"].shape[1]:
            rows.append(row)
        else:
            log.warning("model trial: only %d of %d assets had both forecasts, so nothing was recorded", len(row["f"]), d["Close"].shape[1])
    tmp = path.with_suffix(".new")
    tmp.write_text(json.dumps({"rows": rows}, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    tmp.replace(path)
    s = score(rows, y)
    path.with_name("trial_score.json").write_text(json.dumps(s, allow_nan=False), encoding="utf-8")
    log.info("model trial: %d nights recorded, %d settled at 5 sessions, %d at 21", len(rows), s["5"]["nights"], s["21"]["nights"])
    return {"rows": rows, "score": s}


def public(data_dir: Path) -> dict | None:
    """What the website shows: the last night's forecasts as yearly swings, and the score so far."""
    path = data_dir / "cache" / "model" / "trial.json"
    summary = path.with_name("trial_score.json")
    if not path.exists() or not summary.exists():
        return None
    rows = json.loads(path.read_text(encoding="utf-8"))["rows"]
    if not rows:
        return None
    last = rows[-1]
    return {"as_of": last["d"], "made_at": last["made_at"], "started": rows[0]["d"], "nights": len(rows), "need": NIGHTS, "model": MODEL, "revision": REVISION,
            "assets": len(last["f"]), "tonight": {s: {h: [round(float(np.sqrt(x * 252)), 4) for x in f] for h, f in last["f"][s].items()} for s in SHOWN if s in last["f"]},
            "score": json.loads(summary.read_text(encoding="utf-8"))}


def seed(ohlc: str, study: str, keep: int = 80) -> None:
    """The study's last forecasts, both models uncorrected, on its every-fifth-session dates."""
    d = pd.read_pickle(ohlc)
    d = d.loc[:, d.columns.get_level_values(1).isin([*FUNDS, *STOCKS])]
    new = {h: pd.read_pickle(Path(study) / f"chronos3_{h}.pkl").dropna(how="all").iloc[-keep:] for h in HORIZONS}
    rows = []
    for t in new[5].index:
        a = formula(d, t)
        rows.append({"d": f"{t:%Y-%m-%d}", "raw": {s: {str(h): [float(f"{a[s][h]:.4g}"), float(f"{new[h].at[t, s]:.4g}")] for h in HORIZONS}
                                                  for s in a if all(np.isfinite(new[h].at[t, s]) for h in HORIZONS)}})
    SEED.write_text(json.dumps({"note": "Study forecasts (daily variance), for bias correction only; never scored.", "rows": rows}, separators=(",", ":")) + "\n", encoding="utf-8")
    print(len(rows), "dates", rows[0]["d"], rows[-1]["d"], len(rows[-1]["raw"]), "assets", SEED.stat().st_size, "bytes")


def main() -> None:
    if "--seed" in sys.argv:
        i = sys.argv.index("--seed")
        return seed(sys.argv[i + 1], sys.argv[i + 2])
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")
    run()


if __name__ == "__main__":
    main()
