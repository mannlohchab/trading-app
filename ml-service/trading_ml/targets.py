"""Labels indexed by the last candle visible when making a decision."""

import numpy as np
import pandas as pd

from .opportunity import TradeRules, long_outcomes

HORIZONS = (1, 4, 24)
REGIMES = ("range", "uptrend", "downtrend", "high_volatility")
RULES = TradeRules()
LOOKAHEAD = max(*HORIZONS, RULES.horizon)


def trailing_market(close: pd.Series) -> pd.DataFrame:
    changes = np.log(close).diff()
    return pd.DataFrame({
        "move": changes.rolling(24).sum(),
        "realized_vol": np.sqrt(changes.pow(2).rolling(24).sum()),
    })


def regime_codes(market: pd.DataFrame, high_vol_cutoff: float) -> np.ndarray:
    """High volatility takes precedence over a directional trend."""
    move = market["move"].to_numpy()
    vol = market["realized_vol"].to_numpy()
    return np.select(
        [vol > high_vol_cutoff, move > vol, move < -vol],
        [3, 1, 2],
        default=0,
    )


def make_targets(candles: pd.DataFrame) -> pd.DataFrame:
    close = candles["close"]
    # A decision at t forecasts the regime of bars t+1 through t+24.
    targets = trailing_market(close).shift(-24)
    for hours in HORIZONS:
        targets[f"return_{hours}h"] = close.shift(-hours) / close - 1
    trades = long_outcomes(candles, RULES)
    targets["net_return"] = trades["net_return"]
    targets["target_hit"] = trades["exit_reason"].eq("target").astype(float)
    return targets.iloc[:-LOOKAHEAD]
