"""Historical outcomes for independent, long-only opportunities."""

from dataclasses import dataclass
from math import isfinite

import numpy as np
import pandas as pd


@dataclass(frozen=True)
class TradeRules:
    horizon: int = 24
    target_bps: float = 200
    stop_bps: float = 100
    fee_bps: float = 10
    slippage_bps: float = 5

    def __post_init__(self) -> None:
        if type(self.horizon) is not int or self.horizon < 1:
            raise ValueError("horizon must be a positive integer number of hours")
        for name in ("target_bps", "stop_bps", "fee_bps", "slippage_bps"):
            value = getattr(self, name)
            if type(value) not in (int, float) or not isfinite(value) or value < 0:
                raise ValueError(f"{name} must be finite and nonnegative")
            if name != "target_bps" and value >= 10_000:
                raise ValueError(f"{name} must be below 10,000 bps")
        if self.target_bps == 0 or self.stop_bps == 0:
            raise ValueError("target_bps and stop_bps must be positive")


def long_outcomes(candles: pd.DataFrame, rules: TradeRules) -> pd.DataFrame:
    """Label decisions at hourly closes using a complete horizon of future bars.

    Enter at the next open with adverse slippage. The entry fill sets both
    barriers. A gap through the stop exits at the open, while a gap above the
    target earns only the target price. If the open resolves neither barrier
    and the candle touches both, assume the stop came first. Otherwise exit
    at the first barrier reached or the final close. Apply exit slippage to
    stop and timeout orders. Resting take-profit limits fill at the target.
    Charge fees on both fills. Returns are decimal fractions
    of cash spent, including the entry fee. Overlapping labels are independent.
    """
    horizon = rules.horizon
    index = candles.index[:-horizon]
    count = len(index)
    fee = rules.fee_bps / 10_000
    slippage = rules.slippage_bps / 10_000
    opens = candles["open"].to_numpy(dtype=float)
    highs = candles["high"].to_numpy(dtype=float)
    lows = candles["low"].to_numpy(dtype=float)
    entry = opens[1 : count + 1] * (1 + slippage)
    target = entry + entry * (rules.target_bps / 10_000)
    stop = entry - entry * (rules.stop_bps / 10_000)
    # Decimal ticks can land a few floating-point units either side of an exact touch.
    tolerance = 4 * np.spacing(entry)
    target_trigger = target - tolerance
    stop_trigger = stop + tolerance

    # Start with timeouts, then resolve the earliest hit for each decision.
    exit_price = candles["close"].to_numpy(dtype=float)[horizon:].copy()
    bars_held = np.full(count, horizon, dtype=np.int64)
    exit_reason = np.full(count, "timeout", dtype=object)
    active = np.ones(count, dtype=bool)
    for elapsed in range(1, horizon + 1):
        if not active.any():
            break
        window = slice(elapsed, elapsed + count)
        bar_open = opens[window]
        stop_hit = active & (bar_open < target_trigger) & (lows[window] <= stop_trigger)
        target_hit = active & ~stop_hit & (highs[window] >= target_trigger)
        exit_price[stop_hit] = np.minimum(bar_open[stop_hit], stop[stop_hit])
        exit_price[target_hit] = target[target_hit]
        exit_reason[stop_hit] = "stop"
        exit_reason[target_hit] = "target"
        resolved = stop_hit | target_hit
        bars_held[resolved] = elapsed
        active[resolved] = False

    exit_price[exit_reason != "target"] *= 1 - slippage
    proceeds = exit_price * (1 - fee)
    return pd.DataFrame(
        {
            "net_return": proceeds / (entry * (1 + fee)) - 1,
            "bars_held": bars_held,
            "exit_reason": exit_reason,
        },
        index=index,
    )
