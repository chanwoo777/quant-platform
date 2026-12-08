"""TradingView's most-used buy / sell scripts as re-implemented in docs/assets/quant.js (Q.signalMethod), checked
against straight Python ports of their Pine logic on random candles, plus the trade levels the charts draw:
entry, initial stop, a 2:1 target and the profit at each sell."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from tests.test_research_js import NODE, run_js

pytestmark = pytest.mark.skipif(NODE is None, reason="needs Node.js")


@pytest.fixture(scope="module")
def bars():
    rng = np.random.default_rng(11)
    n = 600
    c = 100 * np.exp(np.cumsum(rng.normal(0.0003, 0.02, n) + 0.004 * np.sin(np.arange(n) / 30)))
    o = c * (1 + rng.normal(0, 0.006, n))
    h = np.maximum(o, c) * (1 + np.abs(rng.normal(0, 0.008, n)))
    lo = np.minimum(o, c) * (1 - np.abs(rng.normal(0, 0.008, n)))
    v = rng.integers(500_000, 2_000_000, n).astype(float)
    return {"time": [f"d{i}" for i in range(n)], "open": o.tolist(), "high": h.tolist(), "low": lo.tolist(), "close": c.tolist(), "volume": v.tolist()}


def js_raw(tmp_path, bars, fn):
    return run_js(tmp_path, f"const r = Q.{fn}(data); return {{ buy: r.buy.map((x, i) => x ? i : -1).filter((i) => i >= 0), "
                            f"sell: r.sell.map((x, i) => x ? i : -1).filter((i) => i >= 0) }};", bars)


def rma(x, n):
    out, r = np.full(len(x), np.nan), None
    for i in range(len(x)):
        if i == n - 1:
            r = np.mean(x[:n])
        elif i >= n:
            r = (r * (n - 1) + x[i]) / n
        if r is not None:
            out[i] = r
    return out


def atr(h, lo, c, n):
    tr = np.maximum(h - lo, np.maximum(np.abs(h - np.r_[np.nan, c[:-1]]), np.abs(lo - np.r_[np.nan, c[:-1]])))
    tr[0] = h[0] - lo[0]
    return rma(tr, n)


def ema(x, n):
    a, out, e = 2 / (n + 1), np.full(len(x), np.nan), None
    for i, v in enumerate(x):
        if np.isfinite(v):
            e = v if e is None else a * v + (1 - a) * e
        out[i] = np.nan if e is None else e
    return out


def arrays(b):
    return (np.array(b[k]) for k in ("high", "low", "close"))


def py_utbot(b, key=1, period=10):
    h, lo, c = arrays(b)
    a, n = atr(h, lo, c, period), len(c)
    stop, buy, sell = np.full(n, np.nan), [], []
    for i in range(1, n):
        if not np.isfinite(a[i]):
            continue
        loss, prev = key * a[i], stop[i - 1] if np.isfinite(stop[i - 1]) else 0.0
        if c[i] > prev and c[i - 1] > prev:
            stop[i] = max(prev, c[i] - loss)
        elif c[i] < prev and c[i - 1] < prev:
            stop[i] = min(prev, c[i] + loss)
        else:
            stop[i] = c[i] - loss if c[i] > prev else c[i] + loss
        if np.isfinite(stop[i - 1]):
            if c[i] > stop[i] and c[i - 1] <= stop[i - 1]:
                buy.append(i)
            if c[i] < stop[i] and c[i - 1] >= stop[i - 1]:
                sell.append(i)
    return buy, sell


def py_chandelier(b, length=22, mult=3):
    h, lo, c = arrays(b)
    s, n = pd.Series(c), len(c)
    a, hh, ll = atr(h, lo, c, length), s.rolling(length).max().to_numpy(), s.rolling(length).min().to_numpy()
    ls, ss, d, buy, sell = np.full(n, np.nan), np.full(n, np.nan), 1, [], []
    for i in range(n):
        if not (np.isfinite(a[i]) and np.isfinite(hh[i])):
            continue
        l1, s1 = hh[i] - mult * a[i], ll[i] + mult * a[i]
        lp = ls[i - 1] if i and np.isfinite(ls[i - 1]) else l1
        sp = ss[i - 1] if i and np.isfinite(ss[i - 1]) else s1
        if i and c[i - 1] > lp:
            l1 = max(l1, lp)
        if i and c[i - 1] < sp:
            s1 = min(s1, sp)
        ls[i], ss[i] = l1, s1
        nd = 1 if c[i] > sp else -1 if c[i] < lp else d
        if nd == 1 and d == -1:
            buy.append(i)
        if nd == -1 and d == 1:
            sell.append(i)
        d = nd
    return buy, sell


def py_wavetrend(b, chan=10, avg=21, level=53):
    h, lo, c = arrays(b)
    ap = (h + lo + c) / 3
    esa = ema(ap, chan)
    dd = ema(np.abs(ap - esa), chan)
    wt1 = ema((ap - esa) / (0.015 * dd), avg)
    wt2 = pd.Series(wt1).rolling(4).mean().to_numpy()
    buy = [i for i in range(1, len(c)) if wt1[i] > wt2[i] and wt1[i - 1] <= wt2[i - 1] and wt1[i] < -level]
    sell = [i for i in range(1, len(c)) if wt1[i] < wt2[i] and wt1[i - 1] >= wt2[i - 1] and wt1[i] > level]
    return buy, sell


def py_squeeze(b, length=20, bb=2.0, kc=1.5):
    h, lo, c = arrays(b)
    s = pd.Series(c)
    basis, dev = s.rolling(length).mean(), s.rolling(length).std(ddof=0)
    tr = np.maximum(h - lo, np.maximum(np.abs(h - np.r_[np.nan, c[:-1]]), np.abs(lo - np.r_[np.nan, c[:-1]])))
    tr[0] = h[0] - lo[0]
    rm = pd.Series(tr).rolling(length).mean()
    on = (basis - bb * dev > basis - kc * rm) & (basis + bb * dev < basis + kc * rm)
    off = (basis - bb * dev < basis - kc * rm) & (basis + bb * dev > basis + kc * rm)
    x = s - ((pd.Series(h).rolling(length).max() + pd.Series(lo).rolling(length).min()) / 2 + basis) / 2
    t = np.arange(length)
    val = x.rolling(length).apply(lambda w: np.polyval(np.polyfit(t, w, 1), length - 1), raw=True).to_numpy()
    fire = [i > 0 and off[i] and on[i - 1] for i in range(len(c))]
    buy = [i for i in range(len(c)) if fire[i] and val[i] > 0]
    sell = [i for i in range(2, len(c)) if np.isfinite(val[i]) and ((fire[i] and val[i] < 0) or (val[i] > 0 and val[i] < val[i - 1] and val[i - 1] >= val[i - 2]))]
    return buy, sell


def py_rangefilter(b, per=100, mult=3):
    x = np.array(b["close"])
    dx = np.r_[np.nan, np.abs(np.diff(x))]
    r = ema(ema(dx, per), per * 2 - 1) * mult
    filt, up, down, cond, buy, sell = np.full(len(x), np.nan), 0, 0, 0, [], []
    for i in range(len(x)):
        if not np.isfinite(r[i]):
            continue
        p = filt[i - 1] if i and np.isfinite(filt[i - 1]) else 0.0
        filt[i] = (p if x[i] - r[i] < p else x[i] - r[i]) if x[i] > p else (p if x[i] + r[i] > p else x[i] + r[i])
        if i and np.isfinite(filt[i - 1]):
            up = up + 1 if filt[i] > filt[i - 1] else 0 if filt[i] < filt[i - 1] else up
            down = down + 1 if filt[i] < filt[i - 1] else 0 if filt[i] > filt[i - 1] else down
        moved = i > 0 and x[i] != x[i - 1]
        lc, sc = x[i] > filt[i] and up > 0 and moved, x[i] < filt[i] and down > 0 and moved
        if lc and cond == -1:
            buy.append(i)
        if sc and cond == 1:
            sell.append(i)
        cond = 1 if lc else -1 if sc else cond
    return buy, sell


@pytest.mark.parametrize("fn, ref", [("utBot", py_utbot), ("chandelierExit", py_chandelier), ("waveTrend", py_wavetrend),
                                     ("squeezeMomentum", py_squeeze), ("rangeFilter", py_rangefilter)])
def test_scripts_match_their_pine_logic(tmp_path, bars, fn, ref):
    js = js_raw(tmp_path, bars, fn)
    buy, sell = ref(bars)
    assert js["buy"] == buy and js["sell"] == sell
    assert buy or sell  # the random walk does produce signals


def test_supertrend_flips_are_the_signals(tmp_path, bars):
    js = run_js(tmp_path, """const st = Q.supertrend(data.high, data.low, data.close, 10, 3), r = Q.supertrendSignals(data);
      return { flipsUp: st.dir.map((x, i) => i && x === -1 && st.dir[i - 1] === 1 ? i : -1).filter((i) => i >= 0),
               buy: r.buy.map((x, i) => x ? i : -1).filter((i) => i >= 0) };""", bars)
    assert js["buy"] == js["flipsUp"] and js["buy"]


@pytest.mark.parametrize("method", ["candles", "squeeze", "supertrend", "utbot", "wavetrend", "chandelier", "rangefilter"])
def test_every_method_trades_with_entry_stop_target_and_profit(tmp_path, bars, method):
    js = run_js(tmp_path, f"return Q.signalMethod(data, '{method}', {{ minScore: 1 }});", bars)
    c = bars["close"]
    for a in js["actions"]:
        if a["side"] == "buy":
            assert a["stop"] < a["price"] and a["target"] == pytest.approx(a["price"] + 2 * (a["price"] - a["stop"]))
        else:
            assert a["ret"] == pytest.approx(c[a["i"]] / a["entryPrice"] - 1) and c[a["entryI"]] == a["entryPrice"]
    sides = [a["side"] for a in js["actions"]]
    assert all(x != y for x, y in zip(sides, sides[1:]))  # buys and sells alternate: one position at a time
    closed = [t for t in js["trades"] if t["exit"]]
    if closed:
        assert js["stats"]["trades"] == len(closed)
        assert js["stats"]["best"] == pytest.approx(max(t["ret"] for t in closed))


def test_unknown_method_is_an_error(tmp_path, bars):
    out = run_js(tmp_path, "try { Q.signalMethod(data, 'nope'); return 'no error'; } catch (e) { return e.message; }", bars)
    assert "unknown signal method" in out
