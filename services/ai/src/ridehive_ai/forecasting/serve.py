"""Forecasting jobs: aggregate real demand, retrain with phases A/B/C, forecast 72h, accuracy."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any, Literal

import numpy as np

from ridehive_ai.config.settings import ConfigCache, EnvSettings, ForecastingConfig
from ridehive_ai.db.connection import Database, claim_run_key, load_runtime_config
from ridehive_ai.forecasting.backtest import passes_promotion_gate, run_rolling_origin_backtest
from ridehive_ai.forecasting.baselines import HistoricalMeanBaseline
from ridehive_ai.forecasting.features import build_feature_dataframe
from ridehive_ai.forecasting.model import LightGBMPoissonForecaster, tune_lightgbm_time_series_cv
from ridehive_ai.forecasting.registry import ModelRegistry
from ridehive_ai.forecasting.synthetic import CalendarEvent
from ridehive_ai.geo.utils import iter_ist_buckets
from ridehive_ai.logging_config import get_logger

logger = get_logger(__name__)

DataSource = Literal["synthetic", "blended", "real", "baseline_fallback"]


def determine_data_phase(real_weeks: float, cfg: ForecastingConfig) -> DataSource:
    """Determine bootstrap/blend/real phase from weeks of real data (Section 7.6)."""
    if real_weeks < cfg.blend_start_weeks:
        return "synthetic"
    if real_weeks < cfg.real_only_weeks:
        return "blended"
    return "real"


def compute_synthetic_blend_weight(real_weeks: float, cfg: ForecastingConfig) -> float:
    """Smoothly down-weight synthetic observations from 1.0 down to 0.1 during Phase B."""
    if real_weeks < cfg.blend_start_weeks:
        return 1.0
    if real_weeks >= cfg.real_only_weeks:
        return 0.0
    span = max(1.0, float(cfg.real_only_weeks - cfg.blend_start_weeks))
    progress = (real_weeks - cfg.blend_start_weeks) / span
    return max(0.1, round(1.0 - 0.9 * progress, 3))


def _load_calendar_events(conn: Any) -> list[CalendarEvent]:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT kind, start_date, end_date, label, is_sample "
            "FROM public.academic_calendar_events"
        )
        return [
            CalendarEvent(
                kind=r["kind"],
                start_date=r["start_date"],
                end_date=r["end_date"],
                label=r["label"],
                is_sample=bool(r["is_sample"]),
            )
            for r in cur.fetchall()
        ]


def run_aggregate_demand_job(db: Database, bucket_minutes: int = 30) -> dict[str, Any]:
    """Aggregate real ride_requests (excluding internal accounts) into demand_observations."""
    with db.connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                WITH bucketed AS (
                  SELECT
                    rr.hotspot_id,
                    rr.other_cell,
                    rr.direction,
                    (
                      date_trunc('hour', rr.preferred_departure AT TIME ZONE 'Asia/Kolkata')
                      + make_interval(
                          mins => (
                            EXTRACT(
                              MINUTE FROM rr.preferred_departure AT TIME ZONE 'Asia/Kolkata'
                            )::int / %s
                          ) * %s
                        )
                    ) AT TIME ZONE 'Asia/Kolkata' AS bucket_start,
                    COUNT(*)::int AS cnt
                  FROM public.ride_requests rr
                  JOIN public.profiles pr ON pr.id = rr.user_id
                  WHERE pr.is_internal = false
                    AND (rr.hotspot_id IS NOT NULL OR rr.other_cell IS NOT NULL)
                  GROUP BY 1, 2, 3, 4
                )
                INSERT INTO ml.demand_observations (
                  hotspot_id, other_cell, direction, bucket_start, count, source
                )
                SELECT hotspot_id, other_cell, direction, bucket_start, cnt, 'real'
                FROM bucketed
                ON CONFLICT (COALESCE(hotspot_id::text, other_cell), direction, bucket_start)
                WHERE source = 'real'
                DO UPDATE SET count = EXCLUDED.count
                """,
                (bucket_minutes, bucket_minutes),
            )
            upserted = cur.rowcount
        conn.commit()
    return {"status": "completed", "buckets_upserted": int(upserted)}


def train_and_maybe_promote(
    db: Database,
    env: EnvSettings,
    cfg_cache: ConfigCache,
    auto_promote: bool = True,
) -> dict[str, Any]:
    """Train LightGBM Poisson model, run rolling-origin backtest, and apply promotion gate."""
    cfg = load_runtime_config(db, cfg_cache, env)
    registry = ModelRegistry(db, env)

    with db.connection() as conn:
        events = _load_calendar_events(conn)
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                  COALESCE(l.name, d.other_cell) AS hotspot_name,
                  COALESCE(l.type, 'other') AS hotspot_kind,
                  d.direction,
                  d.bucket_start,
                  d.count,
                  d.source
                FROM ml.demand_observations d
                LEFT JOIN public.locations l ON l.id = d.hotspot_id
                ORDER BY d.bucket_start ASC
                """
            )
            obs_rows = list(cur.fetchall())

    if not obs_rows:
        return {"status": "skipped_no_data"}

    real_rows = [r for r in obs_rows if r["source"] == "real"]
    synth_rows = [r for r in obs_rows if r["source"] == "synthetic"]

    real_weeks = 0.0
    if len(real_rows) >= 2:
        span_s = (real_rows[-1]["bucket_start"] - real_rows[0]["bucket_start"]).total_seconds()
        real_weeks = max(0.0, span_s / (7 * 24 * 3600))

    phase = determine_data_phase(real_weeks, cfg.forecasting)
    synth_weight = compute_synthetic_blend_weight(real_weeks, cfg.forecasting)

    selected_rows: list[dict[str, Any]] = []
    if phase == "synthetic":
        for r in synth_rows:
            selected_rows.append({**r, "sample_weight": 1.0, "is_real": False})
    elif phase == "blended":
        for r in synth_rows:
            selected_rows.append({**r, "sample_weight": synth_weight, "is_real": False})
        for r in real_rows:
            selected_rows.append({**r, "sample_weight": 1.0, "is_real": True})
    else:
        for r in real_rows:
            selected_rows.append({**r, "sample_weight": 1.0, "is_real": True})

    if not selected_rows:
        return {"status": "skipped_no_phase_rows", "phase": phase}

    feat_df = build_feature_dataframe(
        selected_rows,
        calendar_events=events,
        bucket_minutes=cfg.forecasting.time_bucket_minutes,
    )
    feat_df["is_real"] = [bool(r["is_real"]) for r in selected_rows]

    best_params, cv_dev = tune_lightgbm_time_series_cv(feat_df)
    eval_mask = "is_real" if phase in ("blended", "real") else None
    backtest_report = run_rolling_origin_backtest(
        feat_df,
        hyperparameters=best_params,
        eval_mask_col=eval_mask,
        prob_threshold=cfg.forecasting.suggest_prob_threshold,
    )

    final_model = LightGBMPoissonForecaster(hyperparameters=best_params).fit(feat_df)
    data_comp = {
        "phase": phase,
        "data_source": phase,
        "real_rows": len(real_rows),
        "synthetic_rows": len(synth_rows),
        "real_weeks": round(real_weeks, 2),
        "synthetic_weight": synth_weight,
        "cv_poisson_deviance": round(cv_dev, 4) if np.isfinite(cv_dev) else None,
    }
    note = (
        "SYNTHETIC-ONLY bootstrap model; synthetic accuracy is NOT real accuracy."
        if phase == "synthetic"
        else f"Trained in {phase} phase with {len(real_rows)} real rows."
    )
    version_id = registry.register_candidate(
        final_model,
        algorithm="lightgbm_poisson",
        data_composition=data_comp,
        metrics=backtest_report,
        notes=note,
    )

    promoted = False
    gate_reason = "Manual promotion required"
    if phase == "synthetic":
        # Bootstrap mode: promote synthetic pipeline candidate if it beats naive baseline
        passed, gate_reason = passes_promotion_gate(backtest_report, promotion_margin=0.01)
        if auto_promote and passed:
            registry.promote(version_id)
            promoted = True
    else:
        passed, gate_reason = passes_promotion_gate(
            backtest_report, promotion_margin=cfg.forecasting.promotion_margin
        )
        if auto_promote and passed:
            registry.promote(version_id)
            promoted = True

    return {
        "status": "completed",
        "version_id": version_id,
        "phase": phase,
        "promoted": promoted,
        "gate_reason": gate_reason,
        "metrics": backtest_report,
    }


def run_forecast_job(
    db: Database,
    env: EnvSettings,
    cfg_cache: ConfigCache,
    run_key: str,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """Generate 72h ahead 30-minute forecasts into ml.demand_forecasts."""
    cfg = load_runtime_config(db, cfg_cache, env)
    registry = ModelRegistry(db, env)
    now = now_utc or datetime.now(UTC)
    horizon_end = now + timedelta(hours=cfg.forecasting.forecast_horizon_hours)
    buckets = iter_ist_buckets(now, horizon_end, cfg.forecasting.time_bucket_minutes)

    with db.connection() as conn:
        run_id = claim_run_key(conn, "forecast_runs", run_key)
        if run_id is None:
            conn.commit()
            return {"status": "skipped_duplicate", "run_key": run_key}

        events = _load_calendar_events(conn)
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id::text AS id, name, type FROM public.locations WHERE is_campus = false"
            )
            hotspots = list(cur.fetchall())

            # Load recent 4 weeks of observations for lag_1w / lag_2w / rolling_4w_mean
            cur.execute(
                """
                SELECT l.name AS hotspot_name, d.direction, d.bucket_start, d.count,
                       l.type AS hotspot_kind, d.source
                FROM ml.demand_observations d
                JOIN public.locations l ON l.id = d.hotspot_id
                WHERE d.bucket_start >= %s - interval '35 days'
                """,
                (now,),
            )
            hist_rows = list(cur.fetchall())
        conn.commit()

    active = registry.load_active_model()
    model_version_id: str | None = None
    data_source: DataSource = "baseline_fallback"
    dispersion_alpha = 0.0
    model_obj: LightGBMPoissonForecaster | None = None

    if active is not None:
        meta, model_obj = active
        model_version_id = str(meta["id"])
        dc = meta.get("data_composition") or {}
        ds = str(dc.get("data_source", "synthetic"))
        data_source = ds if ds in ("synthetic", "blended", "real") else "synthetic"  # type: ignore[assignment]
        dispersion_alpha = model_obj.dispersion_alpha
    else:
        logger.warning("no_active_model_using_historical_mean_baseline_fallback")

    history_lookup: dict[tuple[str, str, datetime], float] = {}
    for hr in hist_rows:
        # Prefer real over synthetic if both exist for same key
        key = (str(hr["hotspot_name"]), str(hr["direction"]), hr["bucket_start"])
        if key not in history_lookup or hr["source"] == "real":
            history_lookup[key] = float(hr["count"])

    pred_inputs: list[dict[str, Any]] = []
    meta_rows: list[tuple[str, str, datetime]] = []
    for h in hotspots:
        for direction in ("from_campus", "to_campus"):
            for b in buckets:
                pred_inputs.append({
                    "hotspot_name": h["name"],
                    "hotspot_kind": h["type"],
                    "direction": direction,
                    "bucket_start": b,
                })
                meta_rows.append((h["id"], direction, b))

    if not pred_inputs:
        return {"status": "skipped_no_hotspots", "run_key": run_key}

    pred_df = build_feature_dataframe(
        pred_inputs,
        calendar_events=events,
        history_lookup=history_lookup,
        bucket_minutes=cfg.forecasting.time_bucket_minutes,
    )

    if model_obj is not None:
        expected = model_obj.predict(pred_df)
    elif hist_rows:
        hist_df = build_feature_dataframe(
            hist_rows, calendar_events=events, history_lookup=history_lookup
        )
        baseline = HistoricalMeanBaseline().fit(hist_df)
        expected = baseline.predict(pred_df)
    else:
        expected = np.full(len(pred_df), 0.15, dtype=np.float64)

    with db.connection() as conn:
        with conn.cursor() as cur:
            upsert_rows = [
                (
                    hid,
                    direction,
                    b_start,
                    float(exp_val),
                    dispersion_alpha,
                    model_version_id,
                    data_source,
                    run_id,
                )
                for (hid, direction, b_start), exp_val in zip(meta_rows, expected, strict=True)
            ]
            cur.executemany(
                """
                INSERT INTO ml.demand_forecasts (
                  hotspot_id, direction, bucket_start, expected_requests,
                  dispersion_alpha, model_version_id, data_source, forecast_run_id, generated_at
                ) VALUES (%s::uuid, %s, %s, %s, %s, %s::uuid, %s, %s::uuid, now())
                ON CONFLICT (hotspot_id, direction, bucket_start)
                DO UPDATE SET
                  expected_requests = EXCLUDED.expected_requests,
                  dispersion_alpha = EXCLUDED.dispersion_alpha,
                  model_version_id = EXCLUDED.model_version_id,
                  data_source = EXCLUDED.data_source,
                  forecast_run_id = EXCLUDED.forecast_run_id,
                  generated_at = now()
                """,
                upsert_rows,
            )
            cur.execute(
                """
                UPDATE public.forecast_runs
                SET finished_at = now(),
                    model_version_id = %s::uuid,
                    data_source = %s,
                    buckets_written = %s,
                    status = 'completed'
                WHERE id = %s::uuid
                """,
                (model_version_id, data_source, len(upsert_rows), run_id),
            )
        conn.commit()

    return {
        "status": "completed",
        "run_key": run_key,
        "run_id": run_id,
        "data_source": data_source,
        "model_version_id": model_version_id,
        "buckets_written": len(upsert_rows),
    }


def run_accuracy_job(db: Database, env: EnvSettings, cfg_cache: ConfigCache) -> dict[str, Any]:
    """Compare past forecasts against actual real observations and flag MAE degradation."""
    cfg = load_runtime_config(db, cfg_cache, env)
    with db.connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO ml.forecast_accuracy (
                  hotspot_id, direction, bucket_start, predicted, actual,
                  baseline_predicted, model_version_id, evaluated_at
                )
                SELECT
                  df.hotspot_id,
                  df.direction,
                  df.bucket_start,
                  df.expected_requests AS predicted,
                  COALESCE(obs.count, 0) AS actual,
                  COALESCE(
                    (
                      SELECT AVG(prev.count)
                      FROM ml.demand_observations prev
                      WHERE prev.hotspot_id = df.hotspot_id
                        AND prev.direction = df.direction
                        AND prev.source = 'real'
                        AND EXTRACT(DOW FROM prev.bucket_start AT TIME ZONE 'Asia/Kolkata')
                            = EXTRACT(DOW FROM df.bucket_start AT TIME ZONE 'Asia/Kolkata')
                        AND EXTRACT(HOUR FROM prev.bucket_start AT TIME ZONE 'Asia/Kolkata')
                            = EXTRACT(HOUR FROM df.bucket_start AT TIME ZONE 'Asia/Kolkata')
                        AND prev.bucket_start < df.bucket_start
                    ),
                    0.25
                  ) AS baseline_predicted,
                  df.model_version_id,
                  now()
                FROM ml.demand_forecasts df
                LEFT JOIN ml.demand_observations obs
                  ON obs.hotspot_id = df.hotspot_id
                 AND obs.direction = df.direction
                 AND obs.bucket_start = df.bucket_start
                 AND obs.source = 'real'
                WHERE df.bucket_start < now() - interval '30 minutes'
                  AND df.bucket_start >= now() - interval '7 days'
                  AND df.model_version_id IS NOT NULL
                ON CONFLICT (hotspot_id, direction, bucket_start, model_version_id)
                DO UPDATE SET
                  predicted = EXCLUDED.predicted,
                  actual = EXCLUDED.actual,
                  baseline_predicted = EXCLUDED.baseline_predicted,
                  evaluated_at = now()
                """
            )
            evaluated = cur.rowcount

            # Check consecutive-day MAE degradation
            cur.execute(
                """
                SELECT
                  (bucket_start AT TIME ZONE 'Asia/Kolkata')::date AS day_ist,
                  AVG(ABS(predicted - actual)) AS model_mae,
                  AVG(ABS(COALESCE(baseline_predicted, 0.25) - actual)) AS base_mae
                FROM ml.forecast_accuracy
                WHERE bucket_start >= now() - interval '7 days'
                GROUP BY 1
                ORDER BY 1 DESC
                LIMIT %s
                """,
                (cfg.forecasting.degradation_consecutive_days,),
            )
            daily = list(cur.fetchall())
        conn.commit()

    ratio = cfg.forecasting.degradation_mae_ratio
    degraded = (
        len(daily) >= cfg.forecasting.degradation_consecutive_days
        and all(
            float(d["model_mae"]) > ratio * max(1e-4, float(d["base_mae"]))
            for d in daily
        )
    )
    if degraded:
        logger.warning("forecast_mae_degradation_detected", consecutive_days=len(daily))

    return {
        "status": "completed",
        "rows_evaluated": int(evaluated),
        "degradation_alert": degraded,
    }
