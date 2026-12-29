import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np
import pandas as pd

from trading_ml.candles import HOUR_MS, read_candles
from trading_ml.features import LOOKBACK, make_features

START = 1_704_067_200_000  # 2024-01-01 UTC


class CandleTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "bars"

    def test_csv_times_and_cutoff(self):
        self.path.write_text(
            "time,open,high,low,close,volume\n"
            "2024-01-01T00:00:00Z,100,102,98,101,1\n"
            "1704070800,101,101,99,100,0\n"
            "1704074400000,100,100,99,99,1\n"
        )
        result = read_candles(self.path, as_of_ms=START + 3 * HOUR_MS - 1)
        self.assertEqual(result.index.name, "openTime")
        self.assertEqual(result.index.tolist(), [START, START + HOUR_MS])
        self.assertTrue((result.dtypes == "float64").all())

    def test_market_identity_is_retained_and_must_be_consistent(self):
        header = "openTime,open,high,low,close,volume,symbol,exchange,instrumentId\n"
        first = f"{START},1,1,1,1,0,BTCUSDT,BINANCE,btc-1\n"
        self.path.write_text(header + first)
        self.assertEqual(read_candles(self.path).attrs, {
            "symbol": "BTCUSDT", "exchange": "BINANCE", "instrumentid": "btc-1"
        })
        second = f"{START + HOUR_MS},1,1,1,1,0,ETHUSDT,BINANCE,btc-1\n"
        self.path.write_text(header + first + second)
        with self.assertRaisesRegex(ValueError, "mixed symbol"):
            read_candles(self.path)

    def test_ndjson_respects_explicit_close(self):
        def row(i, **changes):
            start = START + i * HOUR_MS
            return json.dumps(dict(
                openTime=start, closeTime=start + HOUR_MS - 1, isClosed=True,
                open="100", high="101", low="95", close="96", volume="123",
            ) | changes)

        self.path.write_text(row(0) + "\n" + row(1, isClosed=False))
        self.assertEqual(read_candles(self.path).index.tolist(), [START])
        for invalid in (
            row(1, closeTime=START + HOUR_MS),
            row(1, openTime=START + 1),
            row(0),
            row(2),
            row(1, close=102),
            row(1, low=0),
            row(1, high="inf"),
            row(1, volume="nan"),
            row(1, volume=-1),
        ):
            self.path.write_text(row(0) + "\n" + invalid)
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                read_candles(self.path)


class FeatureTests(unittest.TestCase):
    def test_batch_matches_every_trailing_window(self):
        generator = np.random.default_rng(42)
        close = 100 + generator.normal(size=LOOKBACK + 20).cumsum()
        bars = pd.DataFrame({
            "open": close, "high": close + 1, "low": close - 1, "close": close,
            "volume": generator.random(len(close)),
        }, index=pd.Index(START + np.arange(len(close)) * HOUR_MS, name="openTime"))
        batch = make_features(bars)
        pd.testing.assert_index_equal(batch.index, bars.index[LOOKBACK - 1 :])
        for i in range(len(batch)):
            window = make_features(bars.iloc[i : i + LOOKBACK])
            pd.testing.assert_frame_equal(window, batch.iloc[i : i + 1], check_exact=True)

    def test_flat_history_and_insufficient_warmup(self):
        bars = pd.DataFrame(np.full((LOOKBACK, 5), 100.0), columns=[
            "open", "high", "low", "close", "volume"
        ])
        bars["volume"] = 0.0
        frame = make_features(bars)
        self.assertTrue(np.isfinite(frame.to_numpy()).all())
        self.assertEqual(frame["range_position_24h"].iloc[0], 0.5)
        with self.assertRaises(ValueError):
            make_features(bars.iloc[1:])
