"""The nightly market-wide signal scan (quant/universe/signals.py): the SEC list brings in every US stock with a
ticker (OTC and no-exchange ones too), the price store keeps OHLCV, the Node engine is the site's own, and the
ranking puts the strongest current buys first. Offline: prices are made up, the engine runs under Node.js."""

from __future__ import annotations

from datetime import datetime, timezone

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

    today = pd.bdate_range("2025-01-01", periods=151)[-1]
    signals.update(["AAA", "BBB"], fetch=fetch, today=today)
    signals.update(["AAA", "CCC"], fetch=fetch, today=today)  # BBB was delisted
    assert calls == [(["AAA", "BBB"], "15mo"), (["AAA"], "5d"), (["CCC"], "15mo")]
    assert sorted(signals.load("close").columns) == ["AAA", "CCC"] and len(signals.load("open")) == 150


BUY = flat(150) + decline(10, 99) + [(90.0, 90.2, 88.6, 88.8), (88.5, 91.4, 88.3, 91.0, 3000.0), (91.1, 93.0, 90.9, 92.8)]


@pytest.mark.skipif(NODE is None, reason="needs Node.js")
def test_scan_ranks_current_buys_and_flags_penny_and_otc():
    penny = [tuple(x / 40 for x in b[:4]) + (5_000.0,) for b in BUY]  # the same chart at $2, enough shares to rank
    names = pd.DataFrame([{"symbol": "BIGCO", "name": "Big Co", "venue": "NYSE", "market": "US"},
                          {"symbol": "TINY", "name": "Tiny", "venue": "OTC", "market": "US"},
                          {"symbol": "QUIET", "name": "Quiet", "venue": "Nasdaq", "market": "US"}])
    store = store_of(BIGCO=BUY, TINY=penny, QUIET=flat(len(BUY)))
    doc = signals.scan(names, store, now=evening(store))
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

    today = pd.bdate_range("2025-01-01", periods=151)[-1]
    signals.update(["AAA"], fetch=fetch, today=today)
    stats = signals.update(["AAA"], fetch=fetch, today=today)
    assert calls == [(["AAA"], "15mo"), (["AAA"], "5d"), (["AAA"], "15mo")] and stats["rebased"] == 1


def test_shells_sub_penny_and_untraded_stocks_stay_out_of_the_rankings():
    base = {"side": "buy", "bars_ago": 0, "score": 4, "price": 2.5, "adv": 50_000.0}
    rows = [dict(base, s="OK", n="Real Co"), dict(base, s="POLEU", n="Pole Acquisition Corp Unit"),
            dict(base, s="DUST", n="Dust Inc", price=0.004), dict(base, s="THIN", n="Thin Inc", adv=900.0),
            dict(base, s="PENNY", n="Penny Co", price=0.75)]
    assert [r["s"] for r in signals.rank(rows, "buy")] == ["OK", "PENNY"]


def listed(*syms, market="US", venue="NYSE"):
    return pd.DataFrame([{"symbol": s, "name": s, "venue": venue, "market": market} for s in syms])


def evening(store, days=0):
    """That many weekdays after the store's last day, once New York and Seoul have closed."""
    d = (pd.bdate_range(store["close"].index[-1], periods=days + 1)[-1] + pd.Timedelta(days=1)).date()
    return datetime(d.year, d.month, d.day, 0, tzinfo=timezone.utc)


def blank(store, rows, syms):
    for f in signals.FIELDS:
        store[f].loc[store[f].index[-rows:], syms] = float("nan")


def no_engine(batch):
    return {"results": {}, "holding": {"candles": len(batch)}}


def test_scan_refuses_when_most_stocks_are_days_behind():
    # 19 December: the connection dropped, 177 of 15,800 stocks had the new close, and week-old signals looked current
    syms = [f"S{i:02d}" for i in range(20)]
    store = store_of(**{s: flat(150) for s in syms})
    blank(store, 4, syms[2:])
    with pytest.raises(signals.StalePrices, match="4 weekdays behind"):
        signals.scan(listed(*syms), store, engine=no_engine, now=evening(store))
    whole = store_of(**{s: flat(150) for s in syms})  # and when nothing new arrived at all
    with pytest.raises(signals.StalePrices, match="5 weekdays behind"):
        signals.scan(listed(*syms), whole, engine=no_engine, now=evening(whole, days=5))


def test_a_newest_day_yahoo_has_not_filled_yet_is_left_for_the_next_run():
    syms = [f"S{i:02d}" for i in range(20)]
    store = store_of(**{s: flat(150) for s in syms})
    blank(store, 1, syms[4:])  # Yahoo shows the newest candle for a few stocks first
    doc = signals.scan(listed(*syms), store, engine=no_engine, now=evening(store))
    assert doc["as_of"] == f"{store['close'].index[-2]:%Y-%m-%d}" and doc["counts"]["scanned"] == 20
    assert doc["sessions"]["US"] == {"date": doc["as_of"], "coverage": 1.0, "behind": 1, "used": True}


def test_a_stock_without_the_latest_close_is_left_out():
    syms = [f"S{i:02d}" for i in range(20)]
    store = store_of(**{s: flat(150) for s in syms})
    blank(store, 1, "S07")
    doc = signals.scan(listed(*syms), store, engine=no_engine, now=evening(store))
    assert doc["counts"]["scanned"] == 19 and doc["sessions"]["US"]["coverage"] == 0.95
    assert doc["as_of"] == f"{store['close'].index[-1]:%Y-%m-%d}"


def test_another_exchange_that_falls_behind_is_left_out_not_the_whole_scan():
    kr = [f"00{i}.KS" for i in range(4)]
    store = store_of(AAA=flat(150), **{s: flat(150) for s in kr})
    blank(store, 4, kr[1:])
    doc = signals.scan(pd.concat([listed("AAA"), listed(*kr, market="Korea", venue="KSC")]), store, engine=no_engine, now=evening(store))
    assert doc["counts"]["scanned"] == 1 and doc["sessions"]["KS"]["used"] is False


def test_an_unfinished_candle_is_not_used():
    names = listed("005930.KS", market="Korea", venue="KSC")
    store = store_of(**{"005930.KS": flat(150)})
    day = store["close"].index[-1]
    during, after = (datetime(day.year, day.month, day.day, h, tzinfo=timezone.utc) for h in (1, 8))  # 10:00 and 17:00 in Seoul
    assert signals.scan(names, store, engine=no_engine, now=during)["sessions"]["KS"]["date"] == f"{store['close'].index[-2]:%Y-%m-%d}"
    assert signals.scan(names, store, engine=no_engine, now=after)["sessions"]["KS"]["date"] == f"{day:%Y-%m-%d}"


def test_damaged_histories_are_downloaded_again_and_gaps_get_a_month(store_dir):
    calls = []

    def fetch(syms, period):
        calls.append((sorted(syms), period))
        return store_of(**{s: flat(150) for s in syms})

    good = store_of(AAA=flat(150), BAD=flat(150))
    good["high"].iloc[-6:, 1] = 1.0  # highs far under the closes: a save that was cut off
    signals.save_all(good)
    stats = signals.update(["AAA", "BAD"], fetch=fetch, today=good["close"].index[-1] + pd.Timedelta(days=9))
    assert calls == [(["AAA"], "1mo"), (["BAD"], "15mo")] and stats["repaired"] == 1 and stats["new"] == 0
    assert signals.broken_symbols({f: signals.load(f) for f in signals.FIELDS}) == []
    assert not list(store_dir.glob("*.new"))
