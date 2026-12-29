"""Train a reproducible research run and score one closed-candle snapshot."""

from dataclasses import asdict
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import lightgbm as lgb
import numpy as np
import pandas as pd

from .benchmark import compare_entries
from .candles import HOUR_MS
from .evaluation import evaluate, walk_forward
from .features import LOOKBACK, make_features
from .models import MarketModels, PARAMETERS, ROUNDS
from .targets import REGIMES, RULES, make_targets, regime_codes, trailing_market

SCHEMA_VERSION = 1


def _check_symbol(candles: pd.DataFrame, symbol: str) -> None:
    if not symbol or candles.attrs.get("symbol", symbol).upper() != symbol:
        raise ValueError("Provide the market symbol matching the input candles")


def _fingerprint(candles: pd.DataFrame) -> str:
    digest = hashlib.sha256(candles.index.to_numpy(dtype="<i8").tobytes())
    digest.update(candles.to_numpy(dtype="<f8").tobytes())
    return digest.hexdigest()


def train(candles: pd.DataFrame, symbol: str, output: Path) -> dict:
    _check_symbol(candles, symbol)
    if output.exists():
        raise FileExistsError(f"Choose a new run directory, {output} already exists")
    models, report = walk_forward(candles)
    metadata = {
        "schema_version": SCHEMA_VERSION,
        "symbol": symbol,
        "identity": candles.attrs,
        "timeframe": "1h",
        "lookback": LOOKBACK,
        "rules": asdict(RULES),
        "trained_through_ms": report["holdout"]["trained_through_ms"],
        "high_vol_cutoff": models.high_vol_cutoff,
    }
    report.update(metadata)
    report["dataset"] = {
        "closed_candles": len(candles),
        "first_open_ms": int(candles.index[0]),
        "end_ms": int(candles.index[-1]) + HOUR_MS,
        "normalized_sha256": _fingerprint(candles),
    }
    report["training"] = {
        "features": models.boosters["regime"].feature_name(),
        "lightgbm": lgb.__version__,
        "parameters": PARAMETERS,
        "rounds": ROUNDS,
    }
    bundle = {**metadata, "boosters": {
        name: model.model_to_string() for name, model in models.boosters.items()
    }}
    # Publish the checkpoint and its metrics together only after both writes succeed.
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as staging:
        folder = Path(staging)
        (folder / "models.json").write_text(json.dumps(bundle, allow_nan=False))
        (folder / "report.json").write_text(json.dumps(report, allow_nan=False, indent=2) + "\n")
        folder.rename(output)
    return report


def _load(candles: pd.DataFrame, symbol: str, model_dir: Path) -> tuple[dict, MarketModels]:
    _check_symbol(candles, symbol)
    bundle = json.loads((model_dir / "models.json").read_text())
    if bundle["schema_version"] != SCHEMA_VERSION or bundle["lookback"] != LOOKBACK:
        raise ValueError("Incompatible model schema")
    if bundle["symbol"] != symbol:
        raise ValueError(f"Model was trained on {bundle['symbol']}, received {symbol}")
    for field in ("instrumentid", "exchange"):
        if field in bundle["identity"] and bundle["identity"][field] != candles.attrs.get(field):
            raise ValueError(f"Expected the same {field} as the training data")
    models = MarketModels(
        {name: lgb.Booster(model_str=text) for name, text in bundle["boosters"].items()},
        bundle["high_vol_cutoff"],
    )
    return bundle, models


def audit(candles: pd.DataFrame, symbol: str, model_dir: Path) -> dict:
    """Rescore the saved holdout, then use its frozen p90 cutoff on subsequent history."""
    bundle, models = _load(candles, symbol, model_dir)
    report = json.loads((model_dir / "report.json").read_text())
    if bundle["rules"] != asdict(RULES) or bundle["trained_through_ms"] != report["trained_through_ms"]:
        raise ValueError("Checkpoint and scoring settings differ")
    dataset = report["dataset"]
    end = dataset["end_ms"]
    original = candles.loc[candles.index < end]
    if _fingerprint(original) != dataset["normalized_sha256"]:
        raise ValueError("Supply the exact original candle history followed by any new bars")
    features = make_features(candles)
    targets = make_targets(candles).loc[features.index[0]:]
    split = report["holdout"]
    train_rows = targets.loc[: split["last_train_decision_ms"] - HOUR_MS]
    held = targets.loc[
        split["first_test_decision_ms"] - HOUR_MS : split["last_test_decision_ms"] - HOUR_MS
    ]
    historical_scores = models.predict(features.loc[held.index])
    threshold = float(np.quantile(historical_scores.target_probability, 0.9))

    def score(rows, predictions):
        result = evaluate(train_rows, rows, predictions, models.high_vol_cutoff)
        result["entries"]["target_probability_rule"] = compare_entries(
            rows["net_return"].to_numpy(), predictions.target_probability >= threshold
        )
        return {
            "first_decision_ms": int(rows.index[0]) + HOUR_MS,
            "last_decision_ms": int(rows.index[-1]) + HOUR_MS,
            "rows": len(rows),
            **result,
        }

    result = {
        "symbol": symbol,
        "trained_through_ms": bundle["trained_through_ms"],
        "target_threshold_from_original_holdout": threshold,
        "exploratory_holdout": score(held, historical_scores),
    }
    # The last original close is the first decision whose outcome is entirely new.
    forward = targets.loc[end - HOUR_MS :]
    if not forward.empty:
        result["forward"] = score(forward, models.predict(features.loc[forward.index]))
    return result


def predict(candles: pd.DataFrame, symbol: str, model_dir: Path) -> dict:
    bundle, models = _load(candles, symbol, model_dir)
    decision_ms = int(candles.index[-1]) + HOUR_MS
    if decision_ms <= bundle["trained_through_ms"]:
        raise ValueError("Prediction time must be after the last training outcome")
    history = candles.tail(LOOKBACK)
    features = make_features(history)
    forecast = models.predict(features)
    observed = regime_codes(trailing_market(history["close"]).tail(1), models.high_vol_cutoff)
    return {
        "symbol": symbol,
        "decision_ms": decision_ms,
        "trained_through_ms": bundle["trained_through_ms"],
        "observed_regime_24h": REGIMES[observed[0]],
        "next_24h_regime_probabilities": dict(zip(REGIMES, forecast.regime[0].tolist(), strict=True)),
        "return_quantiles": {
            f"{hours}h": dict(zip(("p10", "p50", "p90"), estimates[0].tolist(), strict=True))
            for hours, estimates in forecast.returns.items()
        },
        "long_opportunity": {
            "rules": bundle["rules"],
            "target_hit_probability": float(forecast.target_probability[0]),
            "expected_net_return": float(forecast.expected_net_return[0]),
        },
    }
