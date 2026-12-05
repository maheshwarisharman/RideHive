# 01 - Implementation Plan (`docs/ai/01-plan.md`)

Date: 2026-12-05
Branch: `feature/ai-forecasting-matching`

---

## 1. Milestones (aligned with Section 15 of `docs/AI_fEatures.md`)

| Milestone | Scope | Key Deliverables & Verification |
|---|---|---|
| **M0** | Recon, Plan & Decisions | `docs/ai/00-recon.md`, `docs/ai/01-plan.md`, initial ADRs in `docs/ai/decisions/`. |
| **M1** | Database Schema, Seeds & Tests | Migration(s) extending `locations`, `profiles`, `pools`, `pool_members`, `notification_prefs`; adding `academic_calendar_events`, `fare_config`, `fare_observations`, `ride_requests`, `nudges`, `matching_runs`, `forecast_runs`, `ai_config`, `ml.*` schema, exclusion constraint, women-only DB trigger, all `rpc_*` functions, `pg_cron`/`pg_net` hooks, `supabase/seed_ai.sql` (sample calendar & placeholder fare config), and pgTAP + Python Postgres concurrency/RLS tests. |
| **M2** | AI Service Skeleton, Routing & Fare | `services/ai/` with `pyproject.toml` (Python 3.11+, pinned deps: FastAPI, Pydantic Settings, psycopg, LightGBM, OR-Tools, httpx, Hypothesis, ruff, mypy/pyright, pytest), `docker-compose.yml` (OSRM profile + local Postgres/PostGIS + AI service), `RoutingProvider` (OSRM + cached TTL + flagged haversine fallback), `fare` module (paise & INR consistency, proportional/equal split, saving threshold, Hypothesis property tests), `.env.example`, GitHub Actions CI workflow updates. |
| **M3** | Detour-Aware Matching Engine | `ridehive_ai/matching/`: constraints (capacity, windows, detour limits, women-only, blocklist), exact route evaluation (brute-force precedence-valid orderings up to 4 riders with dwell time and lower-bound pruning), pairwise shareability graph, group growth, OR-Tools CP-SAT set packing with greedy warm-start & timeout fallback, incremental insertion, proposal creation/expiry/cooldown, advisory locking & compare-and-set concurrency, exhaustive cross-check (n <= 8), Hypothesis property tests, 300-request benchmark. |
| **M4** | Synthetic Data Generator | `ridehive_ai/forecasting/synthetic.py`, `sim/scenarios/campus_default.yaml`, deterministic seeded generation (negative binomial, calendar/weekday/TOD profiles, request-level records in files/memory only), `ml.synthetic_runs` manifest, hash determinism tests, `purge-synthetic` CLI command. |
| **M5** | Demand Forecasting Pipeline | `ridehive_ai/forecasting/`: IST calendar/spatial/lag features (zero leakage), baselines (seasonal naive + historical group mean), LightGBM Poisson + NB dispersion tail, rolling-origin backtest, calibration check, promotion gates, Supabase Storage/local artifact registry with SHA-256, `train`/`promote`/`rollback`/`list` CLI, `docs/ai/model-card.md`. |
| **M6** | Proactive Pool Formation | `proactive` job (48h horizon, `P(N >= min_riders) >= 0.6`, deduplication/update/expiry), audience heuristic ranking, bootstrap guard (`data_source='synthetic'` requires real user signal for push), feed visibility rules. |
| **M7** | Nudge Engine & Delivery | Counterfactual shift evaluation (`+15, +30, -15, -30`), `join_suggested_pool` and `invite_to_open_pool`, strict policy (daily cap 2, quiet hours 22:00–07:00 IST, 6h route cooldown, suppression, dedupe), structured payloads, Expo push delivery + receipt cleanup, send-time and `rpc_accept_nudge` re-validation, `aggregate-demand`, `retrain`, `accuracy` jobs & FastAPI endpoints. |
| **M8** | Mobile UI & Tests | Follow existing `tokens.ts` & `components/ui/`: Home "Suggested for you", Request creation with flexibility & women-only & Realtime matching state, Proposal screen with live expiry countdown, Nudge bottom sheet with deterministic template module, Notification settings with route suppression restore, Pool detail lifecycle + chat system message integration, Developer-only "AI insights" screen behind feature flag. Strict TS (0 `any`), Jest + RNTL tests, fix RN 0.88 Jest preset mapping. |
| **M9** | Simulation & Evaluation | `services/ai/sim/`: chronological replay (Baseline FCFS vs Optimised Matching vs Matching + Nudges across low/medium/high acceptance sensitivity), 20+ seeds with 95% CI, CSV outputs, charts, `docs/ai/evaluation-report.md` with honest synthetic caveats and forecasting backtest results. |
| **M10** | Hardening & Docs | Security & privacy review, 300-request p50/p95 benchmark, `docs/ai/runbook.md`, `docs/ai/CHANGELOG.md`, full CI pass, final verification report. |

---

## 2. Planned Deviations from Brief (with Reasons)

1. **Mobile app directory (`app/` vs `apps/mobile/`)**: Existing repository uses `app/` for Expo React Native. All mobile code stays in `app/` to preserve project paths and CI.
2. **Place reference table (`public.locations` vs `campus_places`)**: `public.locations` already exists and is seeded with 17 Delhi-NCR / BMU coordinates. We extend `public.locations` (`radius_m`, `verified`) instead of creating a duplicate table.
3. **Monetary units (paise in DB)**: Existing `pools` and `settlements` store integer paise (ADR-003). All new Postgres fare columns use integer paise (`*_paise`), while Python config/metrics clearly distinguish INR (`min_saving_inr`) vs paise (`* 100`).
4. **Notification prefs table (`public.notification_prefs`)**: Existing table `notification_prefs` is extended with nudge toggles and `suppressed_routes` instead of creating a second `notification_preferences` table.
5. **Women-only eligibility field on `profiles`**: Existing `profiles` has no gender column. Rather than collecting an unnecessary sensitive gender string, we add `women_only_eligible boolean NOT NULL DEFAULT false` (recorded in ADR-001).

---

## 3. Risks & Mitigations

- **Local Postgres/Docker unavailability**: Docker daemon was not running at recon time. Mitigation: author all SQL migrations and tests cleanly; use local Postgres (`initdb` / Docker PostGIS when started) or ask user to start Docker Desktop before M1/M10 live DB verification if needed.
- **Jest + RN 0.88 `react-private-interface`**: Pre-existing failure in `components.test.tsx`. Mitigation: add explicit `moduleNameMapper` entry in `app/jest.config.js` so all RNTL component tests run cleanly in CI.
- **OSRM local map data**: OSRM requires a regional `.osm.pbf` extract (Haryana/Delhi-NCR). Mitigation: provide a `docker-compose.yml` profile with clear Geofabrik download/prep commands in `docs/ai/runbook.md`, and keep flagged haversine fallback strictly disabled for real matching proposals unless explicitly allowed in config.
