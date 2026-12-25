"""The risk forecast (quant/universe/risk.py), the forward signal log (signal_log.py), the per-method results
(signals.method_results) and the model portfolio (model_portfolio.py, research/alloc_study.py). Offline, made-up prices."""

from __future__ import annotations

import json

import numpy as np
import pandas as pd
import pytest

from quant.universe import model_portfolio, risk, signal_log, signals
from research import alloc_study as study


def walk(n=600, vol=0.01, seed=1, start="2020-01-01"):
    """A random walk with intraday ranges that match its daily volatility."""
    rng = np.random.default_rng(seed)
    steps = rng.normal(0, vol / 20 ** 0.5, (n, 20))
    path = 100 * np.exp(np.cumsum(steps.ravel())).reshape(n, 20)
    o = np.r_[100, path[:-1, -1]]
    idx = pd.bdate_range(start, periods=n)
    return pd.DataFrame({"Open": o, "High": np.maximum(path.max(1), o), "Low": np.minimum(path.min(1), o), "Close": path[:, -1]}, index=idx)


def bars(d):
    return [d[f].to_numpy() for f in ("Open", "High", "Low", "Close")]


# --- forecast ------------------------------------------------------------------------------------------------
def test_daily_variance_by_hand():
    v = risk.daily_variance([100, 101], [102, 103], [99, 100], [101, 102])
    on = np.log(101 / 101) ** 2
    rs = np.log(103 / 101) * np.log(103 / 102) + np.log(100 / 101) * np.log(100 / 102)
    assert np.isnan(v[0]) and v[1] == pytest.approx(on + rs)


@pytest.mark.parametrize("daily", [0.005, 0.01, 0.03])
def test_forecast_recovers_the_volatility_of_a_steady_walk(daily):
    got = np.mean([risk.forecast(*bars(walk(vol=daily, seed=s))) for s in range(12)])
    assert got == pytest.approx(daily * 252 ** 0.5, rel=0.35)


def test_forecast_ignores_price_level_and_needs_a_year():
    d = walk()
    a = risk.forecast(*bars(d))
    assert risk.forecast(*bars(d * 50)) == pytest.approx(a)
    assert risk.forecast(*bars(d.iloc[:200])) is None


def test_forecast_rises_after_a_violent_week():
    d = walk()
    wild = pd.concat([d, walk(n=5, vol=0.06, seed=9, start="2023-01-01") * d["Close"].iloc[-1] / 100])
    assert risk.forecast(*bars(wild)) > 1.3 * risk.forecast(*bars(d))


def test_bands_match_the_site():
    assert [risk.band(v) for v in (0.05, 0.1, 0.25, 0.3, 0.5, None)] == [1, 2, 3, 4, 5, None]
    js = (study.Path(__file__).resolve().parents[1] / "docs" / "assets" / "app.js").read_text(encoding="utf-8")
    assert "RISK_EDGES = [" + ", ".join(f"{b:g}" for b in risk.BANDS) + "]" in js


def test_forecast_all_skips_stocks_that_hardly_trade():
    d, dead = walk(n=300), walk(n=300, seed=2)
    dead.loc[dead.index[-30:], ["Open", "High", "Low", "Close"]] = 5.0
    store = {f.lower(): pd.DataFrame({"AAA": d[f], "DEAD": dead[f]}) for f in ("Open", "High", "Low", "Close")}
    store["volume"] = store["close"] * 0 + 1e6
    assert list(risk.forecast_all(store)["vol"]) == ["AAA"]


# --- the forward log -----------------------------------------------------------------------------------------
def doc(date, syms):
    def row(s, **k):
        return {"s": s, "market": "US", "price": 10.0, "score": 3, **k}

    return {"as_of": date, "methods": {"candles": {"buys": [row("PENY", penny=True), row("OTCX", otc=True), row("KRX", market="Korea"), *[row(s) for s in syms]]}}}


def test_forward_log_is_append_only_and_logs_what_the_page_shows(tmp_path):
    p = tmp_path / "forward.csv"
    assert signal_log.append(doc("2026-01-05", [f"S{i}" for i in range(14)]), p) == 10
    first = p.read_text(encoding="utf-8")
    assert "PENY" not in first and "OTCX" not in first and "KRX" not in first
    assert signal_log.append(doc("2026-01-05", ["ZZZ"]), p) == 0 and p.read_text(encoding="utf-8") == first
    assert signal_log.append(doc("2026-01-02", ["ZZZ"]), p) == 0  # an earlier night can't be filled in later
    assert signal_log.append(doc("2026-01-06", ["S1"]), p) == 1 and p.read_text(encoding="utf-8").startswith(first)


def test_forward_score_starts_at_the_next_close(tmp_path):
    p = tmp_path / "forward.csv"
    signal_log.append(doc("2026-01-05", ["AAA"]), p)
    days = pd.bdate_range("2026-01-05", periods=8)
    close = pd.DataFrame({"AAA": [10, 20, 20, 20, 20, 20, 22, 99]}, index=days, dtype=float)  # the jump to 20 can't be earned
    s = signal_log.score(p, close, pd.Series(100.0, days))
    assert s["methods"]["candles"]["5"]["excess"] == pytest.approx(1.1 * 0.999 ** 2 - 1, abs=1e-5)
    assert s["methods"]["candles"]["20"]["picks"] == 0


# --- what a method earned --------------------------------------------------------------------------------------
def test_method_results_charge_costs_and_compare_the_same_days():
    days = pd.bdate_range("2026-01-01", periods=5)
    spy = pd.Series([100, 101, 102, 103, 104.0], days)
    d = [f"{t:%Y-%m-%d}" for t in days]
    r = signals.method_results([[d[0], d[2], 0.10], [d[1], d[3], -0.05], [d[0], d[4], 0.001]], spy)
    net = [1.10 * 0.999 ** 2 - 1, 0.95 * 0.999 ** 2 - 1, 1.001 * 0.999 ** 2 - 1]
    assert r["trades"] == 3 and r["win"] == pytest.approx(1 / 3, abs=1e-3)
    assert r["mean"] == pytest.approx(np.mean(net), abs=1e-4) and r["median"] == pytest.approx(np.median(net), abs=1e-4)
    assert r["index_mean"] == pytest.approx(np.mean([0.02, 103 / 101 - 1, 0.04]), abs=1e-4)


def test_published_keeps_the_ordinary_us_listings_first_visitors_see():
    rows = [{"s": f"P{i}", "market": "US", "penny": True} for i in range(100)] + [{"s": f"A{i}", "market": "US"} for i in range(50)]
    got = [r["s"] for r in signals.published(rows)]
    assert sum(s.startswith("A") for s in got) == signals.TOP and sum(s.startswith("P") for s in got) == signals.TOP


# --- allocation -------------------------------------------------------------------------------------------------
def cov(sd, rho=0.2):
    sd = np.asarray(sd)
    c = np.full((len(sd), len(sd)), rho) + (1 - rho) * np.eye(len(sd))
    return c * np.outer(sd, sd)


@pytest.mark.parametrize("name", list(study.METHODS))
def test_weights_are_long_only_capped_and_complete(name):
    w = study.METHODS[name](cov([0.02, 0.05, 0.1, 0.15, 0.2, 0.3]))
    assert w.sum() == pytest.approx(1) and (w >= -1e-9).all() and w.max() <= study.CAP + 1e-6


def test_equal_risk_shares_risk_equally():
    c = cov([0.1, 0.12, 0.15, 0.18, 0.2, 0.22])
    w = study.equal_risk(c)
    assert model_portfolio.risk_shares(w, c) == pytest.approx(np.full(6, 1 / 6), abs=1e-6)


def test_minimum_variance_beats_equal_weight():
    c = cov([0.05, 0.1, 0.2, 0.3, 0.3, 0.3])
    w, e = study.min_variance(c), np.full(6, 1 / 6)
    assert w @ c @ w < e @ c @ e


def test_simulation_trades_a_day_late_and_pays_for_it():
    days = pd.bdate_range("2026-01-01", periods=4)
    ret = pd.DataFrame({"A": [0.0, 0.5, 0.1, 0.0], "B": 0.0}, index=days)
    r, traded = study.simulate(pd.DataFrame({"A": [1.0], "B": [0.0]}, index=[days[0]]), ret)
    assert r.tolist() == pytest.approx([0, -study.COST, 0.1, 0])  # the 50% day was before the trade
    assert traded == pytest.approx(1)


def test_model_document_adds_up(monkeypatch):
    names = [*study.ASSETS, study.CASH]
    n = len(pd.bdate_range("2007-01-01", "2020-06-17"))
    d = pd.concat({s: walk(n=n, vol=0.0001 if s == "BIL" else 0.004 + 0.001 * i, seed=i, start="2007-01-01") for i, s in enumerate(names)}, axis=1).swaplevel(axis=1).sort_index(axis=1)
    chosen = "Equal risk (trailing)"
    rules = {"decided": "2020-06-01", "allocation": {"chosen": chosen, "development": ["2008-07-01", "2017-12-31"]}}
    m = model_portfolio.document(d, rules)
    assert set(m["portfolios"]) == {"model", "equal", "mix"} and m["portfolios"]["model"]["method"] == chosen
    for p in m["portfolios"].values():
        assert sum(f[0] for f in p["funds"].values()) + p["cash"] == pytest.approx(1, abs=1e-3)
        assert sum(f[2] for f in p["funds"].values()) == pytest.approx(1, abs=1e-3) and 0 < p["vol"] < 1
    assert {s: f[0] for s, f in m["portfolios"]["mix"]["funds"].items()} == {"SPY": 0.6, "IEF": 0.4}
    assert m["decided"] == "2020-05-29" and m["as_of"] == "2020-06-17"  # June isn't over
    assert m["since_choice"]["sessions"] == 12 and len(m["growth"]["dates"]) == len(m["growth"]["model"]) == 144
    json.dumps(m)


def test_market_falls_run_from_the_high_to_the_lowest_close_before_a_new_high():
    days = pd.bdate_range("2020-01-01", periods=9)
    close = pd.Series([100, 110, 90, 95, 80, 111, 105, 120, 100.0], index=days)  # -27% with a bounce inside, -5%, then -17% still open
    half = pd.DataFrame({"mix": close.pct_change().fillna(0) / 2})
    first, second = model_portfolio.market_falls(close, half)
    assert (first["from"], first["to"], first["recovered"]) == tuple(f"{days[i]:%Y-%m-%d}" for i in (1, 4, 5))
    assert first["market"] == pytest.approx(80 / 110 - 1, abs=1e-4)
    assert first["mix"] == pytest.approx((1 - 20 / 220) * (1 + 5 / 180) * (1 - 15 / 190) - 1, abs=1e-4)
    assert second["recovered"] is None and second["market"] == pytest.approx(100 / 120 - 1, abs=1e-4)


def test_a_half_downloaded_day_is_dropped():
    d = pd.concat({s: walk(n=30, start="2026-01-01") for s in ("AA", "BB")}, axis=1).swaplevel(axis=1).sort_index(axis=1)
    d.loc[d.index[-1], ("Close", "BB")] = np.nan
    from datetime import datetime, timezone
    assert model_portfolio.final_rows(d, datetime(2026, 6, 1, tzinfo=timezone.utc)).index[-1] == d.index[-2]


def test_earnings_dates_use_the_listings_own_day_and_mark_estimates():
    from quant.universe.sources import earnings_date

    korea = {"earningsTimestampStart": 1801173600, "gmtOffSetMilliseconds": 32400000, "isEarningsDateEstimate": True}  # 28 Jan 2027 22:00 UTC
    assert earnings_date(korea, now=1.8e9) == "2027-01-29e"
    assert earnings_date({**korea, "isEarningsDateEstimate": False}, now=1.8e9) == "2027-01-29"
    assert earnings_date(korea, now=1.9e9) is None and earnings_date({}) is None


def test_reporting_soon_lists_the_largest_companies_in_date_order():
    from quant.web.export import SCREENER_COLS, reporting_soon

    def row(s, cap, er):
        r = dict.fromkeys(SCREENER_COLS)
        r.update(s=s, n=s, cap=cap, er=er)
        return list(r.values())

    rows = [row("A", 5, "2027-01-08"), row("B", 9, "2027-01-05e"), row("C", 1, "2027-01-04"), row("D", 99, "2027-03-01"), row("E", 50, None)]
    assert [r["s"] for r in reporting_soon(rows, n=2, today="2026-12-28")] == ["B", "A"]


def test_the_studys_rule_drops_a_newer_model_that_fails_a_later_period():
    from research.finish import choose_forecast

    def scores(**q):
        return pd.DataFrame([{"horizon": 21, "period": p, "model": m, "qlike": x} for m, v in q.items() for p, x in zip(("development", "hold-out", "clean"), v)])

    old = {"log-HAR": (0.30, 0.30, 0.30), "avg21": (0.40, 0.29, 0.29)}
    assert choose_forecast(scores(**old, **{"HAR+chronos3": (0.29, 0.29, 0.29)})) == ("HAR+chronos3", "HAR+chronos3")
    assert choose_forecast(scores(**old, **{"HAR+chronos3": (0.29, 0.29, 0.31)})) == ("HAR+chronos3", "log-HAR")
    assert choose_forecast(scores(**old, chronos3=(0.31, 0.20, 0.20))) == ("log-HAR", "log-HAR")


def test_small_stocks_are_listed_with_their_last_price_and_risk():
    from quant.universe.signals import small_listings

    days = pd.bdate_range("2026-12-01", periods=8)
    close = pd.DataFrame({"AAA": np.arange(8) + 1.0, "GONE": [5.0] * 2 + [np.nan] * 6, "PINK": [0.01234567] * 7 + [np.nan], "7203.T": 9.0, "NOVOL": 3.0}, index=days)
    names = pd.DataFrame({"symbol": ["AAA", "GONE", "PINK", "7203.T", "NOVOL"], "name": ["A Co", "Gone", None, "Toyota", "No"], "venue": ["Nasdaq", "NYSE", "OTC", "JPX", "NYSE"],
                          "market": ["US", "US", "US", "Japan", "US"]})
    doc = small_listings(names, close, {"as_of": "2026-12-10", "vol": {"AAA": 0.4, "GONE": 0.5, "PINK": 1.2, "7203.T": 0.2}})
    assert doc == {"as_of": "2026-12-10", "s": {"AAA": ["A Co", 8.0, 0.4, 0], "PINK": ["", 0.0123457, 1.2, 1]}}
