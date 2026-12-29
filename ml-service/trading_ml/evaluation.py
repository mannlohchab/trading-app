"""Expanding-window evaluation against baselines fitted on each training period."""

import numpy as np
import pandas as pd

from .benchmark import compare_entries, entry_results
from .candles import HOUR_MS
from .features import make_features
from .models import Forecast, MarketModels, QUANTILES
from .targets import LOOKAHEAD, REGIMES, RULES, make_targets, regime_codes


def pinball_loss(actual: np.ndarray, estimates: np.ndarray) -> float:
    levels = np.asarray(QUANTILES)
    error = actual[:, None] - estimates
    return float(np.mean(np.maximum(levels * error, (levels - 1) * error)))


def rank_correlation(actual: np.ndarray, predicted: np.ndarray) -> float | None:
    observed_rank = pd.Series(actual).rank()
    predicted_rank = pd.Series(predicted).rank()
    if observed_rank.nunique() < 2 or predicted_rank.nunique() < 2:
        return None
    return float(observed_rank.corr(predicted_rank))


def hit_diagnostics(hits: np.ndarray, scores: np.ndarray) -> dict:
    positive = hits == 1
    count = int(positive.sum())
    auc = None
    if 0 < count < len(hits):
        rank_sum = pd.Series(scores).rank().to_numpy()[positive].sum()
        auc = float((rank_sum - count * (count + 1) / 2) / (count * (len(hits) - count)))
    high = scores > 0.30
    return {
        "auc": auc,
        "mean_probability": float(scores.mean()),
        "hit_rate": float(hits.mean()),
        "above_30pct": {
            "count": int(high.sum()),
            "mean_probability": float(scores[high].mean()) if high.any() else None,
            "hit_rate": float(hits[high].mean()) if high.any() else None,
        },
    }


def evaluate(train: pd.DataFrame, test: pd.DataFrame, forecast: Forecast, cutoff: float) -> dict:
    labels = regime_codes(test, cutoff)
    prior = np.bincount(regime_codes(train, cutoff), minlength=len(REGIMES)) / len(train)
    probability = forecast.regime[np.arange(len(test)), labels]
    predicted = forecast.regime.argmax(axis=1)
    classes = {}
    for code, name in enumerate(REGIMES):
        actual = labels == code
        correct = int(np.sum(actual & (predicted == code)))
        classes[name] = {
            "actual": int(actual.sum()),
            "predicted": int(np.sum(predicted == code)),
            "correct": correct,
            "recall": correct / int(actual.sum()) if actual.any() else None,
        }
    regime = {
        "by_class": classes,
        "accuracy": float(np.mean(predicted == labels)),
        "majority_accuracy": float(np.mean(labels == prior.argmax())),
        "log_loss": float(-np.log(np.maximum(probability, 1e-15)).mean()),
        "prior_log_loss": float(-np.log(np.maximum(prior[labels], 1e-15)).mean()),
    }

    returns = {}
    for hours, predictions in forecast.returns.items():
        field = f"return_{hours}h"
        values = test[field].to_numpy()
        baseline = np.quantile(train[field], QUANTILES)
        covered = (values >= predictions[:, 0]) & (values <= predictions[:, -1])
        returns[f"{hours}h"] = {
            "median_spearman": rank_correlation(values, predictions[:, 1]),
            "mean_pinball_loss": pinball_loss(values, predictions),
            "historical_pinball_loss": pinball_loss(values, baseline),
            "p10_p90_coverage": float(covered.mean()),
        }

    # Cost screen only: assume the next open equals the decision close and use
    # two market fills. A median forecast does not estimate expected profit.
    fee = RULES.fee_bps / 10_000
    slip = RULES.slippage_bps / 10_000
    break_even = (1 + slip) * (1 + fee) / ((1 - slip) * (1 - fee)) - 1
    median = forecast.returns[1][:, 1]
    returns["1h"]["market_round_trip"] = {
        "break_even_gross_return": break_even,
        "max_median": float(median.max()),
        "medians_above_break_even": int(np.sum(median > break_even)),
    }

    hits = test["target_hit"].to_numpy()
    net = test["net_return"].to_numpy()
    selected = net[forecast.expected_net_return > 0]
    opportunity = {
        "target_hit": hit_diagnostics(hits, forecast.target_probability),
        "target_brier": float(np.mean((forecast.target_probability - hits) ** 2)),
        "prior_target_brier": float(np.mean((train["target_hit"].mean() - hits) ** 2)),
        "net_return_rmse": float(np.sqrt(np.mean((forecast.expected_net_return - net) ** 2))),
        "mean_baseline_rmse": float(np.sqrt(np.mean((train["net_return"].mean() - net) ** 2))),
        "all_mean_net_return": float(net.mean()),
        "positive_score_count": len(selected),
        "positive_score_mean_net_return": float(selected.mean()) if len(selected) else None,
    }
    entries = {
        "minimum_spacing_hours": RULES.horizon,
        "positive_expected_net": compare_entries(net, forecast.expected_net_return > 0),
        "every_window": entry_results(net, np.ones(len(net), dtype=bool)),
    }
    return {"regime": regime, "returns": returns, "opportunity": opportunity, "entries": entries}


def walk_forward(candles: pd.DataFrame) -> tuple[MarketModels, dict]:
    if len(candles) < 2000:
        raise ValueError("Provide at least 2000 consecutive closed hourly candles for training")
    features = make_features(candles)
    targets = make_targets(candles).loc[features.index[:-LOOKAHEAD]]
    # Each window ends before the next begins, including all of its future labels.
    validation = len(features) * 3 // 5
    holdout = len(features) * 4 // 5
    report = {}
    for name, start, end in (
        ("validation", validation, holdout),
        ("holdout", holdout, len(features)),
    ):
        train = targets.iloc[: start - LOOKAHEAD]
        test = targets.iloc[start : end - LOOKAHEAD]
        models = MarketModels.fit(features.loc[train.index], train)
        forecast = models.predict(features.loc[test.index])
        report[name] = {
            "train_rows": len(train),
            "last_train_decision_ms": int(train.index[-1]) + HOUR_MS,
            "trained_through_ms": int(train.index[-1]) + (LOOKAHEAD + 1) * HOUR_MS,
            "test_rows": len(test),
            "first_test_decision_ms": int(test.index[0]) + HOUR_MS,
            "last_test_decision_ms": int(test.index[-1]) + HOUR_MS,
            "high_vol_cutoff": models.high_vol_cutoff,
            **evaluate(train, test, forecast, models.high_vol_cutoff),
        }
    # Persist exactly the instance measured on the untouched final window.
    return models, report
