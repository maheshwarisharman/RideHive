"""Rolling-origin backtesting, decision-level metrics, calibration, and promotion gates."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
import numpy.typing as npt
import pandas as pd
from sklearn.metrics import mean_absolute_error, mean_poisson_deviance, root_mean_squared_error

from ridehive_ai.forecasting.baselines import HistoricalMeanBaseline, SeasonalNaiveBaseline
from ridehive_ai.forecasting.model import LightGBMPoissonForecaster, prob_at_least


@dataclass(frozen=True, slots=True)
class CalibrationBin:
    bin_low: float
    bin_high: float
    count: int
    mean_predicted_prob: float
    observed_freq: float
    abs_gap: float


@dataclass(frozen=True, slots=True)
class ModelEvalMetrics:
    mae: float
    rmse: float
    poisson_deviance: float
    precision_at_threshold: float
    recall_at_threshold: float
    calibration_ece: float
    calibration_bins: list[CalibrationBin]

    def to_dict(self) -> dict[str, Any]:
        return {
            "mae": round(self.mae, 4),
            "rmse": round(self.rmse, 4),
            "poisson_deviance": round(self.poisson_deviance, 4),
            "precision_at_threshold": round(self.precision_at_threshold, 4),
            "recall_at_threshold": round(self.recall_at_threshold, 4),
            "calibration_ece": round(self.calibration_ece, 4),
            "calibration_bins": [
                {
                    "bin_low": b.bin_low,
                    "bin_high": b.bin_high,
                    "count": b.count,
                    "mean_predicted_prob": round(b.mean_predicted_prob, 4),
                    "observed_freq": round(b.observed_freq, 4),
                    "abs_gap": round(b.abs_gap, 4),
                }
                for b in self.calibration_bins
            ],
        }


def compute_metrics(
    y_true: npt.NDArray[np.float64],
    y_pred: npt.NDArray[np.float64],
    min_riders: int = 2,
    prob_threshold: float = 0.60,
    dispersion_alpha: float = 0.0,
    n_bins: int = 5,
) -> ModelEvalMetrics:
    y_clean = np.maximum(0.0, y_true.astype(np.float64))
    mu = np.maximum(1e-4, y_pred.astype(np.float64))

    mae = float(mean_absolute_error(y_clean, mu))
    rmse = float(root_mean_squared_error(y_clean, mu))
    dev = float(mean_poisson_deviance(y_clean, mu))

    probs = np.array([prob_at_least(m, min_riders, dispersion_alpha) for m in mu], dtype=np.float64)
    obs_event = (y_clean >= min_riders).astype(int)
    pred_event = (probs >= prob_threshold).astype(int)

    tp = int(np.sum((pred_event == 1) & (obs_event == 1)))
    fp = int(np.sum((pred_event == 1) & (obs_event == 0)))
    fn = int(np.sum((pred_event == 0) & (obs_event == 1)))

    precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    recall = tp / (tp + fn) if (tp + fn) > 0 else 0.0

    # Calibration bins over [0, 1]
    edges = np.linspace(0.0, 1.0, n_bins + 1)
    cal_bins: list[CalibrationBin] = []
    ece = 0.0
    total_n = max(1, len(probs))
    for i in range(n_bins):
        lo, hi = float(edges[i]), float(edges[i + 1])
        mask = (probs >= lo) & (probs <= hi if i == n_bins - 1 else probs < hi)
        cnt = int(np.sum(mask))
        if cnt > 0:
            mp = float(np.mean(probs[mask]))
            of = float(np.mean(obs_event[mask]))
            gap = abs(mp - of)
            ece += (cnt / total_n) * gap
            cal_bins.append(
                CalibrationBin(
                    bin_low=lo,
                    bin_high=hi,
                    count=cnt,
                    mean_predicted_prob=mp,
                    observed_freq=of,
                    abs_gap=gap,
                )
            )

    return ModelEvalMetrics(
        mae=mae,
        rmse=rmse,
        poisson_deviance=dev,
        precision_at_threshold=precision,
        recall_at_threshold=recall,
        calibration_ece=ece,
        calibration_bins=cal_bins,
    )


def run_rolling_origin_backtest(
    df: pd.DataFrame,
    hyperparameters: dict[str, Any] | None = None,
    n_origins: int = 3,
    min_riders: int = 2,
    prob_threshold: float = 0.60,
    eval_mask_col: str | None = None,
) -> dict[str, Any]:
    """Rolling-origin backtest comparing LightGBM vs SeasonalNaive vs HistoricalMean."""
    df_sorted = df.sort_values("bucket_start").reset_index(drop=True)
    unique_ts = sorted(df_sorted["bucket_start"].unique())
    if len(unique_ts) < 10:
        raise ValueError("Not enough time buckets for rolling-origin backtest")

    # Reserve last 30% of timeline across n_origins rolling windows
    first_eval_pos = int(len(unique_ts) * 0.70)
    eval_ts = unique_ts[first_eval_pos:]
    step = max(1, len(eval_ts) // n_origins)

    y_all: list[npt.NDArray[np.float64]] = []
    p_lgb_all: list[npt.NDArray[np.float64]] = []
    p_naive_all: list[npt.NDArray[np.float64]] = []
    p_hist_all: list[npt.NDArray[np.float64]] = []
    alphas: list[float] = []

    for o in range(n_origins):
        start_i = o * step
        end_i = len(eval_ts) if o == n_origins - 1 else (o + 1) * step
        if start_i >= len(eval_ts):
            break
        origin_ts = eval_ts[start_i]
        horizon_end_ts = eval_ts[min(end_i - 1, len(eval_ts) - 1)]

        train_df = df_sorted[df_sorted["bucket_start"] < origin_ts]
        test_df = df_sorted[
            (df_sorted["bucket_start"] >= origin_ts)
            & (df_sorted["bucket_start"] <= horizon_end_ts)
        ]
        if eval_mask_col and eval_mask_col in test_df.columns:
            test_df = test_df[test_df[eval_mask_col]]
        if len(train_df) == 0 or len(test_df) == 0:
            continue

        naive = SeasonalNaiveBaseline().fit(train_df)
        hist = HistoricalMeanBaseline().fit(train_df)
        lgb_model = LightGBMPoissonForecaster(
            hyperparameters=hyperparameters or LightGBMPoissonForecaster().hyperparameters
        ).fit(train_df)

        y_all.append(test_df["count"].to_numpy(dtype=np.float64))
        p_naive_all.append(naive.predict(test_df))
        p_hist_all.append(hist.predict(test_df))
        p_lgb_all.append(lgb_model.predict(test_df))
        alphas.append(lgb_model.dispersion_alpha)

    y_cat = np.concatenate(y_all)
    p_lgb = np.concatenate(p_lgb_all)
    p_naive = np.concatenate(p_naive_all)
    p_hist = np.concatenate(p_hist_all)
    mean_alpha = float(np.mean(alphas)) if alphas else 0.0

    lgb_metrics = compute_metrics(
        y_cat,
        p_lgb,
        min_riders=min_riders,
        prob_threshold=prob_threshold,
        dispersion_alpha=mean_alpha,
    )
    naive_metrics = compute_metrics(
        y_cat, p_naive, min_riders=min_riders, prob_threshold=prob_threshold
    )
    hist_metrics = compute_metrics(
        y_cat, p_hist, min_riders=min_riders, prob_threshold=prob_threshold
    )

    return {
        "n_eval_rows": int(len(y_cat)),
        "dispersion_alpha": round(mean_alpha, 4),
        "lightgbm_poisson": lgb_metrics.to_dict(),
        "baseline_seasonal_naive": naive_metrics.to_dict(),
        "baseline_historical_mean": hist_metrics.to_dict(),
    }


def passes_promotion_gate(
    backtest_report: dict[str, Any], promotion_margin: float = 0.10
) -> tuple[bool, str]:
    """Candidate passes iff its Poisson deviance beats best baseline by >= margin."""
    lgb_dev = float(backtest_report["lightgbm_poisson"]["poisson_deviance"])
    naive_dev = float(backtest_report["baseline_seasonal_naive"]["poisson_deviance"])
    hist_dev = float(backtest_report["baseline_historical_mean"]["poisson_deviance"])
    best_baseline_dev = min(naive_dev, hist_dev)

    required_max = best_baseline_dev * (1.0 - promotion_margin)
    if lgb_dev <= required_max:
        improvement = (best_baseline_dev - lgb_dev) / max(1e-9, best_baseline_dev)
        msg = (
            f"Passed: Poisson deviance {lgb_dev:.4f} beats best baseline "
            f"{best_baseline_dev:.4f} by {improvement:.1%}"
        )
        return True, msg
    msg = (
        f"Failed: Poisson deviance {lgb_dev:.4f} did not beat best baseline "
        f"{best_baseline_dev:.4f} by >= {promotion_margin:.0%}"
    )
    return False, msg
