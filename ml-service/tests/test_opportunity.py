import unittest

import pandas as pd

from trading_ml.opportunity import TradeRules, long_outcomes


def candles(*rows):
    return pd.DataFrame(
        rows,
        columns=["open", "high", "low", "close"],
        index=pd.Index([i * 3_600_000 for i in range(len(rows))], name="openTime"),
        dtype=float,
    )


FLAT = (100, 100, 100, 100)
NO_COSTS = TradeRules(horizon=2, fee_bps=0, slippage_bps=0)


class LongOutcomeTests(unittest.TestCase):
    def test_entry_is_next_open_and_only_complete_windows_are_labeled(self):
        series = candles(
            (90, 120, 70, 85),
            FLAT,
            (100, 101, 100, 101),
            (101, 104, 101, 104),
        )
        result = long_outcomes(series, NO_COSTS)
        pd.testing.assert_index_equal(result.index, series.index[:2])
        self.assertEqual(result.exit_reason.tolist(), ["timeout", "target"])
        self.assertEqual(result.bars_held.tolist(), [2, 2])
        self.assertAlmostEqual(result.net_return.iloc[0], 0.01)
        self.assertAlmostEqual(result.net_return.iloc[1], 0.02)
        self.assertTrue(long_outcomes(series.iloc[:2], NO_COSTS).empty)

    def test_first_hit_wins_even_if_later_bars_reverse(self):
        result = long_outcomes(candles(FLAT, (100, 102, 100, 101), (98, 98, 97, 98)), NO_COSTS)
        self.assertEqual(result.exit_reason.iloc[0], "target")
        self.assertEqual(result.bars_held.iloc[0], 1)
        self.assertAlmostEqual(result.net_return.iloc[0], 0.02)

    def test_open_precedes_ambiguous_intrabar_hits(self):
        for bar_open, reason, expected in (
            (95, "stop", -0.05),
            (100, "stop", -0.01),
            (102, "target", 0.02),
            (105, "target", 0.02),
        ):
            with self.subTest(bar_open=bar_open):
                series = candles(FLAT, FLAT, (bar_open, 105, 95, 100))
                result = long_outcomes(series, NO_COSTS).iloc[0]
                self.assertEqual(result.exit_reason, reason)
                self.assertEqual(result.bars_held, 2)
                self.assertAlmostEqual(result.net_return, expected)

    def test_exact_decimal_touch_fills_despite_float_rounding(self):
        series = candles(FLAT, (0.05, 0.051, 0.05, 0.05), FLAT)
        result = long_outcomes(series, NO_COSTS).iloc[0]
        self.assertEqual(result.exit_reason, "target")
        self.assertEqual(result.bars_held, 1)

    def test_slipped_entry_fees_and_resting_target_limit(self):
        rules = TradeRules(horizon=1, fee_bps=10, slippage_bps=50)
        series = candles(FLAT, (100, 102, 100, 101), (100, 103, 100, 102))
        result = long_outcomes(series, rules)
        self.assertEqual(result.exit_reason.tolist(), ["timeout", "target"])
        for actual, fill in zip(result.net_return, [101 * 0.995, 100.5 * 1.02], strict=True):
            expected = fill * 0.999 / (100.5 * 1.001) - 1
            self.assertAlmostEqual(actual, expected)

    def test_invalid_rules(self):
        for kwargs in (
            {"horizon": 0}, {"horizon": 1.5}, {"horizon": True},
            {"target_bps": 0}, {"stop_bps": 0}, {"stop_bps": 10_000},
            {"fee_bps": -1}, {"fee_bps": float("nan")},
            {"slippage_bps": 10_000}, {"slippage_bps": float("inf")},
        ):
            with self.subTest(**kwargs), self.assertRaises(ValueError):
                TradeRules(**kwargs)
