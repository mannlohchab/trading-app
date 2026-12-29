"""Compare a fixed entry rule with equally frequent, non-overlapping random entries."""

import numpy as np

from .targets import RULES

DRAW_COUNT = 5000
SEED = 42


def spaced_entries(signal: np.ndarray) -> np.ndarray:
    """Reserve the full label horizon even when an exit occurs earlier."""
    entries = []
    available = 0
    for i in np.flatnonzero(signal):
        if i >= available:
            entries.append(i)
            available = i + RULES.horizon
    return np.asarray(entries, dtype=int)


def random_means(net: np.ndarray, count: int) -> np.ndarray:
    # Removing (horizon - 1) hours per gap maps feasible schedules bijectively
    # to ordinary sorted samples without replacement on a shorter timeline.
    offsets = np.arange(count) * (RULES.horizon - 1)
    slots = len(net) - offsets[-1]
    rng = np.random.default_rng(SEED)
    means = np.empty(DRAW_COUNT)
    for i in range(DRAW_COUNT):
        sample = np.sort(rng.choice(slots, count, replace=False)) + offsets
        means[i] = net[sample].mean()
    return means


def entry_results(net: np.ndarray, signal: np.ndarray) -> dict:
    trades = net[spaced_entries(signal)]
    return {
        "trades": len(trades),
        "win_rate": float(np.mean(trades > 0)) if len(trades) else None,
        "mean_return": float(trades.mean()) if len(trades) else None,
        "sum_return": float(trades.sum()),
        "compounded_return": float(np.prod(1 + trades) - 1),
    }


def compare_entries(net: np.ndarray, signal: np.ndarray) -> dict:
    results = entry_results(net, signal)
    if results["trades"] == 0:
        return {**results, "matched_random": None}
    sample = random_means(net, results["trades"])
    results["matched_random"] = {
        "seed": SEED,
        "draws": DRAW_COUNT,
        "mean_return": float(sample.mean()),
        "fraction_at_least_as_good": float(np.mean(sample >= results["mean_return"])),
    }
    return results
