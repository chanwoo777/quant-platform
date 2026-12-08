"""The nightly market-wide signal scan (quant/universe/signals.py): the SEC list brings in every US stock with a
ticker (OTC and no-exchange ones too), the price store keeps OHLCV, the Node engine is the site's own, and the
ranking puts the strongest current buys first. Offline: prices are made up, the engine runs under Node.js."""

from __future__ import annotations

import pandas as pd
import pytest

from quant.universe import signals
from tests.test_research_js import NODE
from tests.test_signals_js import decline, flat


def test_sec_list_keeps_every_us_ticker_with_its_venue():
    doc = {"fields": ["cik", "name", "ticker", "exchange"], "data": [
        [1, "Apple Inc.", "AAPL", "Nasdaq"], [2, "Berkshire", "BRK.B", "NYSE"], [3, "Tiny Co", "TINY", "OTC"],
        [4, "Shell Co", "SHLL", None], [5, "Bad", "BAD$X", "NYSE"], [6, "Apple again", "AAPL", "Nasdaq"]]}
    df = signals.parse_sec_tickers(doc)
    assert df["symbol"].tolist() == ["AAPL", "BRK-B", "TINY", "SHLL"]
    assert df.set_index("symbol")["venue"].to_dict() == {"AAPL": "Nasdaq", "BRK-B": "NYSE", "TINY": "OTC", "SHLL": "no exchange"}


@pytest.fixture
def store_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(signals, "store_dir", lambda: tmp_path)
    return tmp_path


def frame(bars, start="2025-01-01"):
    idx = pd.bdate_range(start, periods=len(bars))
    return {f: pd.Series([b[k] if k < len(b) else 1000.0 for b in bars], index=idx) for k, f in enumerate(signals.FIELDS)}


def store_of(**stocks):
    return {f: pd.DataFrame({s: frame(b)[f] for s, b in stocks.items()}) for f in signals.FIELDS}


def test_update_fetches_new_symbols_in_full_and_known_ones_briefly(store_dir):
    calls = []

    def fetch(syms, period):
        calls.append((sorted(syms), period))
        return store_of(**{s: flat(150) for s in syms})

    signals.update(["AAA", "BBB"], fetch=fetch)
    signals.update(["AAA", "CCC"], fetch=fetch)  # BBB was delisted
    assert calls == [(["AAA", "BBB"], "15mo"), (["AAA"], "5d"), (["CCC"], "15mo")]
    assert sorted(signals.load("close").columns) == ["AAA", "CCC"] and len(signals.load("open")) == 150


BUY = flat(150) + decline(10, 99) + [(90.0, 90.2, 88.6, 88.8), (88.5, 91.4, 88.3, 91.0, 3000.0), (91.1, 93.0, 90.9, 92.8)]


@pytest.mark.skipif(NODE is None, reason="needs Node.js")
def test_scan_ranks_current_buys_and_flags_penny_and_otc():
    penny = [tuple(x / 40 for x in b[:4]) + (5_000.0,) for b in BUY]  # the same chart at $2, enough shares to rank
    names = pd.DataFrame([{"symbol": "BIGCO", "name": "Big Co", "venue": "NYSE", "market": "US"},
                          {"symbol": "TINY", "name": "Tiny", "venue": "OTC", "market": "US"},
                          {"symbol": "QUIET", "name": "Quiet", "venue": "Nasdaq", "market": "US"}])
    doc = signals.scan(names, store_of(BIGCO=BUY, TINY=penny, QUIET=flat(170)))
    assert doc["counts"]["scanned"] == 3 and set(doc["methods"]) == {"candles", "squeeze", "supertrend", "utbot", "wavetrend", "chandelier", "rangefilter"}
    cand = doc["methods"]["candles"]
    assert cand["n_buys"] == 2 and cand["holding"] == 2
    top = cand["buys"]
    assert {r["s"] for r in top} == {"BIGCO", "TINY"} and all(r["side"] == "buy" and r["bars_ago"] == 0 for r in top)
    tiny = next(r for r in top if r["s"] == "TINY")
    assert tiny["penny"] and tiny["otc"] and tiny["pattern"] == "Bullish engulfing" and tiny["stop"] < tiny["price"]
    assert tiny["entry"] == tiny["price"] and tiny["target"] == pytest.approx(tiny["entry"] + 2 * (tiny["entry"] - tiny["stop"]))
    big = next(r for r in top if r["s"] == "BIGCO")
    assert not big["penny"] and not big["otc"] and big["adv"] > tiny["adv"]
    assert top[0]["s"] == "BIGCO"  # same score and date: the more traded stock first


def test_rank_orders_by_score_then_recency_then_track_record():
    rows = [{"s": "A", "side": "buy", "bars_ago": 0, "score": 3.0, "trades": 4, "win": 0.75, "adv": 10_000},
            {"s": "B", "side": "buy", "bars_ago": 2, "score": 4.5, "trades": 0, "win": None, "adv": 10_000},
            {"s": "C", "side": "buy", "bars_ago": 0, "score": 3.0, "trades": 4, "win": 0.25, "adv": 90_000},
            {"s": "D", "side": "buy", "bars_ago": 5, "score": 6.0},  # too old to be current
            {"s": "E", "side": "sell", "bars_ago": 0, "score": 5.0}]
    assert [r["s"] for r in signals.rank(rows, "buy")] == ["B", "A", "C"]
    assert [r["s"] for r in signals.rank(rows, "sell")] == ["E"]


def test_a_split_refetches_the_whole_history(store_dir):
    calls = []

    def fetch(syms, period):
        calls.append((sorted(syms), period))
        bars = flat(150)
        if period == "5d":  # after a 2-for-1 split every past price is halved
            return {f: pd.DataFrame({s: frame(flat(150))[f].tail(5) / (2 if f != "volume" else 1) for s in syms}) for f in signals.FIELDS}
        return store_of(**{s: bars for s in syms})

    signals.update(["AAA"], fetch=fetch)
    stats = signals.update(["AAA"], fetch=fetch)
    assert calls == [(["AAA"], "15mo"), (["AAA"], "5d"), (["AAA"], "15mo")] and stats["rebased"] == 1


def test_shells_sub_penny_and_untraded_stocks_stay_out_of_the_rankings():
    base = {"side": "buy", "bars_ago": 0, "score": 4, "price": 2.5, "adv": 50_000.0}
    rows = [dict(base, s="OK", n="Real Co"), dict(base, s="POLEU", n="Pole Acquisition Corp Unit"),
            dict(base, s="DUST", n="Dust Inc", price=0.004), dict(base, s="THIN", n="Thin Inc", adv=900.0),
            dict(base, s="PENNY", n="Penny Co", price=0.75)]
    assert [r["s"] for r in signals.rank(rows, "buy")] == ["OK", "PENNY"]
