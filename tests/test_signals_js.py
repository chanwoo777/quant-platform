"""Candlestick buy / sell signals (docs/assets/quant.js candleSignals): Nison's patterns need the trend they reverse
and a confirming close; scores add Bulkowski's weight and the volume, RSI and 200-day confirmations; the long-only
position buys on a buy signal and sells on a sell signal or the chandelier stop. Hand-built candles, under Node.js."""

from __future__ import annotations

import pytest

from tests.test_research_js import NODE, run_js

pytestmark = pytest.mark.skipif(NODE is None, reason="needs Node.js")


def series(bars, start=100.0, vol=1000):
    """bars: (open, high, low, close[, volume]) tuples; dates are labels only."""
    out = {"time": [], "open": [], "high": [], "low": [], "close": [], "volume": []}
    for k, b in enumerate(bars):
        o, h, lo, c = b[:4]
        out["time"].append(f"2026-{1 + k // 28:02d}-{1 + k % 28:02d}")
        for key, v in zip(("open", "high", "low", "close"), (o, h, lo, c)):
            out[key].append(v)
        out["volume"].append(b[4] if len(b) > 4 else vol)
    return out


def flat(n, price=100.0):
    return [(price, price + 1, price - 1, price + 0.2 * (1 if k % 2 else -1)) for k in range(n)]


def decline(n, start, step=1.0):
    return [(start - k * step + 0.3, start - k * step + 0.8, start - k * step - 0.8, start - k * step - 0.3) for k in range(n)]


def rise(n, start, step=1.0):
    return [(start + k * step - 0.3, start + k * step + 0.8, start + k * step - 0.8, start + k * step + 0.3) for k in range(n)]


def run(tmp_path, bars, opts="{}"):
    return run_js(tmp_path, f"return Q.candleSignals(data, {opts});", series(bars))


def test_hammer_after_a_decline_needs_a_confirming_close(tmp_path):
    base = flat(30) + decline(10, 99)
    hammer = (90.1, 90.6, 86.0, 90.5, 2500)  # long lower shadow, tiny upper shadow, heavy volume
    confirmed = run(tmp_path, base + [hammer, (90.6, 92.5, 90.4, 92.2)])
    sig = [s for s in confirmed["signals"] if s["id"] == "hammer"]
    assert sig and sig[0]["time"] == series(base + [hammer, hammer])["time"][41]  # on the confirming bar
    assert "volume 2.5× its 20-day average" in "; ".join(sig[0]["reasons"]) and sig[0]["score"] >= 2.5
    unconfirmed = run(tmp_path, base + [hammer, (90.5, 90.7, 88.0, 88.5)])
    assert not [s for s in unconfirmed["signals"] if s["id"] == "hammer"]
    pending = run(tmp_path, base + [hammer])
    assert [s["id"] for s in pending["setups"]] == ["hammer"] and pending["setups"][0]["side"] == 1


def test_no_reversal_without_the_trend_to_reverse(tmp_path):
    hammer = (100.4, 100.6, 96.0, 100.5, 2500)
    res = run(tmp_path, flat(40) + [hammer, (100.6, 102.5, 100.4, 102.2)])
    assert not [s for s in res["signals"] if s["id"] == "hammer"]


def test_engulfing_patterns(tmp_path):
    up = flat(30) + rise(10, 101)
    bear = run(tmp_path, up + [(110.0, 111.5, 109.8, 111.2), (111.6, 111.8, 108.5, 108.8, 3000), (108.6, 108.9, 106.0, 106.5)])
    assert [s["name"] for s in bear["signals"]] == ["Bearish engulfing"]
    down = flat(30) + decline(10, 99)
    bull = run(tmp_path, down + [(90.0, 90.2, 88.6, 88.8), (88.5, 91.4, 88.3, 91.0, 3000), (91.1, 93.0, 90.9, 92.8)])
    assert [s["name"] for s in bull["signals"]] == ["Bullish engulfing"]


@pytest.mark.parametrize("opts, expected", [("{}", 1), ("{ minScore: 99 }", 0)])
def test_buy_then_chandelier_stop(tmp_path, opts, expected):
    down = flat(30) + decline(10, 99)
    entry = down + [(90.0, 90.2, 88.6, 88.8), (88.5, 91.4, 88.3, 91.0, 3000), (91.1, 93.0, 90.9, 92.8)]
    after = rise(5, 93.5) + [(97.0, 97.2, 80.0, 80.5)]  # a collapse through the stop
    res = run(tmp_path, entry + after, opts)
    buys = [a for a in res["actions"] if a["side"] == "buy"]
    assert len(buys) == expected
    if expected:
        sells = [a for a in res["actions"] if a["side"] == "sell"]
        assert sells and sells[0]["reason"] == "stop" and sells[0]["ret"] == pytest.approx(80.5 / 92.8 - 1)
        assert res["stats"]["trades"] == 1 and res["stats"]["winRate"] == 0 and not res["state"]["inPosition"]
        assert buys[0]["stop"] < buys[0]["price"]


def test_sell_signal_closes_the_position_and_strongest_pattern_wins(tmp_path):
    down = flat(30) + decline(10, 99)
    entry = down + [(90.0, 90.2, 88.6, 88.8), (88.5, 91.4, 88.3, 91.0, 3000), (91.1, 93.0, 90.9, 92.8)]
    up = rise(8, 93.5, 0.8)
    top = [(100.0, 101.2, 99.8, 101.0), (101.3, 101.5, 98.6, 98.8, 3000), (98.6, 98.9, 97.0, 97.4)]
    res = run(tmp_path, entry + up + top)
    sides = [(a["side"], a["reason"]) for a in res["actions"]]
    assert sides == [("buy", "pattern"), ("sell", "pattern")]
    sell = res["actions"][1]
    assert sell["pattern"] == "Bearish engulfing" and sell["ret"] == pytest.approx(97.4 / 92.8 - 1)
    assert res["stats"]["winRate"] == 1 and res["trades"][0]["exit"] == sell["time"]


def test_live_last_bar_is_marked_pending(tmp_path):
    down = flat(30) + decline(10, 99)
    bars = down + [(90.0, 90.2, 88.6, 88.8), (88.5, 91.4, 88.3, 91.0, 3000), (91.1, 93.0, 90.9, 92.8)]
    res = run(tmp_path, bars, "{ live: true }")
    assert res["actions"][-1]["side"] == "buy" and res["actions"][-1]["pending"] and res["state"]["inPosition"]
    assert run(tmp_path, bars)["actions"][-1]["pending"] is False
