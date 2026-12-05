"""Tests for IST calendar features, baselines, LightGBM Poisson, backtest, and calibration."""

from __future__ import annotations

from datetime import UTC, date, datetime
from pathlib import Path

from ridehive_ai.forecasting.backtest import passes_promotion_gate, run_rolling_origin_backtest
from ridehive_ai.forecasting.baselines import HistoricalMeanBaseline, SeasonalNaiveBaseline
from ridehive_ai.forecasting.features import build_feature_dataframe
from ridehive_ai.forecasting.model import (
    LightGBMPoissonForecaster,
    prob_at_least,
    tune_lightgbm_time_series_cv,
)
from ridehive_ai.forecasting.synthetic import (
    CalendarEvent,
    generate_synthetic_data,
    load_scenario,
)


def test_ist_calendar_features_boundaries() -> None:
    events = [
        CalendarEvent(
            kind="holiday",
            start_date=date(2026, 12, 7),
            end_date=date(2026, 12, 7),
            label="[SAMPLE] Monday Holiday",
        ),
        CalendarEvent(
            kind="exam_end",
            start_date=date(2026, 12, 1),
            end_date=date(2026, 12, 1),
            label="[SAMPLE] Exam End",
        ),
    ]
    # 2026-12-06 18:00 UTC == 2026-12-06 23:30 IST (Sunday evening, day before Monday holiday)
    # 2026-12-06 18:30 UTC == 2026-12-07 00:00 IST (Monday holiday -> 3-day long weekend!)
    rows = [
        {
            "hotspot_name": "HUDA",
            "hotspot_kind": "metro",
            "direction": "from_campus",
            "bucket_start": datetime(2026, 12, 6, 18, 0, tzinfo=UTC),
            "count": 2,
        },
        {
            "hotspot_name": "HUDA",
            "hotspot_kind": "metro",
            "direction": "from_campus",
            "bucket_start": datetime(2026, 12, 6, 18, 30, tzinfo=UTC),
            "count": 1,
        },
    ]
    df = build_feature_dataframe(rows, events)
    assert df.loc[0, "ist_hour"] == 23
    assert df.loc[0, "ist_minute"] == 30
    assert df.loc[0, "is_day_before_holiday"] == 1
    assert df.loc[0, "is_holiday"] == 0

    assert df.loc[1, "ist_hour"] == 0
    assert df.loc[1, "ist_minute"] == 0
    assert df.loc[1, "is_holiday"] == 1
    assert df.loc[1, "is_long_weekend"] == 1
    assert df.loc[1, "days_since_exam_end"] == 6


def test_poisson_and_negative_binomial_tail_probs() -> None:
    # Brief reference: for min_riders=2, Poisson mean ~2.022 gives P(N >= 2) >= 0.60
    assert abs(prob_at_least(2.02, min_riders=2, dispersion_alpha=0.0) - 0.60) < 0.002
    assert prob_at_least(2.03, min_riders=2, dispersion_alpha=0.0) >= 0.60
    assert prob_at_least(3.11, min_riders=3, dispersion_alpha=0.0) >= 0.60
    # Over-dispersion widens variance, lowering P(N >= 2) at small mean or shifting tail
    p_nb = prob_at_least(2.5, min_riders=2, dispersion_alpha=0.35)
    assert 0.0 < p_nb < 1.0


def test_rolling_origin_backtest_recovers_synthetic_signal() -> None:
    scenario_path = (
        Path(__file__).resolve().parents[1] / "sim" / "scenarios" / "campus_default.yaml"
    )
    scenario = load_scenario(scenario_path)
    # Use 4 hotspots and 6 weeks for a fast, realistic backtest check
    small_scenario = {
        **scenario,
        "history_weeks": 6,
        "hotspots": scenario["hotspots"][:4],
    }
    synth = generate_synthetic_data(small_scenario, seed=42, generate_requests=False)
    rows = [
        {
            "hotspot_name": b.hotspot_name,
            "hotspot_kind": b.hotspot_kind,
            "direction": b.direction,
            "bucket_start": b.bucket_start,
            "count": b.count,
        }
        for b in synth.buckets
    ]
    events = [
        CalendarEvent(
            kind="holiday",
            start_date=date(2026, 11, 15),
            end_date=date(2026, 11, 15),
            label="[SAMPLE] Holiday",
        )
    ]
    df = build_feature_dataframe(rows, events)

    best_params, _ = tune_lightgbm_time_series_cv(df, n_splits=2)
    report = run_rolling_origin_backtest(df, hyperparameters=best_params, n_origins=2)

    lgb_dev = report["lightgbm_poisson"]["poisson_deviance"]
    naive_dev = report["baseline_seasonal_naive"]["poisson_deviance"]
    assert lgb_dev < naive_dev
    assert report["lightgbm_poisson"]["calibration_ece"] < 0.25

    # Baselines can also fit & predict directly
    naive = SeasonalNaiveBaseline().fit(df)
    hist = HistoricalMeanBaseline().fit(df)
    assert len(naive.predict(df)) == len(df)
    assert len(hist.predict(df)) == len(df)

    # Gate helper works cleanly
    passed, _ = passes_promotion_gate(report, promotion_margin=0.01)
    assert isinstance(passed, bool)

    # Model trains cleanly
    model = LightGBMPoissonForecaster(hyperparameters=best_params).fit(df)
    preds = model.predict(df.head(10))
    assert len(preds) == 10
    assert all(p > 0 for p in preds)
