# RideHive AI Evaluation Report (SYNTHETIC & SIMULATION ONLY)

> **IMPORTANT DISCLOSURE:** Every demand count, rider trajectory, fare saving, and nudge acceptance curve in this report comes from **SYNTHETIC** assumptions configured in `services/ai/sim/scenarios/campus_default.yaml` using `HaversineRoutingProvider` fallback geometry and placeholder INR tariff constants (`base=₹50, per_km=₹14, per_min=₹1.5`). None of these numbers are real measurements.

## 1. Experiment Setup

- **Scenario:** `campus_default` (BMU campus + 14 Delhi-NCR hotspots)
- **Replay Window:** 7 days per seed, replayed chronologically in 5-min ticks
- **Random Seeds:** 20 independent seeds (`seed = 0..19`), reported as mean and 95% confidence interval (`mean ± 1.96 * SD / sqrt(n)`)
- **Dispatch Policies Evaluated:**
  - **A. Baseline (FCFS):** Immediate first-come-first-served insertion into first compatible waiting pool (no batch optimisation, no nudges).
  - **B. Optimised Matching:** Periodic 5-minute shareability clique enumeration + OR-Tools CP-SAT set packing (detour <= min(12 min, 30%), savings >= max(₹20, 10%), women-only strictly enforced).
  - **C. Optimised Matching + Shift Nudges (Sensitivity Range):** Evaluates counterfactual `±15 / ±30 min` shifts (savings >= max(₹25, 15%), quiet hours 22:00-07:00 IST, daily cap=2) under **three assumed rider acceptance curves** (`low`, `medium`, `high`). Because nudge acceptance is unobserved behavior, results are reported strictly as a sensitivity range (`low` to `high`).

## 2. Matching & Nudge Policy Comparison (Mean [95% CI])

| Policy | Match Rate | Avg Saving (INR) | Avg Saving (%) | Avg Detour | Avg Abs Shift | Pool Fill Rate | Nudges Accepted / Sent | Runtime / Seed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A. Baseline (FCFS) | 82.5% [81.9, 83.1] | 413.3 INR [408.1, 418.5] | 41.9% [41.3, 42.4] | 1.5 min [1.5, 1.6] | 11.2 min [11.0, 11.4] | 80.5% [79.7, 81.2] | N/A | 199 ms [189, 209] |
| B. Optimised Matching | 84.3% [83.7, 85.0] | 411.9 INR [407.9, 415.8] | 41.6% [41.2, 42.0] | 1.4 min [1.4, 1.5] | 11.0 min [10.8, 11.1] | 84.4% [83.7, 85.0] | N/A | 410 ms [390, 430] |
| C1. + Nudges (Low) | 85.3% [84.7, 85.9] | 419.4 INR [414.7, 424.1] | 42.4% [42.0, 42.8] | 1.5 min [1.4, 1.5] | 11.0 min [10.8, 11.1] | 86.1% [85.5, 86.7] | 39.5 / 123.2 | 550 ms [523, 577] |
| C2. + Nudges (Medium) | 86.4% [85.7, 87.1] | 424.6 INR [419.8, 429.3] | 42.9% [42.5, 43.4] | 1.5 min [1.4, 1.5] | 11.0 min [10.9, 11.1] | 87.0% [86.5, 87.5] | 74.8 / 121.3 | 518 ms [499, 537] |
| C3. + Nudges (High) | 87.0% [86.3, 87.6] | 427.2 INR [422.5, 431.8] | 43.2% [42.8, 43.6] | 1.5 min [1.4, 1.5] | 11.0 min [10.9, 11.2] | 87.7% [87.2, 88.2] | 99.5 / 119.8 | 508 ms [485, 532] |

- On this synthetic scenario, Optimised batch matching lifts match rate from **82.5%** (FCFS) to **84.3%**.
- Adding counterfactual shift nudges yields a **sensitivity range of 85.3% (low acceptance assumption) to 87.0% (high acceptance assumption)**.

![Match Rate Comparison](./charts/match_rate_comparison.png)

![Savings and Detour](./charts/savings_and_detour.png)

## 3. Demand Forecasting Rolling-Origin Backtest (SYNTHETIC DATA)

- Evaluated over 16 weeks of synthetic demand (`14` hotspots x `2` directions x `30-min` IST buckets) with `3` rolling-origin cutoffs (last 30% of timeline) and zero leakage (`lag >= 7d`).
- Negative Binomial dispersion estimate (`alpha`): `0.0000`. Promotion gate passed against both baselines: `True (Passed: Poisson deviance 0.3653 beats best baseline 0.6163 by 40.7%)`.

| Model | MAE | RMSE | Poisson Deviance | Precision@P>=0.60 | Recall@P>=0.60 | Calibration ECE |
| --- | --- | --- | --- | --- | --- | --- |
| `lightgbm_poisson` | 0.1386 | 0.3030 | 0.3653 | 0.000 | 0.000 | 0.0025 |
| `baseline_seasonal_naive` | 0.1417 | 0.4223 | 1.3173 | 0.097 | 0.016 | 0.0267 |
| `baseline_historical_mean` | 0.1381 | 0.3132 | 0.6163 | 0.000 | 0.000 | 0.0005 |

![Forecast Backtest Comparison](./charts/forecast_backtest_comparison.png)

## 4. Known Limitations & Threats to Validity

1. **Synthetic demand assumptions:** Request arrival rates, time-of-day peaks, Friday outbound spikes, exam/break calendar multipliers, and women-only ratios are authored assumptions in `campus_default.yaml`. Real patterns will differ.
2. **Nudge acceptance is uncalibrated:** The `low`, `medium`, and `high` acceptance probability functions are assumed parametric curves (`P(accept)` rising with INR saving and falling with shift minutes). Real elasticity needs telemetry.
3. **Routing geometry:** Offline simulation uses `HaversineRoutingProvider` (`circuity=1.35`, `32 km/h`) rather than live OSRM road travel times.
4. **Placeholder fare tariff:** Monetary savings depend on placeholder rates (`base=₹50, per_km=₹14, per_min=₹1.5`) until calibrated via `fare_observations`.
5. **Static behavior during wait:** Simulated riders do not cancel mid-wait or manually accept competing user-created pools.

## 5. Reproduction Command

```bash
cd services/ai && .venv/bin/python -m sim.run --scenario sim/scenarios/campus_default.yaml --seeds 20 --days 7
```
