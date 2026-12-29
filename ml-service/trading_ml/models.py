"""LightGBM models with a shared observation and separate financial targets."""

from dataclasses import dataclass

import lightgbm as lgb
import numpy as np
import pandas as pd

from .targets import HORIZONS, REGIMES, regime_codes

QUANTILES = (0.1, 0.5, 0.9)
PARAMETERS = {
    "learning_rate": 0.05,
    "num_leaves": 9,
    "min_data_in_leaf": 80,
    "lambda_l2": 2.0,
    "seed": 42,
    "deterministic": True,
    "force_col_wise": True,
    "num_threads": 2,
    "verbosity": -1,
}
ROUNDS = 60


@dataclass
class Forecast:
    regime: np.ndarray
    returns: dict[int, np.ndarray]
    target_probability: np.ndarray
    expected_net_return: np.ndarray


@dataclass
class MarketModels:
    boosters: dict[str, lgb.Booster]
    high_vol_cutoff: float

    @classmethod
    def fit(cls, features: pd.DataFrame, targets: pd.DataFrame) -> "MarketModels":
        if not features.index.equals(targets.index):
            raise ValueError("Each training observation needs a matching outcome")
        if not np.isfinite(targets.to_numpy()).all():
            raise ValueError("Invalid or incomplete training outcomes")

        cutoff = float(targets["realized_vol"].quantile(0.8))
        regimes = regime_codes(targets, cutoff)
        if len(np.unique(regimes)) < 2 or targets["target_hit"].nunique() < 2:
            raise ValueError("Training requires multiple regimes and both hit and miss outcomes")

        def train(labels, objective, **options):
            params = {**PARAMETERS, "objective": objective, **options}
            return lgb.train(params, lgb.Dataset(features, label=labels), num_boost_round=ROUNDS)

        boosters = {
            "regime": train(regimes, "multiclass", num_class=len(REGIMES)),
            "target_hit": train(targets["target_hit"], "binary"),
            "net_return": train(targets["net_return"], "regression"),
        }
        for hours in HORIZONS:
            for quantile in QUANTILES:
                name = f"return_{hours}h_p{int(100 * quantile)}"
                boosters[name] = train(targets[f"return_{hours}h"], "quantile", alpha=quantile)
        return cls(boosters, cutoff)

    def predict(self, features: pd.DataFrame) -> Forecast:
        if list(features.columns) != self.boosters["regime"].feature_name():
            raise ValueError("Model and input feature definitions differ")
        scores = {
            name: booster.predict(features, num_threads=2)
            for name, booster in self.boosters.items()
        }
        returns = {}
        for hours in HORIZONS:
            columns = [scores[f"return_{hours}h_p{int(100 * q)}"] for q in QUANTILES]
            # Independent quantile regressors can cross. Rearrange before scoring or serving.
            returns[hours] = np.sort(np.column_stack(columns), axis=1)
        return Forecast(scores["regime"], returns, scores["target_hit"], scores["net_return"])
