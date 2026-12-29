"""Normalized features available at the close of each hourly candle."""

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view
import pandas as pd

LOOKBACK = 200


def make_features(candles: pd.DataFrame) -> pd.DataFrame:
    """Use the same 200-bar history for each batch row and for single predictions."""
    if len(candles) < LOOKBACK:
        raise ValueError(f"at least {LOOKBACK} closed candles are required")
    index = candles.index[LOOKBACK - 1 :]

    # Reduce each window independently so prior batches cannot affect rounding.
    def windows(series: np.ndarray) -> np.ndarray:
        return sliding_window_view(series, LOOKBACK)

    prices = candles["close"].to_numpy()
    close = windows(prices)
    high = windows(candles["high"].to_numpy())
    low = windows(candles["low"].to_numpy())
    volume = windows(np.log1p(candles["volume"].to_numpy()))
    log_returns = sliding_window_view(np.diff(np.log(prices)), LOOKBACK - 1)
    current = close[:, -1]
    opening = candles["open"].to_numpy()[LOOKBACK - 1 :]
    daily_volume = volume[:, -24:].mean(axis=1)
    features = {
        "body": current / opening - 1,
        "range": (high[:, -1] - low[:, -1]) / current,
        "return_1h": log_returns[:, -1],
        "distance_sma_200h": current / close.mean(axis=1) - 1,
        "log_volume_vs_24h": volume[:, -1] - daily_volume,
        "log_volume_24h_vs_168h": daily_volume - volume[:, -168:].mean(axis=1),
    }
    for hours in (4, 24, 72, 168):
        changes = log_returns[:, -hours:]
        floor = low[:, -hours:].min(axis=1)
        width = high[:, -hours:].max(axis=1) - floor
        features[f"return_{hours}h"] = changes.sum(axis=1)
        features[f"volatility_{hours}h"] = changes.std(axis=1)
        features[f"distance_sma_{hours}h"] = current / close[:, -hours:].mean(axis=1) - 1
        features[f"range_{hours}h"] = width / current
        # A flat window places the close at the midpoint by convention.
        features[f"range_position_{hours}h"] = np.divide(
            current - floor, width, out=np.full(len(index), 0.5), where=width > 0
        )

    frame = pd.DataFrame(features, index=index)
    if not np.isfinite(frame.to_numpy()).all():
        raise ValueError("non-finite features, check candle scales")
    return frame
