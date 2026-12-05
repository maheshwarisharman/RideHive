-- RideHive AI Seed Data (SAMPLE / PLACEHOLDER DATA ONLY)
-- Every calendar row is marked is_sample = true. Do NOT present as BMU's real academic calendar.
-- Replace via: python -m ridehive_ai.cli import-calendar --csv <path>

-- 1. PLACEHOLDER FARE CONFIG (NOT REAL TARIFFS)
-- TODO: Replace placeholders using `python -m ridehive_ai.cli fit-fares` once fare_observations are collected.
INSERT INTO public.fare_config (name, base_paise, per_km_paise, per_minute_paise, minimum_paise, is_placeholder, notes)
VALUES (
  'default',
  5000,   -- PLACEHOLDER: ₹50 base
  1400,   -- PLACEHOLDER: ₹14/km
  150,    -- PLACEHOLDER: ₹1.50/min
  8000,   -- PLACEHOLDER: ₹80 minimum fare
  true,
  'PLACEHOLDER tariff (not real cab pricing). Calibrate from fare_observations.'
)
ON CONFLICT (name) DO NOTHING;

-- 2. SAMPLE ACADEMIC CALENDAR (is_sample = true)
-- TODO: Import official BMU academic calendar CSV to replace sample rows.
INSERT INTO public.academic_calendar_events (kind, start_date, end_date, label, is_sample)
SELECT * FROM (VALUES
  ('exam_start', DATE '2026-11-25', DATE '2026-11-25', '[SAMPLE] End-Term Exams Begin', true),
  ('exam_end', DATE '2026-12-08', DATE '2026-12-08', '[SAMPLE] End-Term Exams End', true),
  ('semester_break_start', DATE '2026-12-09', DATE '2026-12-10', '[SAMPLE] Winter Break Departure', true),
  ('holiday', DATE '2026-12-25', DATE '2026-12-25', '[SAMPLE] Christmas Holiday', true),
  ('semester_break_end', DATE '2027-01-04', DATE '2027-01-05', '[SAMPLE] Spring Semester Return', true),
  ('holiday', DATE '2027-01-26', DATE '2027-01-26', '[SAMPLE] Republic Day Holiday', true),
  ('class_off', DATE '2027-02-14', DATE '2027-02-15', '[SAMPLE] Mid-Term Break', true),
  ('exam_start', DATE '2027-03-01', DATE '2027-03-01', '[SAMPLE] Mid-Sem Exams Begin', true),
  ('exam_end', DATE '2027-03-07', DATE '2027-03-07', '[SAMPLE] Mid-Sem Exams End', true),
  ('holiday', DATE '2027-03-14', DATE '2027-03-14', '[SAMPLE] Holi Holiday', true)
) AS v(kind, start_date, end_date, label, is_sample)
WHERE NOT EXISTS (SELECT 1 FROM public.academic_calendar_events LIMIT 1);

-- 3. AI CONFIG DEFAULTS (Section 12)
INSERT INTO public.ai_config (key, value, description) VALUES
  (
    'matching',
    '{
      "capacity_default": 4,
      "max_group_size": 4,
      "min_riders_to_confirm": 2,
      "max_detour_minutes": 12.0,
      "max_detour_pct": 0.30,
      "min_saving_inr": 20.0,
      "min_saving_pct": 0.10,
      "pickup_dwell_seconds": 60,
      "split_strategy": "proportional",
      "proposal_ttl_minutes": 20,
      "batch_interval_minutes": 5,
      "solver_time_limit_seconds": 5.0,
      "max_enumerated_groups": 20000,
      "alpha_saving": 1.0,
      "beta_detour": 2.0,
      "gamma_shift": 0.5,
      "delta_match_bonus": 15.0,
      "allow_fallback_proposals": false
    }'::jsonb,
    'Detour-aware matching constraints, objective weights, and solver limits'
  ),
  (
    'forecasting',
    '{
      "time_bucket_minutes": 30,
      "forecast_horizon_hours": 72,
      "forecast_refresh_hours": 3,
      "proactive_horizon_hours": 48,
      "proactive_interval_minutes": 30,
      "suggest_prob_threshold": 0.60,
      "max_suggested_pools_per_hotspot_window": 1,
      "max_visible_suggestions_per_user": 3,
      "blend_start_weeks": 4,
      "real_only_weeks": 12,
      "promotion_margin": 0.10
    }'::jsonb,
    'Demand forecasting horizon, proactive threshold, and synthetic-to-real phase thresholds'
  ),
  (
    'nudges',
    '{
      "shift_options_minutes": [-30, -15, 15, 30],
      "max_nudge_shift_minutes": 30,
      "min_saving_inr": 25.0,
      "min_saving_pct": 0.15,
      "daily_push_cap": 2,
      "cooldown_hours": 6,
      "quiet_hours_start_ist": 22,
      "quiet_hours_end_ist": 7
    }'::jsonb,
    'Time-flexibility nudge caps, quiet hours (IST), and minimum saving gates'
  ),
  (
    'service_region',
    '{
      "min_lat": 27.8,
      "max_lat": 29.1,
      "min_lng": 76.4,
      "max_lng": 77.7,
      "airport_capacity_override_enabled": false,
      "airport_capacity_override": 3
    }'::jsonb,
    'NCR/Haryana service bounding box and optional per-hotspot-kind capacity override'
  )
ON CONFLICT (key) DO NOTHING;

-- 4. Update airport hotspot snapping radii slightly wider (2500m) for terminal clusters
UPDATE public.locations SET radius_m = 2500 WHERE type = 'airport';
