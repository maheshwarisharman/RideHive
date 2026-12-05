"""LightGBM Poisson forecaster, time-series CV tuning, and Poisson/NB tail probability math."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import lightgbm as lgb
import numpy as np
import numpy.typing as npt
import pandas as pd
from scipy.stats import nbinom, poisson
from sklearn.metrics import mean_poisson_deviance

from ridehive_ai.forecasting.features import ALL_FEATURE_COLS, CATEGORICAL_COLS


def prob_at_least(expected_count: float, min_riders: int, dispersion_alpha: float = 0.0) -> float:
    """Compute P(N >= min_riders) under Poisson or Negative Binomial when over-dispersed."""
    if min_riders <= 0:
        return 1.0
    mu = max(1e-9, float(expected_count))
    if dispersion_alpha > 0.05:
        n_param = 1.0 / dispersion_alpha
        p_param = 1.0 / (1.0 + dispersion_alpha * mu)
        return float(1.0 - nbinom.cdf(min_riders - 1, n=n_param, p=p_param))
    return float(1.0 - poisson.cdf(min_riders - 1, mu=mu))


def estimate_dispersion_alpha(
    y_true: npt.NDArray[np.float64], y_pred: npt.NDArray[np.float64]
) -> float:
    """Method-of-moments dispersion alpha: Var(Y) = mu + alpha * mu^2."""
    mu = np.maximum(1e-4, y_pred)
    excess = ((y_true - mu) ** 2 - mu) / np.maximum(1e-4, mu**2)
    alpha = float(np.mean(excess))
    return max(0.0, min(alpha, 5.0))


@dataclass
class LightGBMPoissonForecaster:
    """LightGBM Poisson regressor with fixed categorical vocabularies & dispersion tracking."""

    hyperparameters: dict[str, Any] = field(
        default_factory=lambda: {
            "learning_rate": 0.05,
            "num_leaves": 31,
            "n_estimators": 200,
            "min_child_samples": 20,
            "subsample": 0.9,
            "colsample_bytree": 0.9,
            "random_state": 42,
        }
    )
    categories: dict[str, list[str]] = field(default_factory=dict)
    feature_list: list[str] = field(default_factory=lambda: list(ALL_FEATURE_COLS))
    dispersion_alpha: float = 0.0
    estimator: Any = None

    def _prepare_matrix(self, df: pd.DataFrame, fit_categories: bool = False) -> pd.DataFrame:
        x = df[self.feature_list].copy()
        for col in CATEGORICAL_COLS:
            x[col] = x[col].astype(str)
            if fit_categories:
                self.categories[col] = sorted(x[col].unique().tolist())
            cats = self.categories.get(col, sorted(x[col].unique().tolist()))
            x[col] = pd.Categorical(x[col], categories=cats)
        return x

    def fit(
        self,
        df: pd.DataFrame,
        target_col: str = "count",
        weight_col: str | None = "sample_weight",
    ) -> LightGBMPoissonForecaster:
        x = self._prepare_matrix(df, fit_categories=True)
        y = np.maximum(0.0, df[target_col].to_numpy(dtype=np.float64))
        sw = (
            df[weight_col].to_numpy(dtype=np.float64)
            if weight_col and weight_col in df.columns
            else None
        )

        params = dict(self.hyperparameters)
        model = lgb.LGBMRegressor(
            objective="poisson",
            verbosity=-1,
            n_jobs=2,
            **params,
        )
        model.fit(x, y, sample_weight=sw, categorical_feature=CATEGORICAL_COLS)
        self.estimator = model
        preds = np.maximum(1e-4, model.predict(x))
        self.dispersion_alpha = estimate_dispersion_alpha(y, preds)
        return self

    def predict(self, df: pd.DataFrame) -> npt.NDArray[np.float64]:
        if self.estimator is None:
            raise RuntimeError("Model is not fitted")
        x = self._prepare_matrix(df, fit_categories=False)
        preds = self.estimator.predict(x)
        return np.maximum(1e-4, np.asarray(preds, dtype=np.float64))


def tune_lightgbm_time_series_cv(
    df: pd.DataFrame,
    n_splits: int = 3,
    target_col: str = "count",
    weight_col: str | None = "sample_weight",
) -> tuple[dict[str, Any], float]:
    """Select LightGBM hyperparameters via time-ordered expanding-window CV."""
    df_sorted = df.sort_values("bucket_start").reset_index(drop=True)
    unique_ts = sorted(df_sorted["bucket_start"].unique())
    if len(unique_ts) < 20:
        return LightGBMPoissonForecaster().hyperparameters, float("inf")

    param_grid = [
        {"learning_rate": 0.05, "num_leaves": 31, "n_estimators": 150, "min_child_samples": 20},
        {"learning_rate": 0.08, "num_leaves": 23, "n_estimators": 120, "min_child_samples": 30},
        {"learning_rate": 0.04, "num_leaves": 47, "n_estimators": 200, "min_child_samples": 15},
    ]

    fold_size = max(1, len(unique_ts) // (n_splits + 2))
    best_params = param_grid[0]
    best_dev = float("inf")

    for candidate_params in param_grid:
        full_params = {
            **candidate_params,
            "subsample": 0.9,
            "colsample_bytree": 0.9,
            "random_state": 42,
        }
        fold_devs: list[float] = []
        for s in range(1, n_splits + 1):
            split_idx = (s + 1) * fold_size
            val_end_idx = min(len(unique_ts), split_idx + fold_size)
            if val_end_idx <= split_idx:
                continue
            cutoff = unique_ts[split_idx]
            val_end = unique_ts[val_end_idx - 1]

            train_df = df_sorted[df_sorted["bucket_start"] < cutoff]
            val_df = df_sorted[
                (df_sorted["bucket_start"] >= cutoff) & (df_sorted["bucket_start"] <= val_end)
            ]
            if len(train_df) == 0 or len(val_df) == 0:
                continue

            forecaster = LightGBMPoissonForecaster(hyperparameters=full_params)
            forecaster.fit(train_df, target_col=target_col, weight_col=weight_col)
            preds = forecaster.predict(val_df)
            y_val = np.maximum(0.0, val_df[target_col].to_numpy(dtype=np.float64))
            dev = float(mean_poisson_deviance(y_val, preds))
            fold_devs.append(dev)

        if fold_devs:
            avg_dev = float(np.mean(fold_devs))
            if avg_dev < best_dev:
                best_dev = avg_dev
                best_params = full_params

    return best_params, best_dev
