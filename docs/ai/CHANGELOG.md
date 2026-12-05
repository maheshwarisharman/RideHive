# Changelog — RideHive AI Features

All notable changes for the Demand Forecasting & Detour-Aware Matching initiative on `feature/ai-forecasting-matching`.

## [Unreleased]

### Database & Security (`supabase/`)
- Added `btree_gist` extension and private `ml` schema (locked down from `anon` and `authenticated`).
- Extended `profiles` (`women_only_eligible`, `is_internal`), `locations` (`radius_m`, `verified`), `notification_prefs` (nudge toggles & `suppressed_routes`), `device_tokens` (`is_active`, `last_error`), `pools` (nullable `host_id`, status constraints `suggested`/`proposed`/`departed`, `origin_kind`, `women_only`, `window_start/end`, `proposal_expires_at`, `estimated_total_fare_paise`, `forecast_id`, `matching_run_id`, `hotspot_id`, `direction`), and `pool_members` (`request_id`, `seats`, `detour_minutes`, `shift_minutes`, estimates, `window_range tstzrange`).
- Added 3-layer women-only enforcement (planner + RPC + DB triggers `trg_enforce_women_only_member` and `trg_enforce_women_only_pool_flag`) and active window overlap exclusion constraint `excl_pool_members_no_overlap`.
- Added AI operational tables (`academic_calendar_events`, `fare_config`, `fare_observations`, `ai_config`, `ai_config_audit`, `ride_requests`, `nudges`, `matching_runs`, `forecast_runs`, `ml.*`).
- Implemented atomic `SECURITY DEFINER` RPCs (`rpc_create_ride_request`, `rpc_cancel_ride_request`, `rpc_join_pool`, `rpc_respond_to_proposal`, `rpc_accept_nudge`, `rpc_dismiss_nudge`, `rpc_leave_pool`, `rpc_get_ai_insights`, updated `join_pool`).
- Added seed fixtures (`supabase/seed_ai.sql`) and pgTAP test assertions (`supabase/tests/database.test.sql`).

### AI Service (`services/ai/`)
- Built modular FastAPI + worker CLI service (`ridehive_ai`) with typed Pydantic settings and runtime `ai_config`/`fare_config` DB overrides.
- Implemented routing provider abstraction (`OSRMRoutingProvider` with 4-decimal/time-band TTL cache + explicitly flagged `HaversineRoutingProvider` fallback) and piecewise integer-paise fare/split/calibration module.
- Implemented detour-aware matching engine: `(2n)!/2^n` precedence-valid route evaluation with symmetry breaking & pruning, sweep-line shareability graph + clique growth, OR-Tools CP-SAT set packing with greedy warm-start/fallback, and advisory-locked proposal lifecycle (`open -> proposed`, expiry, cooldowns).
- Implemented deterministic SHA-256 `SYNTHETIC` demand/request generator (`campus_default.yaml`) and `purge_synthetic_run` safety guard.
- Implemented IST calendar/spatial/zero-leakage feature engineering, seasonal & historical baselines, LightGBM Poisson forecaster with NB dispersion + rolling-origin backtesting + promotion gate, and Phase A/B/C forecast/retrain/accuracy orchestration.
- Implemented proactive pool generator with bootstrap guard (`max 3` visible suggestions) and counterfactual shift nudge evaluation, policy enforcement (`daily_push_cap=2`, `6h` cooldown, `22:00-07:00 IST` quiet hours, route suppression), and Expo push delivery.
- Measured 300-request batch matching latency across 5 seeds (`HaversineRoutingProvider`, 3,584–3,617 enumerated groups): `p50 = 6002.9 ms`, `p95 = 6986.3 ms`, `solver_status = FEASIBLE`.

### Mobile UI (`app/`)
- Extended Supabase TS types (`app/src/types/database.ts`), `StatusBadge`, `poolLifecycleService`, `safetyService`, and centralized i18n-ready `aiStrings` & deterministic `renderNudgeCopy` templates.
- Implemented `FlexibilityControl`, `CreateRideRequestModal`, `SuggestedPoolsSection`, `ProposalScreen` (countdown timer & Accept/Decline), `NudgeBottomSheet` (stale recovery & route suppression), Home/Pool/Inbox/Account integrations, and internal gated `AiInsightsScreen` with prominent `SYNTHETIC` banner.
- Added React Native Testing Library unit/component tests (`aiFeatures.test.tsx`).

### Simulation, Testing & Operations (`services/ai/sim/`, `docs/ai/`)
- Built multi-seed chronological policy simulator comparing Baseline (FCFS), Optimised Batch Matching, and Optimised + Nudges (`low`/`medium`/`high` acceptance sensitivity curves) with 95% CIs, CSV exports, PNG charts (`docs/ai/charts/`), and `docs/ai/evaluation-report.md`.
- Added PostgreSQL + PostGIS integration tests (`services/ai/tests/test_db_integration.py`) covering fresh migrations, RLS isolation, `ml` schema lockdown, women-only triggers, window overlap exclusion, concurrent `rpc_join_pool`, and end-to-end batch match + proposal acceptance.
- Added `docs/ai/runbook.md`, `docs/ai/model-card.md`, `docs/ai/00-recon.md`, `docs/ai/01-plan.md`, and ADRs (`docs/ai/decisions/`).
