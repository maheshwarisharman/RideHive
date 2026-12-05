# Model Card: RideHive Demand Forecaster (`lightgbm_poisson`)

> **SYNTHETIC DATA CAVEAT (READ FIRST):** During initial cold-start bootstrap (< 4 weeks of real usage data), this model is trained exclusively on **SYNTHETIC** observations generated from parametric scenario assumptions in `services/ai/sim/scenarios/campus_default.yaml`. Accuracy measured on synthetic holdouts demonstrates pipeline correctness and signal recovery only — **it is NOT real-world accuracy.**

---

## 1. Intended Use
- **Primary use**: Predict expected ride request counts ($\lambda$) per `(hotspot, direction, 30-minute bucket)` over the next **72 hours** (refreshed every 3 hours) in `Asia/Kolkata` (IST).
- **Downstream consumer**: Proactive pool formation (`run_proactive_job`) creates `status='suggested'` pools when $P(N \ge \text{min\_riders}) \ge 0.60$.
- **Out of scope**: Individual user propensity modeling, dynamic surge pricing, live-traffic ETA prediction, or multi-city generalization.

## 2. Target & Demand Censoring Mitigation
- Forecasts **all ride request intents** (`open`, `proposed`, `matched`, `cancelled`, `expired` in `public.ride_requests`, excluding `profiles.is_internal = true`), NOT completed pools alone, to avoid demand censoring when requests fail to match.

## 3. Data & Transition Phases
| Phase | Real Data Volume | Training Composition | Evaluation Holdout | Bootstrap Guard |
|---|---|---|---|---|
| **A: Bootstrap** | `< 4 weeks` | 100% `SYNTHETIC` | Synthetic time-ordered split | **ON** (pushes only to users with real signal) |
| **B: Blend** | `4 – 12 weeks` | Real (weight 1.0) + Synthetic (decays 1.0 → 0.1) | **Real-data holdout only** | OFF once real model promoted |
| **C: Real** | `>= 12 weeks` | 100% real `ride_requests` | **Real-data holdout only** | OFF |

## 4. Features (Zero Leakage)
- **IST Calendar**: `ist_hour`, `ist_minute`, `bucket_of_day`, `weekday`, `is_weekend`, `is_holiday`, `is_day_before_holiday`, `is_long_weekend`, `in_exam_period`, `days_since_exam_end`, `days_to_next_semester_break_start`, `days_since_semester_break_end`.
- **Spatial (categorical)**: `hotspot_name`, `direction` (`from_campus` / `to_campus`), `hotspot_kind`.
- **Lags (>= 7 days prior)**: `lag_1w`, `lag_2w`, `rolling_4w_mean` (strictly prior to the 72h forecast window).

## 5. Model Architecture & Tail Probabilities
- **Algorithm**: LightGBM Regressor with `objective="poisson"` and native categorical handling.
- **Baselines**: (a) Seasonal Naive (`t - 7d`), (b) Historical Group Mean by `(hotspot, direction, weekday, bucket_of_day)`.
- **Over-dispersion**: Method-of-moments dispersion $\hat{\alpha}$ estimated on training residuals; when $\hat{\alpha} > 0.05$, tail probabilities $P(N \ge k)$ use a Negative Binomial distribution instead of pure Poisson.

## 6. Evaluation & Promotion Gates
- Evaluated via time-ordered rolling-origin backtests (never random splits) on: MAE, RMSE, Poisson deviance, precision/recall at $P(N \ge 2) \ge 0.60$, and binned calibration ECE.
- **Promotion gate**: Candidate is promoted to `active` only if its Poisson deviance beats the best baseline by at least `promotion_margin` (default **10%**) on real data.
- **Fallback**: If no active model exists or SHA-256 verification fails, forecasting falls back to Historical Group Mean and marks `data_source = 'baseline_fallback'`.
