import unittest

import numpy as np

from trading_ml.benchmark import compare_entries, entry_results, random_means, spaced_entries
from trading_ml.evaluation import hit_diagnostics, rank_correlation


class BenchmarkTests(unittest.TestCase):
    def test_full_horizon_spacing_and_return_conventions(self):
        signal = np.zeros(50, dtype=bool)
        signal[[1, 3, 24, 25, 26]] = True
        self.assertEqual(spaced_entries(signal).tolist(), [1, 25])
        net = np.zeros(len(signal))
        net[1], net[25] = 0.1, -0.1
        result = entry_results(net, signal)
        self.assertAlmostEqual(result["sum_return"], 0)
        self.assertAlmostEqual(result["compounded_return"], -0.01)
        self.assertAlmostEqual(result["win_rate"], 0.5)
        self.assertIsNone(compare_entries(net, np.zeros(50, dtype=bool))["matched_random"])

    def test_random_schedule_samples_only_feasible_pairs_with_equal_probability(self):
        # 26 hours allow exactly (0,24), (0,25), (1,25) at 24h spacing.
        net = np.zeros(26)
        net[[1, 25]] = 0.02, 0.04
        means = random_means(net, 2)
        values, counts = np.unique(means, return_counts=True)
        np.testing.assert_allclose(values, [0, 0.02, 0.03])
        np.testing.assert_allclose(counts / len(means), 1 / 3, atol=0.025)

    def test_auc_ties_calibration_and_degenerate_scores(self):
        hits = np.array([0, 1, 0, 1])
        scores = np.array([0.1, 0.4, 0.4, 0.6])
        result = hit_diagnostics(hits, scores)
        self.assertAlmostEqual(result["auc"], 0.875)
        self.assertAlmostEqual(result["above_30pct"]["hit_rate"], 2 / 3)
        self.assertIsNone(hit_diagnostics(np.zeros(4), scores)["auc"])
        self.assertIsNone(rank_correlation(hits, np.zeros(4)))
        self.assertAlmostEqual(rank_correlation(scores, -scores), -1)
