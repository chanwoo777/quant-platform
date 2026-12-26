"""Exchange rates as assets, and what past falls did to each listing (research/PROTOCOL.md, parts 8 to 10)."""

import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from quant.universe import currencies as cu
from quant.universe import together

ROOT = Path(__file__).resolve().parents[1]


def rates(n=300, seed=2):
    rng = np.random.default_rng(seed)
    return pd.DataFrame({c: np.exp(np.cumsum(rng.normal(0, 0.005, n))) for c in cu.CURRENCIES}, index=pd.bdate_range("2025-01-01", periods=n))


def test_rates_become_dollars_per_unit_and_bad_ticks_go():
    raw = pd.DataFrame({"KRW": [1300.0, 1310, 13.1, 1305, 1300, 0]}, index=pd.bdate_range("2026-01-05", periods=6))
    got = cu.clean(raw)["KRW"]
    assert got.iloc[0] == pytest.approx(1 / 1300) and np.isnan(got.iloc[2]) and np.isnan(got.iloc[5]) and got.notna().sum() == 4


def test_a_currency_that_does_not_answer_keeps_its_history(tmp_path, monkeypatch):
    path, old = tmp_path / "fx.parquet", rates()
    old.to_parquet(path)
    new = old.iloc[-5:].copy()
    new["KRW"] = np.nan
    monkeypatch.setattr(cu, "fetch", lambda start: new)
    got = cu.update(path, "2025-01-01")
    assert got["KRW"].notna().all() and len(got) == len(old)
    path.unlink()
    with pytest.raises(RuntimeError, match="KRW"):
        cu.update(path, "2025-01-01")


def test_currencies_join_the_tracker_file_without_changing_the_factors():
    rng = np.random.default_rng(1)
    days = pd.bdate_range("2025-01-01", periods=300)
    close = pd.DataFrame({f"S{i}": 50 * np.exp(np.cumsum(rng.normal(0, 0.01, 300))) for i in range(30)}, index=days)
    fx = rates()
    fx["HKD"] = np.where(np.arange(300) % 5 == 0, 0.128, 0.1281)  # a managed currency that rarely moves
    plain, doc = together.document(close), together.document(close, fx)
    assert set(doc["fx"]) == set(cu.CURRENCIES) and "$KRW" in doc["s"].split() and "$HKD" in doc["s"].split()
    assert plain["fx"] == {} and "$" not in plain["s"]
    a = together.loadings(together.returns(close).iloc[-together.WINDOW:], 10, 5)
    r = together.returns(close).iloc[-together.WINDOW:]
    b = together.loadings(pd.concat([r, cu.returns(fx, r.index).fillna(0).add_prefix("$")], axis=1), 10, 5)
    assert np.allclose((a @ a.T).to_numpy(), (b.loc[a.index] @ b.loc[a.index].T).to_numpy())
    want = cu.returns(fx, r.index).fillna(0)["KRW"].iloc[-21:].rolling(5).sum().iloc[4:].std() * np.sqrt(252 / 5)
    assert doc["fx"]["KRW"] == pytest.approx(want, abs=1e-4)


def test_the_past_falls_file_is_complete_and_believable():
    d = json.loads((ROOT / "quant" / "universe" / "past_falls.json").read_text(encoding="utf-8"))
    n = len(d["falls"])
    assert n == 6 and all(len(v) == n for v in d["fx"].values()) and set(d["fx"]) == set(cu.CURRENCIES)
    assert all(len(x) == n + 1 and 0 <= x[0] < 2**n and all(v is None or -1000 <= v <= 3000 for v in x[1:]) for x in d["s"].values())
    spy = d["s"]["SPY"]
    assert spy[0] == 0 and spy[1] == pytest.approx(-472, abs=8) and spy[4] == pytest.approx(-337, abs=8)  # the same falls as on the Portfolio lab page
    assert d["fx"]["KRW"][0] < -2500  # the won lost over a quarter of its value against the dollar in 2008-09
    assert 0 < d["error"] < 0.3


def test_nothing_is_said_about_the_authors_shares_until_they_state_it(tmp_path):
    from quant.web import export

    export.export_owner(tmp_path)
    got, src = json.loads((tmp_path / "owner.json").read_text()), json.loads((ROOT / "quant" / "web" / "owner.json").read_text())
    assert got["stated"] == src["stated"] and (got["stated"] or got["symbols"] == [])
