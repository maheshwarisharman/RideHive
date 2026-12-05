# RideHive: implement demand forecasting, proactive pools, and detour-aware matching with nudges

You are a senior engineer who works across machine learning, backend services and React Native. Build the two AI features below end to end in the existing RideHive codebase. "Prototype" describes the scope of this milestone, not the quality bar. Everything you ship must be typed, tested, linted, observable, secure and documented.

The two features:

1. **Demand forecasting and proactive pool formation.** Predict where and when students will want to travel, using time of day, weekday and the academic calendar (exam ends, holidays, semester breaks). Suggest and create pools before anyone asks, and nudge likely riders to join. Initial training data is synthetic and clearly labelled as such. Real usage data replaces it over time.
2. **Detour-aware, time-flexible matching with nudges.** Group riders by route overlap, pickup and drop-off detours, seat capacity and departure windows. Nudge users toward better matches, for example "leave 15 minutes later and join a larger pool at a lower share of the fare".

---

## 0. Working agreement (read this first)

1. **Explore before you write.** Read the repo: mobile app structure, navigation, state management, design tokens and shared components, Supabase migrations, auth and profiles, and any existing tables for ride requests, pools, members, chat and notifications. Write `docs/ai/00-recon.md` summarising what exists, what you will reuse, and what you will add. Adapt to existing names and patterns. Do not create duplicate tables, screens or components.
2. **Plan, then commit the plan.** Write `docs/ai/01-plan.md`: your milestones (start from section 15), risks, and any deviations from this brief with reasons.
3. **Decide, do not block.** When something is ambiguous, pick the default stated in this brief, or the simplest option consistent with it. Record the decision in `docs/ai/decisions/NNN-title.md` (context, options, decision, consequences) and continue. Stop and ask only when a missing credential or external account makes progress impossible, and do all unblocked work first.
4. **Verify library APIs.** Supabase, Expo, OR-Tools, LightGBM, OSRM and FastAPI change between versions. Read the current official docs before using an API, pin versions, and do not rely on memory.
5. **Never fabricate.** Do not invent data and present it as real. Where a fact is unknown (campus coordinates, real fares, the university's academic calendar, place coordinates), use a clearly marked placeholder in config plus a TODO, never a made-up value passed off as true. Synthetic data must be labelled everywhere it appears (section 7.2).
6. **Commit continuously.** Follow section 15. Small, frequent, meaningful commits on a feature branch, never a single giant commit at the end.
7. **Verify before claiming done.** Run the test suite, linters and type checks, apply migrations to a fresh database, and exercise the flows. Report what you actually ran and what happened, including failures.

---

## 1. Context

RideHive is a campus ride-pooling platform for students travelling to common destinations such as metro stations, markets, railway stations and airports. The core problem is liquidity: a pool is only useful when enough students want a compatible ride at the same time. These two features exist to attack that problem.

- Forecasting lets the system anticipate demand and open pools before anyone asks, so users see something useful even when few people are online.
- Matching with nudges raises the chance that scattered requests combine into one pool, by being aware of detours and by asking users for small, well-priced adjustments in departure time.

Design inspiration from the literature, for you to read about and adapt, not copy:

- Santi et al. (2014), "Quantifying the benefits of vehicle pooling with shareability networks", PNAS. Trips are nodes, and an edge means two trips can share a vehicle within a passenger-discomfort bound.
- Alonso-Mora et al. (2017), "On-demand high-capacity ride-sharing via dynamic trip-vehicle assignment", PNAS. It starts from a greedy assignment and improves it through constrained optimisation, for vehicles carrying up to 10 riders. Read the paper for how it structures candidate groups.
- Agatz et al. (2011, 2012) on dynamic ride-sharing optimisation: optimised matching beats simple greedy rules.

---

## 2. Fixed product decisions (do not revisit)

- **Ride model: a shared hired cab.** A pool is a set of students splitting one cab, taxi or auto booked by one member (the "booker"). There is no driver role and no own-vehicle sharing. Default capacity is 4 passengers, configurable per pool.
- **Destinations are free-form.** Users pick any destination through map search, so destinations are arbitrary coordinates. Campus pickup points are a small seeded list, but your algorithms must not assume a common origin or a common destination. Return trips (campus as the destination) must work.
- **Payments: tracking only.** The app computes and tracks each person's share and settles by UPI deep link, handled elsewhere. Do not build payment processing. These features supply fare estimates and a per-person share calculation.
- **Women-only pools** are a hard constraint (section 8.3).
- **Pool chat** exists or is being built separately. You only post a system message to a pool's chat when a pool is confirmed, and only if chat already exists.
- **Stack.** Supabase for the database (Postgres with PostGIS, Auth, Row Level Security, Realtime, Storage, `pg_cron` and `pg_net`). React Native with Expo and TypeScript for the mobile app. The AI service is Python 3.11+ with FastAPI, because the ML and optimisation ecosystem (LightGBM, OR-Tools) is Python-first.
- **UI.** Light theme, minimal, professional, inspired by Uber's interface. **No gradients anywhere.** No generic-AI look: no neon or purple accents, no glassmorphism, no heavy shadows, no emoji in product copy. Follow the existing design system in the codebase.
- **Out of scope for this milestone:** WhatsApp integration, LLM-generated copy (nudge text is deterministic templates), payment processing, learned per-user propensity models, multi-city support.

---

## 3. Goals and success criteria

Functional goals:

- G1. A forecast of expected ride requests per hotspot, direction and 30-minute bucket for the next 72 hours, refreshed on a schedule.
- G2. Proactive "suggested pools" created from the forecast, shown to relevant users, and converted to real pools when users join.
- G3. A matching engine that groups open ride requests into feasible, cost-saving pools under detour, time-window, capacity and women-only constraints, and proposes them to users, who must accept.
- G4. A nudge engine that suggests small departure shifts and suggested-pool joins, sends them under strict frequency and quiet-hour rules, and logs outcomes.
- G5. Mobile screens for all of the above (section 10).
- G6. A reproducible simulation and evaluation harness comparing your system against a first-come-first-served baseline (section 13.3).

Measurable acceptance criteria (see also section 16):

- Capacity is never exceeded, and no rider is ever in two overlapping active pools, even under concurrent joins (proven by tests).
- No pool ever violates a member's detour limit, time window or women-only rule (proven by property tests).
- A batch matching run for 300 open requests finishes within the configured time limit, with a greedy fallback if the solver times out.
- Every number shown to a user in a nudge or suggestion is computed from live data at the time of sending, and re-validated when the user accepts.
- All synthetic data is labelled, separable and removable.

---

## 4. Architecture

```
React Native app (Expo, TS)
   |  anon key + RLS, RPC calls, Realtime subscriptions
   v
Supabase (Postgres + PostGIS, Auth, Realtime, Storage)
   ^  |  pg_cron / pg_net call the service on schedules and on request insert
   |  v
AI service (Python, FastAPI)
   - routing provider (OSRM, with test fallback)
   - fare model
   - forecasting: features, synthetic generator, baselines, LightGBM, registry
   - matching: shareability graph, route feasibility, set packing, insertion
   - nudges: candidate generation, policy, delivery (Expo push)
   - jobs and CLI
   direct Postgres connection with a service credential; never exposed to the app
```

Rules:

- The mobile app never holds a service-role key. It uses the anon key, RLS and RPC functions only.
- All state transitions that affect integrity (joining, leaving, accepting a proposal or a nudge) happen inside Postgres functions that lock rows and validate constraints. The Python service proposes, and the database disposes.
- The AI service authenticates incoming calls with a bearer service token and is not publicly reachable without it.
- Every job is idempotent, takes a `run_key`, and records itself in `matching_runs` or `forecast_runs`.

Suggested layout (adapt to the existing monorepo):

```
apps/mobile/                     existing React Native app
supabase/migrations/             SQL migrations
supabase/seed/                   seed data (clearly labelled samples)
services/ai/
  pyproject.toml, Dockerfile, Makefile, .env.example
  src/ridehive_ai/
    config/  db/  routing/  fare/
    forecasting/   features.py synthetic.py baselines.py model.py backtest.py registry.py serve.py
    matching/      constraints.py route_eval.py shareability.py packing.py insertion.py proposals.py
    nudges/        candidates.py policy.py params.py delivery.py
    jobs/  api/  cli/
  sim/            scenarios/  run.py  report.py
  tests/
docs/ai/          recon, plan, decisions, runbook, evaluation report, model card
```

---

## 5. Data model

Inspect the existing schema first and extend it. The tables below are the shape you need. Rename to fit existing conventions and reuse anything that already exists.

**Reference data**

- `campus_places`: id, name, kind (`metro`, `airport`, `railway`, `market`, `campus_gate`, `other`), `geog` (PostGIS geography point), `radius_m`, `verified` (boolean). Hotspots are rows here. Seed names only, with coordinates resolved through the configured geocoder and `verified=false` until a human checks them. Test fixtures use obviously fake coordinates labelled as such.
- `academic_calendar_events`: id, kind (`exam_start`, `exam_end`, `holiday`, `semester_break_start`, `semester_break_end`, `class_off`), `start_date`, `end_date`, `label`, `is_sample` (boolean). Seed a **sample** calendar marked `is_sample=true`. Do not claim it is the university's real calendar. Provide `scripts/import_calendar.py` for CSV import, so the real calendar replaces it.
- `fare_config`: base, per_km, per_minute, minimum, `is_placeholder`, `notes`. Placeholders are not real tariffs. Section 6.2 explains how to calibrate.

**Requests, pools and members** (extend existing tables)

- `ride_requests`: user_id, origin and destination as `geography(Point,4326)` plus display names, `preferred_departure`, `earliest_departure`, `latest_departure`, `seats` (default 1), `women_only_required` (boolean), status (`open`, `proposed`, `matched`, `cancelled`, `expired`), `hotspot_id` (destination or origin hotspot, nullable), `direction` (`from_campus`, `to_campus`, `other`), timestamps.
- `pools`: id, status (`suggested`, `proposed`, `open`, `confirmed`, `departed`, `completed`, `cancelled`, `expired`), `origin_kind` (`user_created`, `system_suggested`, `system_matched`), `capacity`, `seats_taken`, `women_only`, departure window start and end, planned `departure_at`, origin and destination points, `booker_id` (nullable), `estimated_total_fare`, `forecast_id` (nullable), `matching_run_id` (nullable), timestamps. `CHECK (seats_taken <= capacity)`.
- `pool_members`: pool_id, user_id, request_id, status (`invited`, `joined`, `declined`, `left`), `detour_minutes`, `shift_minutes`, `solo_fare_estimate`, `share_estimate`, `window_range` (a `tstzrange` used for the overlap exclusion below).

Integrity rules:

- A user cannot hold two active memberships with overlapping windows. Enforce it with an exclusion constraint (`btree_gist` on `user_id` and `window_range`, filtered to active statuses), or inside the RPC under an advisory lock. Pick one and test it.
- Seats are updated only inside the RPCs, under a row lock on the pool.

**AI tables**

- `ml.demand_observations`: hotspot_id, direction, bucket_start, count, `source` (`synthetic` or `real`), `synthetic_run_id` (nullable). **Synthetic data never goes into `auth.users`, `ride_requests` or `pools`.** It lives only here and in simulation files.
- `ml.synthetic_runs`: id, seed, generator_version, scenario (JSON of every assumption), created_at, row counts.
- `ml.model_versions`: id, created_at, algorithm (`lightgbm_poisson`, `baseline_*`), feature_list, hyperparameters, `data_composition` (JSON: rows by source, weeks of real data, sample weights), metrics (JSON, backtest results for model and baselines), `artifact_path` (private Storage bucket), `artifact_sha256`, `status` (`candidate`, `active`, `retired`), `promoted_at`, `notes`.
- `ml.demand_forecasts`: hotspot_id, direction, bucket_start, `expected_requests` (lambda), `model_version_id`, `data_source` (`synthetic`, `blended`, `real`), generated_at.
- `ml.forecast_accuracy`: hotspot_id, direction, bucket_start, predicted, actual, model_version_id, evaluated_at.
- `nudges`: id, user_id, type (`join_suggested_pool`, `shift_departure`, `invite_to_open_pool`), status (`created`, `sent`, `opened`, `accepted`, `dismissed`, `expired`, `invalidated`), `payload` (JSON, see section 9.2), pool_id, request_id, `expires_at`, `sent_at`, `opened_at`, `resolved_at`, `algo_version`, `model_version_id`.
- `notification_preferences`: user_id, per-type toggles, `suppressed_routes` (set of hotspot and direction pairs the user chose to stop seeing), push token reference.
- `matching_runs`: run_key, started_at, finished_at, n_requests, n_pools_considered, n_groups_enumerated, n_groups_selected, solver_status, gap, runtime_ms, params (JSON), routing_source.

**RLS** (write policies and test them):

- Users read and write only their own requests, nudges and notification preferences.
- Users see suggested and open pools that RLS and relevance rules allow, but only aggregate member counts until they join. Never expose other riders' phone numbers or exact coordinates. Place names only.
- `ml.*` tables are not exposed to the mobile roles.
- All writes that change pool or membership state go through `security definer` RPCs with `search_path` set explicitly.

**RPCs (Postgres functions):**

- `rpc_join_pool(pool_id, request_id)`: locks the pool row, validates status, seats, women-only rule, window overlap, and each existing member's detour limit if the route changes. Atomic.
- `rpc_respond_to_proposal(pool_id, accept)`
- `rpc_accept_nudge(nudge_id)`: re-validates everything (section 9.3) and either completes the action or returns a structured "stale" result with refreshed numbers.
- `rpc_dismiss_nudge(nudge_id, suppress_route)`
- `rpc_leave_pool(pool_id)`

---

## 6. Shared foundations

### 6.1 Routing

Define `RoutingProvider.travel_matrix(points, departure_ts) -> (durations_s, distances_m)` and `route(points)`.

- Default implementation: OSRM over HTTP (`table` and `route` services), with the base URL from config. Do not use the public demo server for anything beyond local experiments. Document how to self-host OSRM with a regional OSM extract that covers the campus area (Delhi NCR and Haryana), and provide a `docker-compose` profile for it.
- Test implementation: haversine distance times a circuity factor (default 1.35) at a fixed average speed. Use it in unit tests and as a **flagged** fallback: when the real provider is down, tag results with `routing_source='fallback'`, and have matching **refuse to create proposals** from fallback data unless config explicitly allows it.
- Cache travel times keyed by coordinates rounded to 4 decimal places (about 11 m) and time-of-day band, with a TTL (default 24 hours). Batch matrix calls.
- Treat travel times as static per time band. Do not claim live-traffic accuracy.

### 6.2 Fare model and split

- `estimated_fare(route) = max(minimum, base + per_km * km + per_minute * minutes)` using `fare_config`. Ship **placeholder** values (clearly flagged `is_placeholder`, not real tariffs) and make them editable.
- Every fare shown to a user is labelled as an estimate ("about ₹120 each").
- Add a `fare_observations` table: when a booker records the actual fare after a ride, log route length, time, estimated and actual fare. Add a script that fits the config from observations, so the placeholders are replaced by data.
- **Split rule:** `share_i = total * solo_i / sum(solo_j)`, where `solo_i` is rider i's estimated solo fare for their own direct trip. This sums to `total`, and whenever `total <= sum(solo)` no rider pays more than their solo fare (checked numerically across 20,000 random cases while preparing this brief). Add property tests for both facts. Make `split_strategy` configurable (`proportional`, `equal`) with `proportional` as the default.
- A candidate group is only valid if every member's saving `solo_i - share_i` is at least `max(min_saving_inr, min_saving_pct * solo_i)`.

### 6.3 Time and geography

- Store all times as `timestamptz` in UTC. Compute features in `Asia/Kolkata` (UTC+05:30, no daylight saving). Test midnight crossings, the day before a holiday, and weekday boundaries.
- Reject coordinates outside a configured service region (a bounding polygon around the campus and surrounding NCR area).
- Snap free-form destinations to hotspots: a destination within a hotspot's `radius_m` gets that `hotspot_id`. Otherwise assign a coarse grid cell id (such as an H3 cell or a rounded lat-lng grid) as an `other_cell`, so long-tail demand is still counted. Stretch goal: a periodic job that clusters frequent unsnapped destinations and proposes new hotspots for a human to approve.

### 6.4 Configuration

All tunables live in one typed config (pydantic-settings), overridable from an `ai_config` table with caching and an audit trail. Defaults are in section 12. Nothing tunable may be hard-coded.

---

## 7. Feature 1: demand forecasting and proactive pool formation

### 7.1 What is forecast

- **Target:** the number of distinct ride requests (intents) per `(hotspot, direction, 30-minute bucket)`. Forecast **requests**, not completed pools. Completed pools undercount demand, because unmatched requests never become trips (demand censoring). Count cancelled requests too, as demand.
- **Horizon:** the next 72 hours, refreshed every 3 hours (configurable).
- **Output:** the expected count (the Poisson mean, lambda) per bucket, stored in `ml.demand_forecasts` with the model version and `data_source`.

### 7.2 Synthetic data (clearly labelled, and used correctly)

Be honest about what synthetic data can and cannot do. A model trained on synthetic data learns the generator's assumptions. Accuracy on a synthetic hold-out says nothing about real accuracy. Use synthetic data to (a) validate the pipeline end to end, (b) check that the model recovers the signals you deliberately injected, and (c) bootstrap the system so there is something to run before real data exists. Never present synthetic accuracy as real accuracy, in code, docs, logs or UI.

Build `ridehive_ai/forecasting/synthetic.py`:

- Deterministic: the same seed and scenario produce byte-identical output. Test it with a hash.
- Parameterised by a YAML scenario in `sim/scenarios/` (default `campus_default.yaml`) that lists every assumption: student count (default 500), hotspots and base rates, time-of-day profile per hotspot, weekday effects, calendar multipliers, over-dispersion, flexibility mix, women-only preference share, destination jitter around hotspots.
- Pattern shapes to encode (these are assumptions, not measurements):
  - Metro and market: daily commute-like peaks plus weekend afternoon and evening bumps.
  - Airport and railway: strong spikes on the days around a semester break starting or ending, and the day an exam period ends.
  - Holiday eves raise outbound demand. Exam periods lower local market trips.
  - Counts drawn from a negative binomial to produce realistic over-dispersion.
- Also produce **request-level records** (origin, destination with jitter, preferred time, flexibility, women-only preference) for the simulator and for end-to-end tests. Keep them in files or in-memory, not in production tables.
- History length default 16 weeks.
- Every row carries `source='synthetic'` and a `synthetic_run_id`. Write `ml.synthetic_runs` with the full scenario JSON. Ship `python -m ridehive_ai.cli purge-synthetic` to delete synthetic rows by run.
- Add a banner and the words "SYNTHETIC" in: the file header of the generator, the CLI output, the model card, any admin or debug screen that shows forecasts while the active model's data is synthetic, and the `data_source` column.

### 7.3 Features

Build from data that exists at forecast time. No leakage.

- Calendar: hour and minute bucket, weekday, is_weekend, is_holiday, is_day_before_holiday, is_long_weekend, in_exam_period, days_since_exam_end, days_to_next_semester_break_start, days_since_semester_break_end.
- Spatial: hotspot id (categorical), direction, hotspot kind.
- Lags and rolling statistics (only when real or synthetic history supports them): same bucket one and two weeks earlier, rolling 4-week mean for the same weekday and bucket.
- Do not use random train/test splits. Use time-ordered, rolling-origin backtests.

### 7.4 Models and evaluation

- **Baselines (always computed):** (a) seasonal naive (same weekday and bucket last week), (b) historical mean by `(hotspot, direction, weekday, bucket)`.
- **Model:** LightGBM with the Poisson objective, categorical handling for hotspot and direction, with a small hyperparameter search using time-series cross-validation. Check the current LightGBM docs for exact parameters.
- **Metrics:** MAE, RMSE, Poisson deviance, and decision-level precision and recall for "at least `min_riders` requests in the window". Also a **calibration check**: bin predicted `P(N >= min_riders)` against observed frequency, and report the gap. If residuals show variance well above the mean, use a negative-binomial tail with a fitted dispersion for probabilities instead of a pure Poisson tail.
- **Promotion gates:** a candidate becomes active only if it beats the best baseline by at least `promotion_margin` (default 10% lower Poisson deviance) on a **real-data** backtest once enough real data exists. While only synthetic data exists, the pipeline-validation tests decide, the model is marked `data_source='synthetic'`, and the system runs in bootstrap mode (section 7.6).
- **Registry:** each trained model is stored as an artifact in a private Storage bucket with its SHA-256, registered in `ml.model_versions`. Provide CLI commands: `train`, `promote`, `rollback`, `list`. If no active model exists or loading fails, fall back to baseline (b) and flag the forecast `data_source` accordingly. Never fail silently.
- Write `docs/ai/model-card.md`: intended use, data, features, metrics, limits, and the synthetic-data caveat.

### 7.5 Proactive pool formation

A scheduled job (default every 30 minutes) turns forecasts into **suggested pools**.

1. For each hotspot and direction, look at the next `proactive_horizon_hours` (default 48). Sum lambda across the buckets that a typical flexible rider could combine (the bucket and its neighbours within the default flexibility).
2. Compute `P(N >= min_riders)` for the window. Create a suggested pool only if it is at least `suggest_prob_threshold` (default 0.6). For `min_riders = 2` that needs an expected count of about 2.02 or more under a Poisson tail. For 3, about 3.10. (Both were computed while preparing this brief.)
3. Create at most `max_suggested_pools_per_hotspot_window` (default 1) per hotspot, direction and window. Do not duplicate an existing suggested or open pool for the same window. Update or expire existing ones rather than creating near-duplicates.
4. Insert a `pools` row with `status='suggested'`, `origin_kind='system_suggested'`, `forecast_id`, window start and end, no members, no booker.
5. **Lifecycle:**
   - `suggested` to `open` when the first rider joins. By default the first joiner becomes the booker (they may hand off later). The pool shows their name only to members.
   - `open` to `confirmed` when at least `min_riders` have joined and the booker confirms the cab is booked (this confirmation is a separate flow; consume its status and do not rebuild it).
   - A suggested pool with no joiners expires at its window end and disappears from feeds. Expire open pools that never reach the minimum by their cutoff, and notify members.
6. Pools created from real requests by the matching engine (section 8) and suggested pools coexist. Real requests always take priority: when matching can place a request into a suggested or open pool, it does.

**Who sees and who is nudged**

- Feed visibility: show a suggested pool to users whose recent origin and destination patterns, saved routes or active requests are relevant, capped at `max_visible_suggestions_per_user` (default 3).
- Push nudges (type `join_suggested_pool`) go to users ranked by a transparent heuristic score: recency-weighted frequency of the user's own past requests to the same hotspot and direction in similar weekday and time-of-day windows, plus an active overlapping request. Exclude users who are already in an overlapping pool, have this nudge type off, have suppressed the route, or have hit a frequency cap. Respect women-only rules.
- **Bootstrap guard:** while the active forecast is synthetic-only, send push nudges **only** to users with at least one real signal (their own past request or an active overlapping request). Suggested pools still appear in the feed, labelled "Suggested". This stops assumptions from being pushed at users who have never shown intent.

### 7.6 Moving from synthetic to real data

- A nightly job aggregates real `ride_requests` into `ml.demand_observations` with `source='real'`, excluding internal and test accounts (`profiles.is_internal` or equivalent).
- **Phases (thresholds are config defaults):**
  - **A, bootstrap:** fewer than 4 weeks of real data. Synthetic-only model, bootstrap guard on, a visible `data_source='synthetic'` in admin views.
  - **B, blend:** 4 to 12 weeks. Train on real plus synthetic, with synthetic rows down-weighted as real volume grows. **Evaluate only on a real-data holdout.**
  - **C, real:** 12 weeks or more. Train on real data only. Synthetic data is retained only for tests and simulation.
- A weekly retrain job runs the gates. If a candidate fails, keep the active model and log why.
- A daily job fills `ml.forecast_accuracy` (predicted against actual per bucket). Surface MAE against baseline over time and flag degradation (for example MAE more than 25% worse than the baseline for 3 consecutive days) in logs and an admin view.

---

## 8. Feature 2: detour-aware, time-flexible matching

### 8.1 Definitions

For ride request `r`:

- Origin `o_r`, destination `d_r`, `preferred_departure t_r`, time window `[e_r, l_r]`, seats `s_r`, `women_only_required`.
- `direct_time_r` and `solo_fare_r` from routing and the fare model for the direct trip.

For a candidate group `G` with a departure time `T` and a route ordering `pi` (a sequence of pickups and drop-offs where each rider is picked up before being dropped):

- `in_vehicle_i` = drop-off arrival minus pickup departure for rider i.
- **Detour** `detour_i = in_vehicle_i - direct_time_i`.
- **Shift** `shift_i = |T - t_i|` (how far the departure is from the preferred time).
- **Detour limit** `limit_i = min(max_detour_minutes, max_detour_pct * direct_time_i)`.

### 8.2 Feasibility of a group

A group is feasible only if all of these hold:

1. `sum(seats) <= capacity`.
2. The time windows intersect, and `T` lies inside every rider's `[e_i, l_i]`.
3. `detour_i <= limit_i` for every rider under the best ordering found.
4. Every member's saving meets the threshold in section 6.2, and `total_fare <= sum(solo)` so the split property holds.
5. The women-only rule in section 8.3.
6. Every member's blocklist, if the app has one, is respected.

For the ordering, use brute force over precedence-valid orderings (add `pickup_dwell_seconds` per stop, default 60). For n riders there are `(2n)! / 2^n` such orderings: 6 for two riders, 90 for three, 2,520 for four. Brute force is fine up to 4 riders (2,520 orderings) and still workable at 5 (113,400). Cap group size with `max_group_size` (default 4). If a larger cab capacity is ever enabled, switch to dynamic programming over subsets or an insertion heuristic, because 6 riders already means 7,484,400 orderings. Prune orderings with a lower bound on route time to keep it fast. Cache results by the group's request ids.

### 8.3 Women-only rule (hard constraint)

- `pools.women_only = true` admits only members whose profile marks them eligible. Use the field the existing profile already stores for gender, do not infer gender from anything else, and do not add new sensitive fields beyond what the product has decided.
- A rider who sets `women_only_required` is only ever matched into women-only pools.
- A women-only pool never includes a non-eligible member. This is enforced in three places: the matching feasibility check, `rpc_join_pool`, and a database constraint or trigger as a last line of defence. Test each one separately.

### 8.4 Algorithm (batch matching)

Run on demand for new requests and on a schedule (default every 5 minutes), over open requests whose windows fall inside the horizon. Group requests by direction and coarse time to keep graphs small.

1. **Pairwise shareability graph.** For each pair of requests that pass cheap checks (time-window overlap, women-only compatibility, rough spatial proximity), evaluate the two-rider route (6 orderings). Keep an edge if feasible with positive savings.
2. **Grow groups.** From edges, extend to larger groups. A pairwise-feasible clique is a necessary condition for a larger group, not a sufficient one, so run the full feasibility check at every size. Stop at capacity. Cap the number of enumerated groups (default 20,000) by keeping the best-scoring ones per rider.
3. **Existing open pools.** Treat each open pool with free seats as a seeded group with fixed members. A new request may join only if the whole pool, including every existing member, stays feasible. Never alter `confirmed` pools in this run.
4. **Select groups.** Solve a set-packing problem with OR-Tools CP-SAT: choose groups maximising total value, with each request in at most one chosen group. Warm-start from a greedy solution. Apply a time limit (default 5 seconds). If the solver times out without a solution or fails, use the greedy result and record the solver status and gap in `matching_runs`.
5. **Value of a group** (all weights are config, defaults to be tuned by the simulation):
   `value(G) = sum_i [ alpha * saving_i - beta * detour_minutes_i - gamma * shift_minutes_i ] + delta * |G|`
   with defaults `alpha = 1 per rupee`, `beta = 2 per minute`, `gamma = 0.5 per minute`, and `delta` a small match bonus so that matching is preferred over leaving riders alone.
6. **Persist proposals.** For each chosen group, create a pool with `status='proposed'`, `origin_kind='system_matched'`, and `pool_members` rows with `status='invited'`, including each member's detour, shift and share estimates.
7. **Users must accept.** Proposals expire after `proposal_ttl_minutes` (default 20). The system never places people into a shared cab with strangers without their explicit acceptance. When everyone required has accepted, the pool becomes `open`. If someone declines or lets it expire, the remaining requests return to the open pool with a cooldown against that exact group, and matching re-runs for them.

**Incremental path.** When a new request is inserted, first try cheap insertion into existing open pools (check feasibility of adding it). Only if that fails, wait for the next batch run. This keeps the app responsive.

**Concurrency.** A matching run takes an advisory lock per direction and time band. Request status changes (`open` to `proposed`) happen in one statement with a compare-and-set, so two runs cannot claim the same request. Test with parallel runs.

### 8.5 Time-flexibility nudges (the core of feature 2)

A **shift nudge** suggests that a rider move their departure by a small amount to join a better pool.

For each rider who is unmatched, or in a pool below capacity, evaluate shifts `s` in `nudge_shift_options` (default +15 and +30 minutes, and the negatives), up to `max_nudge_shift_minutes` (default 30). The nudge may go beyond the rider's stated flexibility because it is a question they can decline, but it must never change their request without acceptance.

For each `s`, use the same insertion and feasibility functions as matching (`evaluate_insertion(request, shift, candidate_pools)`) and compute:

- the best resulting group size and share cost, compared with the rider's current best alternative (their current pool share, or their solo fare);
- the detour that would apply;
- the saving in rupees and percent.

Create a nudge only if all of these hold: saving at least `nudge_min_saving_inr` (default 25) **and** at least `nudge_min_saving_pct` (default 15%) against the current alternative, detour within limit, and the target pool (or group) is feasible right now. Pick the single best option per rider, not several.

Also support:

- `join_suggested_pool` (section 7.5).
- `invite_to_open_pool`: an open pool has free seats and a compatible open request exists, so invite that rider.

Stretch goal (do after everything else): a pool-side nudge that asks existing members to move the pool's departure by 15 minutes to admit another rider, with every member's consent.

---

## 9. Nudge policy, payload and delivery

### 9.1 Honesty rules (non-negotiable)

- Show only real, current numbers: actual joined members, actual seats left, estimated fares labelled as estimates.
- No fake scarcity or urgency, no invented "N students are looking at this", no countdowns that are not real expiries.
- Every nudge has a "Not now" and a "Don't suggest this route again" option. Suppression is honoured immediately.
- Do not push synthetic-forecast claims as facts. Suggested pools are labelled "Suggested". The UI never states a predicted number of riders.

### 9.2 Payload (store structured data, render copy on the client)

```json
{
  "type": "shift_departure",
  "from": {"pool_id": null, "departure_at": "...", "group_size": 1, "share_inr": 180},
  "to":   {"pool_id": "...", "departure_at": "...", "group_size": 4, "share_inr": 95},
  "shift_minutes": 15,
  "saving_inr": 85,
  "saving_pct": 47,
  "detour_minutes": 6,
  "estimate": true,
  "algo_version": "...",
  "model_version_id": "..."
}
```

Copy comes from a single template module in the app, filled from the payload, so the wording can never disagree with the numbers. Example rendering: "Leave 15 min later (5:45 PM) and join 3 others. About ₹95 each instead of ₹180, saving about ₹85. Estimates."

### 9.3 Re-validation

Nudges go stale. Revalidate at send time (skip and mark `invalidated` if no longer true) and again inside `rpc_accept_nudge`. If the state changed, return a structured "stale" result with refreshed numbers so the app can ask the user again. Acceptance is atomic: it updates the request time if needed and joins the pool in one transaction, or does neither.

### 9.4 Frequency, quiet hours and caps

- At most `nudge_daily_cap` (default 2) push nudges per user per day. In-app cards are not capped but are deduplicated.
- No pushes between 22:00 and 07:00 IST. In-app only during those hours.
- Per user, per hotspot and direction, a cooldown of `nudge_cooldown_hours` (default 6) after any nudge for that route.
- A nudge expires at `min(2 hours, departure - 45 minutes)`.
- Respect per-type toggles and route suppression.
- Dedupe: never send an identical nudge again after a dismissal.

### 9.5 Delivery

- In-app: a `nudges` row, delivered live through Supabase Realtime.
- Push: Expo's push service, batched, with receipt checking and clean-up of invalid tokens. Check Expo's current documentation for the exact API. Implement the HTTP calls directly if there is no maintained Python client you can verify.
- Log every state transition with timestamps. These logs are your future real training data for how users respond.

---

## 10. Mobile app changes (React Native, Expo, TypeScript)

Follow the existing navigation, state management and design tokens. If no design system exists, create minimal tokens: white background, light grey surfaces (`#F6F6F6`), hairline borders (`#E6E6E6`), black primary buttons with white text, a single restrained accent, secondary text at 4.5:1 contrast or better. System font with a clear weight hierarchy. **No gradients.** Minimum touch target 44 pt. Never rely on colour alone: savings and states always have text.

Screens and components:

1. **Home: "Suggested for you".** Cards for suggested and open pools: destination name, departure window, **real** member count, seats left, estimated share per person (with "estimate"), a women-only badge where relevant. A "Suggested" tag for system-created pools. Skeleton, empty and error states.
2. **Request creation.** Add a flexibility control (Exact, plus or minus 15, 30, 45 minutes), earliest and latest time derived from it, and a women-only toggle where eligible. Show a "We're looking for a pool" state after creation, driven by Realtime.
3. **Proposal screen.** "We found a pool": route, departure time, members count, your detour, estimated share, and a real countdown to the proposal's expiry. Accept and Decline.
4. **Nudge bottom sheet** from push or in-app card, rendered from the payload: before and after, time shift, group size, estimated share, detour, "estimates" note. Actions: Accept, Not now, Don't suggest this route.
5. **Notification settings.** Per-type toggles, a quiet-hours note, and a list of suppressed routes the user can restore.
6. **Pool detail.** Show the status lifecycle (suggested, open, confirmed) and, once confirmed, the system message into pool chat if chat exists.
7. **Developer-only "AI insights" screen** behind a feature flag: forecast against actual for the next 48 hours and the last 7 days, the active model version, `data_source`, and a persistent banner **"Forecasts are based on SYNTHETIC data"** whenever that is true.

Technical requirements: strict TypeScript, no `any` in new code, Supabase Realtime subscriptions with cleanup, optimistic UI only where RPCs are idempotent, offline and error handling, i18n-ready strings, accessibility labels, component tests (Jest and React Native Testing Library), and a type-check and lint pass in CI.

---

## 11. Service API and jobs

All endpoints require the bearer service token, are idempotent via `run_key`, and return structured results.

- `GET /healthz`, `GET /readyz` (checks DB, routing provider, active model).
- `POST /v1/jobs/forecast/run`
- `POST /v1/jobs/proactive/run`
- `POST /v1/jobs/matching/run`
- `POST /v1/match/request/{request_id}` (incremental path, called when a request is inserted)
- `POST /v1/jobs/nudges/evaluate`
- `POST /v1/jobs/aggregate-demand/run`, `POST /v1/jobs/retrain/run`, `POST /v1/jobs/accuracy/run`
- `GET /v1/models/active`

Schedule with `pg_cron` calling the service through `pg_net`, and a local fallback script for development. Provide a CLI (`python -m ridehive_ai.cli`) with: `generate-synthetic`, `purge-synthetic`, `train`, `promote`, `rollback`, `run-forecast`, `run-proactive`, `run-matching`, `simulate`, `import-calendar`, `fit-fares`.

---

## 12. Configuration defaults

Every value is a starting point, to be tuned with the simulation. Everything marked placeholder must be flagged as such in config and docs.

| Setting | Default |
| --- | --- |
| capacity_default | 4 passengers |
| max_group_size (exact route search) | 4 |
| min_riders_to_confirm | 2 |
| time_bucket_minutes | 30 |
| forecast_horizon_hours / refresh | 72 / every 3 hours |
| proactive_horizon_hours / interval | 48 / every 30 min |
| suggest_prob_threshold | 0.6 on P(N >= min_riders) |
| max_suggested_pools_per_hotspot_window | 1 |
| max_visible_suggestions_per_user | 3 |
| max_detour_minutes / max_detour_pct | 12 / 0.30 (the smaller applies) |
| min_saving_inr / min_saving_pct | 20 / 0.10 (the larger applies) |
| pickup_dwell_seconds | 60 |
| split_strategy | proportional |
| nudge_shift_options / max_nudge_shift | 15, 30 min / 30 min |
| nudge_min_saving_inr / pct | 25 / 15% |
| nudge_daily_cap / cooldown / quiet hours | 2 pushes / 6 h per route / 22:00 to 07:00 IST |
| proposal_ttl_minutes | 20 |
| matching batch interval / solver time limit | 5 min / 5 s |
| max enumerated groups | 20,000 |
| objective weights alpha, beta, gamma | 1 per rupee, 2 per minute, 0.5 per minute |
| routing cache TTL / fallback circuity | 24 h / 1.35 |
| real-data phases | blend at 4 weeks, real-only at 12 weeks |
| promotion_margin | 10% lower Poisson deviance than the best baseline |
| synthetic history / students | 16 weeks / 500 |
| fare config | placeholders (base, per-km, per-minute, minimum), flagged not real |

Airport trips often involve luggage. Provide an optional per-hotspot-kind capacity override (for example 3 for airports), off by default, and say so in the docs.

---

## 13. Testing and evaluation

### 13.1 Tests (all run in CI)

- **Unit:** feature engineering (IST boundaries, calendar features), synthetic determinism by hash, Poisson and negative-binomial tail maths, fare maths, constraint checks, route feasibility and ordering counts (6, 90, 2,520 for 2, 3, 4 riders), proposal expiry, nudge policy (caps, quiet hours, cooldowns, suppression).
- **Property-based (for example Hypothesis):**
  - Fare split sums to the total, and no share exceeds the solo fare when the total is at most the sum of solo fares.
  - No chosen group ever exceeds capacity, violates a detour limit or a time window, or breaks the women-only rule.
  - No request appears in two chosen groups.
- **Cross-check:** on instances of 8 requests or fewer, compare the ILP and greedy results with exhaustive search and assert the ILP is never worse than greedy and matches the exhaustive optimum.
- **Database:** run against a real Postgres with PostGIS (local Supabase through its CLI if Docker is available, otherwise a plain PostGIS container). Test migrations on a fresh database, RLS (a user cannot read others' nudges or requests), and **concurrency**: many parallel `rpc_join_pool` calls on a pool with one free seat must produce exactly one success and no overbooking. Test overlap prevention for a user's own memberships.
- **End to end:** synthetic request stream, to matching, to proposals, to acceptance, with an in-memory or local routing provider.
- **Mobile:** component tests for the nudge sheet, proposal screen and flexibility control, plus type-check and lint.
- **Performance:** a documented measurement of a 300-request batch (median and 95th percentile runtime and solver status).

### 13.2 Quality gates

`ruff` and a type checker (`mypy` or `pyright`) for Python, `eslint` and `tsc --noEmit` for the app, `pytest` and the app tests, all in a CI workflow (GitHub Actions). The main branch stays green.

### 13.3 Simulation and evaluation harness

Build `sim/` with `python -m sim.run --scenario sim/scenarios/campus_default.yaml --seeds 20`.

- Replay a synthetic request stream chronologically (default 500 students, several weeks) through three systems:
  - **A. Baseline:** first-come-first-served. Each new request joins the first compatible open pool, or starts a new one. No optimisation, no nudges.
  - **B. Optimised matching:** the batch engine from section 8.4, no nudges.
  - **C. B plus nudges:** nudges accepted according to a **behaviour model that is an assumption** (acceptance probability rising with saving and falling with shift size). Run it at several acceptance levels (for example low, medium, high) and report the whole range. The nudge benefit in simulation depends entirely on that assumption, so report it as a sensitivity range and never as a single headline number.
- Metrics: match rate (share of requests in a pool), average saving per rider (rupees and percent), average detour (minutes), average departure shift and waiting time, pool fill (seats used over capacity), plus runtime and, for C, simulated nudge acceptance.
- Run multiple seeds and report the mean with a 95% confidence interval.
- Outputs: CSV, a markdown report `docs/ai/evaluation-report.md` with a baseline-versus-ours table and charts, and a "limitations" section stating that results rest on synthetic data and assumed behaviour.
- Also report the forecasting backtest against the baselines (section 7.4), clearly marked as synthetic-data results.

---

## 14. Observability, security, privacy

- **Logging:** structured JSON with request and run ids. Do not log precise coordinates alongside user ids at info level. No tokens or keys in logs.
- **Run records:** `matching_runs`, `forecast_runs`, `ml.forecast_accuracy`, and the nudge lifecycle in `nudges` give you everything needed for a runbook. Write `docs/ai/runbook.md`: stale forecast, routing provider down, solver timeouts, push failures, a bad model promotion (rollback), purging synthetic data.
- **Secrets:** `.env.example` only. No secrets, models or data files in git. Add the right `.gitignore` entries.
- **Security:** least-privilege database role for the service, RLS tests, `security definer` functions with explicit `search_path`, service token rotation documented, rate limits on the service, input validation with pydantic everywhere.
- **Privacy:** show place names, not other riders' coordinates. No phone numbers between riders. Document retention for ride requests and location data and make account deletion cascade. Notification text before joining reveals only counts, not identities.
- **Failure behaviour:** every dependency failure (routing, model, solver, push) degrades safely and visibly. None of them silently produces confident-looking output.
- **Edge cases to handle and test:** requests in the past, midnight-crossing windows, duplicate requests, cancellation after proposal, a user with overlapping requests, deleted accounts, unreachable destinations, empty data, stale forecasts, very large groups, clock skew between the app and server.

---

## 15. Build order, milestones and git workflow

**Order and why:** build the shared foundation and the deterministic matching engine first, because the nudge and proactive features reuse its feasibility, fare and insertion functions, and it is the most testable part. Then forecasting, then proactive formation, then nudges, then the mobile UI, then the evaluation harness.

Milestones (commit after each, and at finer grain within each):

- **M0:** recon and plan documents.
- **M1:** migrations (tables, constraints, RLS, RPCs), seed data (labelled samples), database tests.
- **M2:** AI service skeleton: config, DB access, routing provider with fallback and caching, fare model and split with property tests, CI.
- **M3:** matching engine: constraints, route evaluation, shareability graph, group growth, set packing with greedy fallback, insertion path, proposals, concurrency tests.
- **M4:** synthetic data generator with manifest, determinism tests, purge command.
- **M5:** forecasting: features, baselines, LightGBM, rolling-origin backtest, calibration, registry, CLI, model card.
- **M6:** proactive pool formation job, audience ranking, bootstrap guard.
- **M7:** nudge engine: counterfactual shift evaluation, policy, payload, delivery, re-validation RPC.
- **M8:** mobile UI (the seven screens and components in section 10) with tests.
- **M9:** simulation harness, evaluation report.
- **M10:** hardening: security review, performance measurements, runbook, final documentation.

**Git rules:**

1. Work on a feature branch (for example `feature/ai-forecasting-matching`). Do not commit to `main` directly.
2. **Commit early and often.** Commit after every coherent unit of working change: a migration, a module with its tests, a screen, a doc. Aim for many small commits, never a single large one. Do not leave large amounts of work uncommitted at the end of a step.
3. Use Conventional Commits with a scope, for example `feat(matching): add pairwise shareability graph`, `test(db): cover concurrent join_pool`, `docs(ai): add model card`. The body explains why when it is not obvious.
4. Commit only when the relevant tests and lint pass locally. Never commit secrets, `.env` files, model artifacts or generated data. Check `git status` and the diff before each commit.
5. Tag milestone completions (for example `ai-m3-matching`).
6. Never rewrite published history and never force-push.
7. At the end, summarise the branch in `docs/ai/CHANGELOG.md` and in your final report.

---

## 16. Definition of done

You are done only when all of these are true and you have shown evidence:

- [ ] Migrations apply cleanly to a fresh database, and RLS and RPC tests pass.
- [ ] The concurrency test proves no overbooking and no overlapping memberships.
- [ ] Property tests prove capacity, detour, time-window and women-only invariants.
- [ ] Synthetic data generation is deterministic, labelled everywhere, and removable.
- [ ] The forecasting backtest runs against both baselines, a model card exists, and the registry supports promote and rollback.
- [ ] Suggested pools are created from forecasts under the stated rules, and the bootstrap guard works.
- [ ] Matching produces proposals that users must accept, with expiry, decline handling and re-matching.
- [ ] Shift nudges are computed from real feasibility, re-validated at send and accept, and obey caps, quiet hours and suppression.
- [ ] All mobile screens in section 10 work, follow the design rules (light theme, no gradients), and have tests.
- [ ] The simulation report exists with baseline against ours, multiple seeds, confidence intervals, the nudge sensitivity range, and an honest limitations section.
- [ ] CI is green: lint, type checks, tests.
- [ ] The runbook, model card, decision records and `.env.example` exist, and no secrets are committed.
- [ ] Your final report lists what you ran, what passed, what failed or was skipped, deviations from this brief with reasons, and known limitations.

---

## 17. Do not

- Do not use an LLM to make matching, pricing or forecasting decisions, or to write nudge copy, in this milestone.
- Do not put synthetic users, requests or pools into production tables.
- Do not present synthetic-data accuracy as real accuracy, or invent real-looking statistics in the UI.
- Do not auto-place anyone into a pool without their explicit acceptance.
- Do not expose the service-role key, rider phone numbers or exact coordinates of other riders to the app.
- Do not add gradients, or restyle the app away from its existing design system.
- Do not build WhatsApp integration or payment processing.
- Do not skip tests to save time, and do not mark work done on the strength of "it should work".