"""How much holdings move together: a statistical factor model, small enough for the Portfolio tracker to use in the browser.

Each asset gets K numbers, its correlations with K market-wide factors (principal components of returns). The correlation
between two holdings is then the sum of the products of their numbers. Tested in research/together_study.py; the rules
are in research/PROTOCOL.md, part 5. No price can be worked back from the numbers.
"""

from __future__ import annotations

import base64

import numpy as np
import pandas as pd

FACTORS, HORIZON = 10, 5  # picked by the test
WINDOW = 250  # sessions
PER_MARKET = 150  # stocks that define the factors, from each market, so the largest list doesn't become the only factor


def market(symbol: str) -> str:
    if symbol.endswith("-USD"):
        return "coin"
    return symbol.rsplit(".", 1)[1] if "." in symbol else "US"


def returns(close: pd.DataFrame) -> pd.DataFrame:
    """Daily log returns on weekdays. A closed market returns 0 that day, and a coin's weekend counts on Monday."""
    x = close.ffill(limit=10)
    x = x.reindex(pd.bdate_range(x.index[0], x.index[-1]), method="ffill")
    return np.log(x.where(x > 0)).diff().iloc[1:]


def standardise(r: pd.DataFrame, horizon: int) -> pd.DataFrame:
    """Overlapping `horizon`-day returns of the assets with a full window, extremes pulled in, mean 0 and length 1.

    Seoul closes before New York opens, so one-day returns hide how much they move together; summed days don't."""
    moved = (r != 0) & r.notna()
    r = r.loc[:, r.notna().all() & ((moved.mean() > 0.8) | r.columns.str.startswith("$"))]  # a managed currency may not move every day
    z = r.rolling(horizon).sum().iloc[horizon - 1:]
    sd = z.std()
    z = z.loc[:, sd > 1e-6]
    z = (z / z.std()).clip(-5, 5)
    z = z - z.mean()
    return z / np.sqrt((z**2).sum())


def loadings(r: pd.DataFrame, k: int, horizon: int, seed: int = 7) -> pd.DataFrame:
    """Each asset's correlation with the first k factors of the window: rows assets, columns factors."""
    z = standardise(r, horizon)
    rng = np.random.default_rng(seed)
    assets = [s for s in z.columns if not s.startswith("$")]  # currencies ("$KRW") are measured against the factors, they don't define them
    groups = pd.Series(assets, index=assets).groupby(market)
    base = [s for _, g in groups for s in rng.permutation(g.to_numpy())[:PER_MARKET]]
    u, _, _ = np.linalg.svd(z[base].to_numpy(), full_matrices=False)
    return pd.DataFrame(z.to_numpy().T @ u[:, :k], index=z.columns)


def correlation(load: np.ndarray) -> np.ndarray:
    c = load @ load.T
    np.fill_diagonal(c, 1.0)
    return c


def portfolio_vol(w: np.ndarray, vol: np.ndarray, corr: np.ndarray) -> float:
    x = w * vol
    return float(np.sqrt(max(0.0, x @ corr @ x)))


def document(close: pd.DataFrame, fx: pd.DataFrame | None = None) -> dict:
    """What the tracker loads: the symbols, and each one's FACTORS correlations as whole numbers from -127 to 127.

    fx: US dollars per unit of each currency (currencies.py). They join as "$KRW", with their volatility under "fx"."""
    from quant.universe import currencies

    r = returns(close).iloc[-WINDOW:]
    vol = {}
    if fx is not None:
        money = currencies.returns(fx, r.index).fillna(0)
        r = pd.concat([r, money.add_prefix("$")], axis=1)
        vol = {c: round(float(v), 4) for c, v in currencies.volatility(money, currencies.WINDOW).items()}
    load = loadings(r, FACTORS, HORIZON).sort_index()
    packed = np.rint(load.to_numpy() * 127).clip(-127, 127).astype(np.int8)
    return {"as_of": f"{r.index[-1]:%Y-%m-%d}", "k": FACTORS, "s": " ".join(load.index), "l": base64.b64encode(packed.tobytes()).decode("ascii"),
            "fx": {c: v for c, v in vol.items() if f"${c}" in load.index}}
