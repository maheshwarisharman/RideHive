# RideHive AI Operations Runbook

## 1. Architecture & Endpoints

- **AI Service (`services/ai`):** FastAPI + worker CLI backed by PostgreSQL + PostGIS (`public.*`, `ml.*`) and OSRM HTTP routing.
- **Health Checks:**
  - `GET /healthz`: Liveness (returns `200`).
  - `GET /readyz`: Checks database connectivity and OSRM routing health (`routing_source` indicates `osrm` vs `fallback`).
- **Authenticated Job Endpoints (`Authorization: Bearer $AI_SERVICE_TOKEN`):**
  - `POST /v1/jobs/matching/run`
  - `POST /v1/jobs/proactive/run`
  - `POST /v1/jobs/nudges/evaluate`
  - `POST /v1/jobs/forecast/run`
  - `POST /v1/jobs/aggregate-demand/run`
  - `POST /v1/jobs/accuracy/run`
  - `POST /v1/jobs/retrain/run`
  - `POST /v1/match/request/{request_id}`
  - `GET /v1/models/active`

## 2. Incident Playbooks

### 2.1 Stale Demand Forecasts
- **Symptoms:** Suggested pools stop appearing beyond current day, or `/v1/models/active` shows old `promoted_at` / stale buckets in `ml.demand_forecasts`.
- **Diagnosis:** Check `public.forecast_runs` for `status = 'failed'` or missing scheduled runs. Verify `pg_cron` (`cron.job_run_details`) or external scheduler logs.
- **Mitigation:**
  ```bash
  cd services/ai && .venv/bin/python -m ridehive_ai.cli forecast --run-key manual-fc-$(date -u +%Y%m%d%H%M)
  ```
  Wait for exit `0` and confirm `ml.demand_forecasts` has buckets through `+72h`.

### 2.2 Routing Provider (OSRM) Down
- **Symptoms:** `/readyz` reports `routing: false`, `matching_runs.routing_source = 'fallback'`, and proposals pause (because `allow_fallback_proposals` defaults to `false` in production).
- **Diagnosis:** Inspect OSRM container logs and host URL (`OSRM_BASE_URL`). Verify OSM extract volume is mounted and `osrm-routed` is listening on port `5000`.
- **Mitigation:**
  1. Restart `osrm-routed` / OSRM service container.
  2. Temporary degraded mode (ONLY if OSRM recovery takes >30m and you accept haversine ETA uncertainty): set `public.ai_config` key `'matching'` field `allow_fallback_proposals = true` via audited admin update, then revert once OSRM recovers.

### 2.3 Solver Timeouts or Slow Batches
- **Symptoms:** `public.matching_runs` shows `solver_status = 'FEASIBLE'` with high `runtime_ms` near `solver_time_limit_seconds` (`5.0s`), or lock contention (`LOCK_CONTENTION`).
- **Diagnosis:** Check `n_requests`, `n_groups_enumerated`, and `runtime_ms` in `public.matching_runs`. Inspect whether an oversized event burst exceeded typical batch sizes.
- **Mitigation:** Greedy warm-start + fallback already guarantees valid disjoint matches even at the 5s limit. If load grows further, tighten `max_enumerated_groups` or `matching_horizon_hours` in `public.ai_config` (`key = 'matching'`). Note `pg_try_advisory_xact_lock` prevents concurrent batch overlap safely.

### 2.4 Push Delivery Failures (Expo)
- **Symptoms:** `public.nudges` has `status = 'created'` or `delivery_error` populated, or `public.device_tokens` shows `is_active = false`.
- **Diagnosis:** Inspect `nudges.delivery_error` and `device_tokens.last_error`. `DeviceNotRegistered` responses from Expo automatically deactivate stale tokens (`is_active = false`).
- **Mitigation:** Confirm Expo push endpoint reachability; re-login or re-register notification permissions on affected devices refreshes tokens. Policy caps (`daily_push_cap=2`, `cooldown_hours=6`, `22:00-07:00 IST` quiet hours) intentionally pause off-hours pushes while leaving in-app nudge cards intact.

### 2.5 Bad Model Rollback
- **Symptoms:** `ml.model_accuracy_daily` breaches `degradation_mae_ratio` (`1.25x` baseline) for `3+` consecutive days, or automatic fallback triggers (`baseline_fallback`).
- **Diagnosis:** Query `ml.model_versions` ordered by `created_at DESC` and inspect `metrics` and `data_composition`.
- **Mitigation:**
  ```sql
  -- Demote faulty active model and re-activate previous known-good model
  UPDATE ml.model_versions SET status = 'archived' WHERE status = 'active';
  UPDATE ml.model_versions SET status = 'active', promoted_at = now()
  WHERE id = '<previous_good_version_uuid>';
  ```
  Then re-run forecast generation to refresh `ml.demand_forecasts`.

### 2.6 Purging Synthetic Data
- **Rule:** Synthetic demand rows exist only in `ml.demand_observations` (`source = 'synthetic'`), `ml.demand_forecasts` (`data_source = 'synthetic'`), or local simulation files. Never insert synthetic rows into `public.pools` or `public.ride_requests`.
- **Purge command:**
  ```bash
  cd services/ai && .venv/bin/python -c "from ridehive_ai.db.connection import Database; from ridehive_ai.config.settings import EnvSettings; from ridehive_ai.forecasting.synthetic import purge_synthetic_run; db = Database(EnvSettings().database_url); db.open(); print(purge_synthetic_run(db))"
  ```

## 3. OSRM Self-Hosting (Delhi-NCR)

For production accurate road durations and detours around BML Munjal University & NCR:
1. Download Northern India / Delhi-NCR OSM extract (`.osm.pbf`) from Geofabrik.
2. Pre-process once with `osrm/osrm-backend`:
   ```bash
   docker run -t -v "$PWD/osrm-data:/data" osrm/osrm-backend osrm-extract -p /opt/car.lua /data/delhi-ncr.osm.pbf
   docker run -t -v "$PWD/osrm-data:/data" osrm/osrm-backend osrm-partition /data/delhi-ncr.osrm
   docker run -t -v "$PWD/osrm-data:/data" osrm/osrm-backend osrm-customize /data/delhi-ncr.osrm
   ```
3. Run `osrm-routed --algorithm mld /data/delhi-ncr.osrm` behind private Docker network and point `OSRM_BASE_URL` in `.env` to `http://osrm:5000`.

## 4. Security, Token Rotation & Data Privacy

### 4.1 Token Rotation (`AI_SERVICE_TOKEN`)
1. Generate a new 32+ byte random token (`openssl rand -hex 32`).
2. Update `AI_SERVICE_TOKEN` in the AI service deployment environment and restart the service (during brief transition or maintenance window).
3. Update Postgres setting if `pg_cron` webhooks are used:
   ```sql
   ALTER DATABASE postgres SET app.ai_service_token = '<new_token>';
   ```

### 4.2 Data Retention & Account Deletion Cascade
- `public.ride_requests`, `public.pool_members`, `public.nudges`, `public.notification_prefs`, and `public.device_tokens` all cascade on user deletion from `auth.users` (`ON DELETE CASCADE`).
- Do **not** store raw user PII in `ml.demand_observations` — only aggregate spatial-temporal bucket counts and feature statistics live in `ml.*`.
- Old `public.matching_runs` and `public.forecast_runs` metadata older than 90 days can be safely pruned in routine maintenance without affecting user history.
