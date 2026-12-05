"""Demand forecasting package."""

from ridehive_ai.forecasting.backtest import (
    compute_metrics,
    passes_promotion_gate,
    run_rolling_origin_backtest,
)
from ridehive_ai.forecasting.baselines import HistoricalMeanBaseline, SeasonalNaiveBaseline
from ridehive_ai.forecasting.features import ALL_FEATURE_COLS, build_feature_dataframe
from ridehive_ai.forecasting.model import (
    LightGBMPoissonForecaster,
    prob_at_least,
    tune_lightgbm_time_series_cv,
)
from ridehive_ai.forecasting.registry import ModelRegistry
from ridehive_ai.forecasting.synthetic import (
    CalendarEvent,
    generate_synthetic_data,
    load_scenario,
)

__all__ = [
    "ALL_FEATURE_COLS",
    "CalendarEvent",
    "HistoricalMeanBaseline",
    "LightGBMPoissonForecaster",
    "ModelRegistry",
    "SeasonalNaiveBaseline",
    "build_feature_dataframe",
    "compute_metrics",
    "generate_synthetic_data",
    "load_scenario",
    "passes_promotion_gate",
    "prob_at_least",
    "run_rolling_origin_backtest",
    "tune_lightgbm_time_series_cv",
]
