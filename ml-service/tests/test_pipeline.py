import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np
import pandas as pd

from trading_ml.candles import HOUR_MS
from trading_ml.evaluation import pinball_loss
from trading_ml.features import LOOKBACK
from trading_ml.pipeline import audit, predict, train
from trading_ml.targets import HORIZONS, LOOKAHEAD, REGIMES, make_targets, regime_codes


def history(size=2200):
    rng = np.random.default_rng(47)
    hours = np.arange(size)
    close = 100 * np.exp(rng.normal(0, 0.006, size).cumsum())
    opening = np.r_[close[0], close[:-1]]
    return pd.DataFrame({
        "open": opening,
        "high": np.maximum(opening, close) * 1.002,
        "low": np.minimum(opening, close) * 0.998,
        "close": close,
        "volume": rng.lognormal(size=size),
    }, index=pd.Index(1_704_067_200_000 + hours * HOUR_MS, name="openTime"))


class LabelTests(unittest.TestCase):
    def test_forecasts_only_use_the_next_complete_window(self):
        bars = history(100)
        targets = make_targets(bars)
        self.assertEqual(len(targets), len(bars) - LOOKAHEAD)
        for i in (0, len(targets) - 1):
            window = bars.close.iloc[i : i + LOOKAHEAD + 1].to_numpy()
            for h in HORIZONS:
                self.assertAlmostEqual(targets[f"return_{h}h"].iloc[i], window[h] / window[0] - 1)
            self.assertAlmostEqual(targets.move.iloc[i], np.log(window[-1] / window[0]))
            self.assertAlmostEqual(targets.realized_vol.iloc[i], np.linalg.norm(np.diff(np.log(window))))

    def test_regime_order_and_volatility_priority(self):
        market = pd.DataFrame({
            "move": [0, 0.03, -0.04, 0.06],
            "realized_vol": [0, 0.02, 0.025, 0.04],
        })
        codes = regime_codes(market, 0.03)
        self.assertEqual([REGIMES[x] for x in codes], ["range", "uptrend", "downtrend", "high_volatility"])

    def test_pinball_uses_asymmetric_penalties_and_all_quantiles(self):
        actual = np.array([0.0])
        self.assertAlmostEqual(pinball_loss(actual, np.array([-1, 0, 1])), 0.2 / 3)
        self.assertAlmostEqual(pinball_loss(actual, np.array([1, 0, -1])), 1.8 / 3)


class PipelineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.directory = Path(temp.name) / "run"
        cls.bars = history()
        cls.report = train(cls.bars, "BTCUSDT", cls.directory)

    def test_holdout_mutation_cannot_change_saved_model(self):
        validation = self.report["validation"]
        holdout = self.report["holdout"]
        for window in (validation, holdout):
            self.assertEqual(
                window["trained_through_ms"] - window["last_train_decision_ms"],
                LOOKAHEAD * HOUR_MS,
            )
            self.assertLess(window["trained_through_ms"], window["first_test_decision_ms"])
        self.assertLess(
            validation["last_test_decision_ms"] + LOOKAHEAD * HOUR_MS,
            holdout["first_test_decision_ms"],
        )
        changed = self.bars.copy()
        changed.loc[changed.index >= holdout["trained_through_ms"], "volume"] *= 100
        changed.loc[changed.index >= holdout["trained_through_ms"], ["open", "high", "low", "close"]] *= 2
        second = self.directory.parent / "changed"
        report = train(changed, "BTCUSDT", second)
        self.assertEqual(report["validation"], validation)
        self.assertEqual((self.directory / "models.json").read_bytes(), (second / "models.json").read_bytes())

    def test_saved_inference_needs_only_trailing_window(self):
        self.assertEqual(json.loads((self.directory / "report.json").read_text()), self.report)
        result = predict(self.bars, "BTCUSDT", self.directory)
        self.assertEqual(result, predict(self.bars.tail(LOOKBACK), "BTCUSDT", self.directory))
        self.assertEqual(result["decision_ms"], self.bars.index[-1] + HOUR_MS)
        self.assertAlmostEqual(sum(result["next_24h_regime_probabilities"].values()), 1)
        self.assertEqual(set(result["return_quantiles"]), {"1h", "4h", "24h"})
        for values in result["return_quantiles"].values():
            self.assertLessEqual(values["p10"], values["p50"])
            self.assertLessEqual(values["p50"], values["p90"])
        opportunity = result["long_opportunity"]
        self.assertTrue(0 <= opportunity["target_hit_probability"] <= 1)
        self.assertTrue(np.isfinite(opportunity["expected_net_return"]))

    def test_guard_against_replaying_inside_training_data_and_mismatched_symbols(self):
        early = self.bars.loc[self.bars.index < self.report["trained_through_ms"]]
        with self.assertRaisesRegex(ValueError, "after the last training outcome"):
            predict(early, "BTCUSDT", self.directory)
        with self.assertRaisesRegex(ValueError, "trained on BTCUSDT"):
            predict(self.bars, "ETHUSDT", self.directory)
        with self.assertRaises(FileExistsError):
            train(self.bars, "BTCUSDT", self.directory)

    def test_audit_freezes_original_threshold_and_excludes_straddling_labels(self):
        historical = audit(self.bars, "BTCUSDT", self.directory)
        self.assertNotIn("forward", historical)
        self.assertEqual(historical["exploratory_holdout"]["returns"], self.report["holdout"]["returns"])
        extra = self.bars.tail(96).copy()
        extra.index += len(extra) * HOUR_MS
        extended = pd.concat([self.bars, extra])
        result = audit(extended, "BTCUSDT", self.directory)
        self.assertEqual(result["forward"]["first_decision_ms"], self.report["dataset"]["end_ms"])
        self.assertEqual(result["forward"]["rows"], len(extra) - LOOKAHEAD + 1)
        self.assertEqual(result["forward"]["last_decision_ms"] + LOOKAHEAD * HOUR_MS,
                         int(extended.index[-1]) + HOUR_MS)
        del result["forward"]
        self.assertEqual(result, historical)

        extended.iloc[0, 4] += 1
        with self.assertRaisesRegex(ValueError, "original candle history"):
            audit(extended, "BTCUSDT", self.directory)
