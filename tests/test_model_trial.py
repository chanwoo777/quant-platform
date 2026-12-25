"""The newer model's live trial (quant/universe/model_trial.py): what is recorded, when, and how it is scored. Offline, made-up prices."""
from __future__ import annotations

import json
from datetime import datetime, timezone

import numpy as np
import pandas as pd
import pytest

from quant.universe import model_trial as trial

SYMBOLS = ["SPY", "TLT", "AAPL", "MSFT"]


class Pipe:
    """Stands in for Chronos-3: a flat path at the series' own average, so the test needs no download."""

    def __init__(self):
        self.seen = []

    def predict_quantiles(self, x, prediction_length, quantile_levels, cross_learning, batch_size):
        import torch

        assert cross_learning is False and quantile_levels == [0.1, 0.5, 0.9]
        self.seen.append(x)
        mid = x.mean(-1, keepdim=True).repeat(1, 1, prediction_length)
        return [torch.stack([m, m, m], -1) for m in mid], None


def prices(n: int = 1000, seed: int = 3) -> pd.DataFrame:
    rng, days, out = np.random.default_rng(seed), pd.bdate_range("2023-01-02", periods=n), {}
    for k, s in enumerate(SYMBOLS):
        close = 100 * np.exp(np.cumsum(rng.normal(0, 0.01 * (k + 1), n)))
        open_ = close * np.exp(rng.normal(0, 0.003, n))
        out[("Open", s)], out[("Close", s)] = open_, close
        out[("High", s)] = np.maximum(open_, close) * 1.004
        out[("Low", s)] = np.minimum(open_, close) * 0.996
    return pd.DataFrame(out, index=days)


@pytest.fixture
def seeded(tmp_path, monkeypatch):
    pytest.importorskip("torch")
    d = prices()
    v = trial.variances(d)
    rows = [{"d": f"{t:%Y-%m-%d}", "raw": {s: {str(h): [float(v[s].loc[:t].iloc[-63:].mean())] * 2 for h in trial.HORIZONS} for s in SYMBOLS}} for t in d.index[700:940:5]]
    seed = tmp_path / "seed.json"
    seed.write_text(json.dumps({"rows": rows}), encoding="utf-8")
    monkeypatch.setattr(trial, "SEED", seed)
    return d, tmp_path / "trial.json"


def test_one_row_a_session_never_remade_and_never_filled_in(seeded):
    d, path = seeded
    trial.run(d.iloc[:950], Pipe(), path)
    first = json.loads(path.read_text(encoding="utf-8"))["rows"]
    changed = d.iloc[:950].copy()
    changed.iloc[-1] *= 1.5
    trial.run(changed, Pipe(), path)                 # the same session again, with different prices
    assert json.loads(path.read_text(encoding="utf-8"))["rows"] == first
    trial.run(d.iloc[:960], Pipe(), path)            # nine sessions were missed
    rows = json.loads(path.read_text(encoding="utf-8"))["rows"]
    assert [r["d"] for r in rows] == [f"{d.index[i]:%Y-%m-%d}" for i in (949, 959)] and rows[0] == first[0]


def test_a_forecast_uses_nothing_after_its_day(seeded):
    d, _ = seeded
    day, late = d.index[949], d.copy()
    late.iloc[950:] *= np.linspace(1, 3, len(d) - 950)[:, None]
    now = datetime(2027, 1, 1, tzinfo=timezone.utc)
    rows = []
    for x in (d, late):
        v = trial.variances(x)
        y = {h: trial.outcomes(v.loc[:day], h) for h in trial.HORIZONS}
        rows.append(trial.tonight(x, v.loc[:day], y, json.loads(trial.SEED.read_text(encoding="utf-8"))["rows"], day, Pipe(), now))
    assert rows[0] == rows[1] and len(rows[0]["f"]) == len(SYMBOLS)


def test_the_bias_correction_uses_settled_forecasts_only():
    days = pd.bdate_range("2026-01-05", periods=60)
    v = pd.DataFrame({"A": np.full(60, 2.0)}, days)
    y = {h: trial.outcomes(v, h) for h in trial.HORIZONS}
    raw = [{"d": f"{t:%Y-%m-%d}", "raw": {"A": {"5": [1.0, 4.0], "21": [1.0, 4.0]}}} for t in days]
    k = trial.bias(raw, y, days)["A"]
    assert k["5"] == pytest.approx([2.0, 0.5]) and k["21"] == pytest.approx([2.0, 0.5])
    assert "21" not in trial.bias(raw[-30:], y, days).get("A", {})  # nine settled at 21 sessions: too few to correct with


def test_score_matches_a_hand_calculation():
    days = pd.bdate_range("2026-01-05", periods=30)
    v = pd.DataFrame({"A": np.full(30, 2.0), "B": np.full(30, 1.0)}, days)
    y = {h: trial.outcomes(v, h) for h in trial.HORIZONS}
    f = {"A": {"5": [2.0, 1.0, 2.0], "21": [2.0, 2.0, 2.0]}, "B": {"5": [1.0, 1.0, 1.0], "21": [1.0, 2.0, 1.0]}}
    s = trial.score([{"d": f"{days[0]:%Y-%m-%d}", "f": f}, {"d": f"{days[27]:%Y-%m-%d}", "f": f}], y)
    assert s["5"]["nights"] == 1 and s["21"]["nights"] == 1       # the second night has not settled
    assert s["5"]["mean"] == {"formula": 0.0, "newer": pytest.approx((2 - np.log(2) - 1) / 2, abs=1e-5), "average": 0.0}
    assert s["5"]["t"] == {"newer": None, "average": None}        # one night says nothing


def test_the_website_gets_yearly_swings_and_no_prices(seeded):
    d, _ = seeded
    data = seeded[1].parent
    path = data / "cache" / "model" / "trial.json"
    path.parent.mkdir(parents=True)
    trial.run(d.iloc[:950], Pipe(), path)
    p = trial.public(data)
    assert set(p["tonight"]) == {"SPY", "TLT"} and p["nights"] == 1 and p["score"]["5"]["nights"] == 0
    for by_h in p["tonight"].values():
        assert all(0 < x < 1 for f in by_h.values() for x in f)
        assert min(by_h["21"][:2]) <= by_h["21"][2] <= max(by_h["21"][:2])
    assert trial.public(data / "nowhere") is None


def test_the_study_assets_and_model_version_are_fixed():
    assert len(trial.FUNDS) == 29 and len(trial.STOCKS) == 60 and len(set(trial.FUNDS + trial.STOCKS)) == 89
    assert len(trial.REVISION) == 40 and trial.NIGHTS == 250
    seed = json.loads(trial.SEED.read_text(encoding="utf-8"))["rows"]
    assert len(seed) == 80 and all(len(r["raw"]) == 89 for r in seed) and max(r["d"] for r in seed) < "2026-12-24"
