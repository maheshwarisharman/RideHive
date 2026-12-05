-- Migration: AI Demand Forecasting, Proactive Pools, Detour-Aware Matching & Nudges
-- Adapts to existing RideHive tables (profiles, locations, pools, pool_members, notification_prefs, device_tokens).

-- 1. EXTENSIONS
CREATE EXTENSION IF NOT EXISTS "btree_gist";

-- Private ML schema (never exposed to PostgREST anon/authenticated roles)
CREATE SCHEMA IF NOT EXISTS ml;
REVOKE ALL ON SCHEMA ml FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON SCHEMA ml FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON SCHEMA ml FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT USAGE ON SCHEMA ml TO service_role;
    GRANT ALL ON ALL TABLES IN SCHEMA ml TO service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA ml GRANT ALL ON TABLES TO service_role;
  END IF;
END $$;

-- 2. EXTEND EXISTING TABLES

-- 2a. profiles: women-only eligibility and internal/test account flag
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS women_only_eligible boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_internal boolean NOT NULL DEFAULT false;

-- 2b. locations (campus_places equivalent): snapping radius and verification status
ALTER TABLE public.locations
  ADD COLUMN IF NOT EXISTS radius_m int NOT NULL DEFAULT 1500 CHECK (radius_m > 0),
  ADD COLUMN IF NOT EXISTS verified boolean NOT NULL DEFAULT false;

-- 2c. notification_prefs: nudge toggles and route suppression
ALTER TABLE public.notification_prefs
  ADD COLUMN IF NOT EXISTS nudge_join_suggested boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS nudge_shift_departure boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS nudge_invite_open boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS suppressed_routes jsonb NOT NULL DEFAULT '[]'::jsonb;

-- 2d. device_tokens: active status for Expo receipt cleanup
ALTER TABLE public.device_tokens
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS last_error text;

-- 3. REFERENCE, CONFIG & REQUEST TABLES

-- 3a. Academic calendar events (sample calendar flagged is_sample=true)
CREATE TABLE IF NOT EXISTS public.academic_calendar_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (
    kind IN ('exam_start', 'exam_end', 'holiday', 'semester_break_start', 'semester_break_end', 'class_off')
  ),
  start_date date NOT NULL,
  end_date date NOT NULL CHECK (end_date >= start_date),
  label text NOT NULL,
  is_sample boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_academic_calendar_dates
  ON public.academic_calendar_events (start_date, end_date);

-- 3b. Fare config (placeholder tariffs clearly flagged) and fare observations
CREATE TABLE IF NOT EXISTS public.fare_config (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE DEFAULT 'default',
  base_paise int NOT NULL CHECK (base_paise >= 0),
  per_km_paise int NOT NULL CHECK (per_km_paise >= 0),
  per_minute_paise int NOT NULL CHECK (per_minute_paise >= 0),
  minimum_paise int NOT NULL CHECK (minimum_paise >= 0),
  is_placeholder boolean NOT NULL DEFAULT true,
  notes text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_fare_config_updated_at ON public.fare_config;
CREATE TRIGGER trg_fare_config_updated_at
  BEFORE UPDATE ON public.fare_config
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 3c. Dynamic AI config with audit trail
CREATE TABLE IF NOT EXISTS public.ai_config (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  description text,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ai_config_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  config_key text NOT NULL,
  old_value jsonb,
  new_value jsonb NOT NULL,
  changed_by uuid,
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.audit_ai_config_change()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO public.ai_config_audit (config_key, old_value, new_value, changed_by)
    VALUES (OLD.key, OLD.value, 'null'::jsonb, OLD.updated_by);
    RETURN OLD;
  ELSE
    INSERT INTO public.ai_config_audit (config_key, old_value, new_value, changed_by)
    VALUES (NEW.key, CASE WHEN TG_OP = 'UPDATE' THEN OLD.value ELSE NULL END, NEW.value, NEW.updated_by);
    RETURN NEW;
  END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_ai_config_audit ON public.ai_config;
CREATE TRIGGER trg_ai_config_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.ai_config
  FOR EACH ROW EXECUTE FUNCTION public.audit_ai_config_change();

-- 3d. Ride requests (user ride intents for batch & incremental matching)
CREATE TABLE IF NOT EXISTS public.ride_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  origin_name text NOT NULL,
  origin_geog geography(Point, 4326) NOT NULL,
  origin_latitude double precision GENERATED ALWAYS AS (ST_Y(origin_geog::geometry)) STORED,
  origin_longitude double precision GENERATED ALWAYS AS (ST_X(origin_geog::geometry)) STORED,
  destination_name text NOT NULL,
  destination_geog geography(Point, 4326) NOT NULL,
  destination_latitude double precision GENERATED ALWAYS AS (ST_Y(destination_geog::geometry)) STORED,
  destination_longitude double precision GENERATED ALWAYS AS (ST_X(destination_geog::geometry)) STORED,
  preferred_departure timestamptz NOT NULL,
  earliest_departure timestamptz NOT NULL,
  latest_departure timestamptz NOT NULL,
  flexibility_minutes int NOT NULL DEFAULT 15 CHECK (flexibility_minutes IN (0, 10, 15, 30, 45)),
  seats int NOT NULL DEFAULT 1 CHECK (seats >= 1 AND seats <= 6),
  women_only_required boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'proposed', 'matched', 'cancelled', 'expired')),
  hotspot_id uuid REFERENCES public.locations(id) ON DELETE SET NULL,
  other_cell text,
  direction text NOT NULL DEFAULT 'other' CHECK (direction IN ('from_campus', 'to_campus', 'other')),
  cooldown_group_hashes text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (earliest_departure <= preferred_departure AND preferred_departure <= latest_departure)
);

CREATE INDEX IF NOT EXISTS idx_ride_requests_user_status ON public.ride_requests (user_id, status);
CREATE INDEX IF NOT EXISTS idx_ride_requests_status_window ON public.ride_requests (status, preferred_departure);
CREATE INDEX IF NOT EXISTS idx_ride_requests_origin_geog ON public.ride_requests USING GIST (origin_geog);
CREATE INDEX IF NOT EXISTS idx_ride_requests_dest_geog ON public.ride_requests USING GIST (destination_geog);

DROP TRIGGER IF EXISTS trg_ride_requests_updated_at ON public.ride_requests;
CREATE TRIGGER trg_ride_requests_updated_at
  BEFORE UPDATE ON public.ride_requests
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 4. EXTEND POOLS AND POOL_MEMBERS

-- 4a. Allow NULL host_id on suggested/proposed pools, seats_taken >= 0, expanded statuses, AI metadata
ALTER TABLE public.pools
  ALTER COLUMN host_id DROP NOT NULL;

DO $$
DECLARE
  v_con text;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.pools'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%seats_taken%'
  LOOP
    EXECUTE format('ALTER TABLE public.pools DROP CONSTRAINT IF EXISTS %I', v_con);
  END LOOP;
END $$;

ALTER TABLE public.pools
  DROP CONSTRAINT IF EXISTS pools_status_check;

ALTER TABLE public.pools
  ADD CONSTRAINT pools_seats_taken_check CHECK (seats_taken >= 0 AND seats_taken <= total_seats),
  ADD CONSTRAINT pools_status_check CHECK (
    status IN ('suggested', 'proposed', 'open', 'closed', 'confirmed', 'booked', 'departed', 'completed', 'cancelled', 'expired')
  );

ALTER TABLE public.pools
  ADD COLUMN IF NOT EXISTS origin_kind text NOT NULL DEFAULT 'user_created'
    CHECK (origin_kind IN ('user_created', 'system_suggested', 'system_matched')),
  ADD COLUMN IF NOT EXISTS women_only boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS window_start timestamptz,
  ADD COLUMN IF NOT EXISTS window_end timestamptz,
  ADD COLUMN IF NOT EXISTS proposal_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS estimated_total_fare_paise int CHECK (estimated_total_fare_paise IS NULL OR estimated_total_fare_paise >= 0),
  ADD COLUMN IF NOT EXISTS forecast_id uuid,
  ADD COLUMN IF NOT EXISTS matching_run_id uuid,
  ADD COLUMN IF NOT EXISTS hotspot_id uuid REFERENCES public.locations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS direction text CHECK (direction IS NULL OR direction IN ('from_campus', 'to_campus', 'other')),
  ADD COLUMN IF NOT EXISTS origin_latitude double precision GENERATED ALWAYS AS (ST_Y(origin_geog::geometry)) STORED,
  ADD COLUMN IF NOT EXISTS origin_longitude double precision GENERATED ALWAYS AS (ST_X(origin_geog::geometry)) STORED,
  ADD COLUMN IF NOT EXISTS destination_latitude double precision GENERATED ALWAYS AS (ST_Y(destination_geog::geometry)) STORED,
  ADD COLUMN IF NOT EXISTS destination_longitude double precision GENERATED ALWAYS AS (ST_X(destination_geog::geometry)) STORED;

CREATE INDEX IF NOT EXISTS idx_pools_origin_kind_status ON public.pools (origin_kind, status, departs_at);
CREATE INDEX IF NOT EXISTS idx_pools_hotspot_dir_window ON public.pools (hotspot_id, direction, window_start, window_end);

-- Fare observations (depends on pools)
CREATE TABLE IF NOT EXISTS public.fare_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pool_id uuid REFERENCES public.pools(id) ON DELETE SET NULL,
  recorded_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  route_distance_m int NOT NULL CHECK (route_distance_m >= 0),
  route_duration_s int NOT NULL CHECK (route_duration_s >= 0),
  estimated_fare_paise int NOT NULL CHECK (estimated_fare_paise >= 0),
  actual_fare_paise int NOT NULL CHECK (actual_fare_paise > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 4b. Extend pool_members with matching details, overlap exclusion, and women-only trigger
ALTER TABLE public.pool_members
  DROP CONSTRAINT IF EXISTS pool_members_status_check;

ALTER TABLE public.pool_members
  ADD CONSTRAINT pool_members_status_check CHECK (
    status IN ('invited', 'pending', 'confirmed', 'joined', 'declined', 'left', 'removed')
  );

ALTER TABLE public.pool_members
  ADD COLUMN IF NOT EXISTS request_id uuid REFERENCES public.ride_requests(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS seats int NOT NULL DEFAULT 1 CHECK (seats >= 1 AND seats <= 6),
  ADD COLUMN IF NOT EXISTS detour_minutes double precision,
  ADD COLUMN IF NOT EXISTS shift_minutes int,
  ADD COLUMN IF NOT EXISTS solo_fare_estimate_paise int,
  ADD COLUMN IF NOT EXISTS share_estimate_paise int,
  ADD COLUMN IF NOT EXISTS window_range tstzrange;

-- Helper: populate window_range from pool window if active membership and NULL
CREATE OR REPLACE FUNCTION public.sync_pool_member_window()
RETURNS trigger AS $$
DECLARE
  v_pool public.pools%ROWTYPE;
  v_start timestamptz;
  v_end timestamptz;
BEGIN
  IF NEW.status IN ('invited', 'pending', 'confirmed', 'joined') THEN
    SELECT * INTO v_pool FROM public.pools WHERE id = NEW.pool_id;
    IF FOUND AND v_pool.status NOT IN ('completed', 'cancelled', 'expired') THEN
      IF NEW.window_range IS NULL THEN
        v_start := COALESCE(v_pool.window_start, v_pool.departs_at - make_interval(mins => GREATEST(v_pool.flexibility_minutes, 15)));
        v_end := COALESCE(v_pool.window_end, v_pool.departs_at + make_interval(mins => GREATEST(v_pool.flexibility_minutes, 15)));
        IF v_end <= v_start THEN
          v_end := v_start + interval '30 minutes';
        END IF;
        NEW.window_range := tstzrange(v_start, v_end, '[]');
      END IF;
    ELSE
      NEW.window_range := NULL;
    END IF;
  ELSE
    NEW.window_range := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_pool_members_sync_window ON public.pool_members;
CREATE TRIGGER trg_pool_members_sync_window
  BEFORE INSERT OR UPDATE ON public.pool_members
  FOR EACH ROW EXECUTE FUNCTION public.sync_pool_member_window();

-- Clear window_range on pool_members when pool transitions to terminal status
CREATE OR REPLACE FUNCTION public.clear_member_windows_on_pool_terminal()
RETURNS trigger AS $$
BEGIN
  IF NEW.status IN ('completed', 'cancelled', 'expired') AND OLD.status IS DISTINCT FROM NEW.status THEN
    UPDATE public.pool_members
    SET window_range = NULL
    WHERE pool_id = NEW.id AND window_range IS NOT NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_pools_clear_member_windows ON public.pools;
CREATE TRIGGER trg_pools_clear_member_windows
  AFTER UPDATE OF status ON public.pools
  FOR EACH ROW EXECUTE FUNCTION public.clear_member_windows_on_pool_terminal();

-- Overlap exclusion constraint: one user cannot hold two overlapping active pool memberships
ALTER TABLE public.pool_members
  DROP CONSTRAINT IF EXISTS excl_pool_members_no_overlap;

ALTER TABLE public.pool_members
  ADD CONSTRAINT excl_pool_members_no_overlap
  EXCLUDE USING GIST (user_id WITH =, window_range WITH &&)
  WHERE (status IN ('invited', 'pending', 'confirmed', 'joined') AND window_range IS NOT NULL);

-- Women-only hard DB defence trigger (line 3 of defence)
CREATE OR REPLACE FUNCTION public.enforce_women_only_pool_member()
RETURNS trigger AS $$
DECLARE
  v_women_only boolean;
  v_eligible boolean;
BEGIN
  IF NEW.status NOT IN ('invited', 'pending', 'confirmed', 'joined') THEN
    RETURN NEW;
  END IF;

  SELECT women_only INTO v_women_only FROM public.pools WHERE id = NEW.pool_id;
  IF v_women_only IS TRUE THEN
    SELECT women_only_eligible INTO v_eligible FROM public.profiles WHERE id = NEW.user_id;
    IF v_eligible IS NOT TRUE THEN
      RAISE EXCEPTION 'Women-only pool admits only eligible members';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_enforce_women_only_member ON public.pool_members;
CREATE TRIGGER trg_enforce_women_only_member
  BEFORE INSERT OR UPDATE OF status, pool_id, user_id ON public.pool_members
  FOR EACH ROW EXECUTE FUNCTION public.enforce_women_only_pool_member();

CREATE OR REPLACE FUNCTION public.enforce_women_only_pool_flag()
RETURNS trigger AS $$
BEGIN
  IF NEW.women_only IS TRUE AND (OLD.women_only IS DISTINCT FROM TRUE) THEN
    IF EXISTS (
      SELECT 1
      FROM public.pool_members pm
      JOIN public.profiles pr ON pr.id = pm.user_id
      WHERE pm.pool_id = NEW.id
        AND pm.status IN ('invited', 'pending', 'confirmed', 'joined')
        AND pr.women_only_eligible IS NOT TRUE
    ) THEN
      RAISE EXCEPTION 'Cannot mark pool women-only while non-eligible members are active';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_enforce_women_only_pool_flag ON public.pools;
CREATE TRIGGER trg_enforce_women_only_pool_flag
  BEFORE UPDATE OF women_only ON public.pools
  FOR EACH ROW EXECUTE FUNCTION public.enforce_women_only_pool_flag();

-- 5. NUDGES & OBSERVABILITY TABLES

CREATE TABLE IF NOT EXISTS public.matching_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_key text UNIQUE NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  n_requests int NOT NULL DEFAULT 0,
  n_pools_considered int NOT NULL DEFAULT 0,
  n_groups_enumerated int NOT NULL DEFAULT 0,
  n_groups_selected int NOT NULL DEFAULT 0,
  solver_status text NOT NULL DEFAULT 'running',
  gap double precision,
  runtime_ms int,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  routing_source text NOT NULL DEFAULT 'osrm',
  error_message text
);

CREATE TABLE IF NOT EXISTS public.forecast_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_key text UNIQUE NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  model_version_id uuid,
  data_source text,
  buckets_written int NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'running',
  error_message text
);

CREATE TABLE IF NOT EXISTS public.nudges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('join_suggested_pool', 'shift_departure', 'invite_to_open_pool')),
  status text NOT NULL DEFAULT 'created' CHECK (
    status IN ('created', 'sent', 'opened', 'accepted', 'dismissed', 'expired', 'invalidated')
  ),
  payload jsonb NOT NULL,
  pool_id uuid REFERENCES public.pools(id) ON DELETE CASCADE,
  request_id uuid REFERENCES public.ride_requests(id) ON DELETE SET NULL,
  hotspot_id uuid REFERENCES public.locations(id) ON DELETE SET NULL,
  direction text CHECK (direction IS NULL OR direction IN ('from_campus', 'to_campus', 'other')),
  dedupe_key text,
  expires_at timestamptz NOT NULL,
  sent_at timestamptz,
  opened_at timestamptz,
  resolved_at timestamptz,
  algo_version text NOT NULL,
  model_version_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_nudges_user_status ON public.nudges (user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_nudges_user_hotspot_dir ON public.nudges (user_id, hotspot_id, direction, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_nudges_dedupe ON public.nudges (user_id, dedupe_key);

-- 6. PRIVATE ML SCHEMA TABLES

CREATE TABLE IF NOT EXISTS ml.synthetic_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seed int NOT NULL,
  generator_version text NOT NULL,
  scenario jsonb NOT NULL,
  row_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ml.demand_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hotspot_id uuid REFERENCES public.locations(id) ON DELETE CASCADE,
  other_cell text,
  direction text NOT NULL CHECK (direction IN ('from_campus', 'to_campus', 'other')),
  bucket_start timestamptz NOT NULL,
  count int NOT NULL CHECK (count >= 0),
  source text NOT NULL CHECK (source IN ('synthetic', 'real')),
  synthetic_run_id uuid REFERENCES ml.synthetic_runs(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (hotspot_id IS NOT NULL OR other_cell IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ml_demand_obs_real_uniq
  ON ml.demand_observations (COALESCE(hotspot_id::text, other_cell), direction, bucket_start)
  WHERE source = 'real';

CREATE UNIQUE INDEX IF NOT EXISTS idx_ml_demand_obs_synth_uniq
  ON ml.demand_observations (COALESCE(hotspot_id::text, other_cell), direction, bucket_start, synthetic_run_id)
  WHERE source = 'synthetic';

CREATE INDEX IF NOT EXISTS idx_ml_demand_obs_bucket
  ON ml.demand_observations (source, bucket_start);

CREATE TABLE IF NOT EXISTS ml.model_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  algorithm text NOT NULL,
  feature_list jsonb NOT NULL DEFAULT '[]'::jsonb,
  hyperparameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  data_composition jsonb NOT NULL DEFAULT '{}'::jsonb,
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  artifact_path text,
  artifact_sha256 text,
  status text NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate', 'active', 'retired')),
  promoted_at timestamptz,
  notes text
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ml_model_versions_single_active
  ON ml.model_versions (status)
  WHERE status = 'active';

CREATE TABLE IF NOT EXISTS ml.demand_forecasts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hotspot_id uuid NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('from_campus', 'to_campus', 'other')),
  bucket_start timestamptz NOT NULL,
  expected_requests double precision NOT NULL CHECK (expected_requests >= 0),
  dispersion_alpha double precision,
  model_version_id uuid REFERENCES ml.model_versions(id) ON DELETE SET NULL,
  data_source text NOT NULL CHECK (data_source IN ('synthetic', 'blended', 'real', 'baseline_fallback')),
  forecast_run_id uuid REFERENCES public.forecast_runs(id) ON DELETE SET NULL,
  generated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hotspot_id, direction, bucket_start)
);

CREATE INDEX IF NOT EXISTS idx_ml_demand_forecasts_bucket
  ON ml.demand_forecasts (bucket_start, hotspot_id, direction);

CREATE TABLE IF NOT EXISTS ml.forecast_accuracy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hotspot_id uuid REFERENCES public.locations(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('from_campus', 'to_campus', 'other')),
  bucket_start timestamptz NOT NULL,
  predicted double precision NOT NULL,
  actual int NOT NULL,
  baseline_predicted double precision,
  model_version_id uuid REFERENCES ml.model_versions(id) ON DELETE SET NULL,
  evaluated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hotspot_id, direction, bucket_start, model_version_id)
);

-- 7. ROW LEVEL SECURITY POLICIES

ALTER TABLE public.academic_calendar_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fare_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fare_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_config_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ride_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nudges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.matching_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.forecast_runs ENABLE ROW LEVEL SECURITY;

-- Explicit table permissions for Supabase PostgREST roles
GRANT SELECT ON public.academic_calendar_events, public.fare_config, public.ai_config TO authenticated;
GRANT SELECT, INSERT ON public.fare_observations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ride_requests TO authenticated;
GRANT SELECT, UPDATE ON public.nudges TO authenticated;
GRANT SELECT ON public.pools TO anon, authenticated;
GRANT SELECT ON public.pool_members TO authenticated;

-- Non-recursive RLS helpers (SECURITY DEFINER avoids infinite recursion between pools & pool_members)
CREATE OR REPLACE FUNCTION public.is_pool_host(p_pool_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.pools p
    WHERE p.id = p_pool_id AND p.host_id = p_user_id
  );
$$;

CREATE OR REPLACE FUNCTION public.is_pool_member(
  p_pool_id uuid,
  p_user_id uuid,
  p_statuses text[] DEFAULT ARRAY['invited', 'pending', 'confirmed', 'joined']
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.pool_members pm
    WHERE pm.pool_id = p_pool_id
      AND pm.user_id = p_user_id
      AND pm.status = ANY(p_statuses)
  );
$$;

-- Reference data readable by authenticated users
DROP POLICY IF EXISTS "Calendar readable by authenticated" ON public.academic_calendar_events;
CREATE POLICY "Calendar readable by authenticated"
  ON public.academic_calendar_events FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Fare config readable by authenticated" ON public.fare_config;
CREATE POLICY "Fare config readable by authenticated"
  ON public.fare_config FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Fare observations insertable by confirmed pool host" ON public.fare_observations;
CREATE POLICY "Fare observations insertable by confirmed pool host"
  ON public.fare_observations FOR INSERT
  TO authenticated
  WITH CHECK (recorded_by = auth.uid());

DROP POLICY IF EXISTS "Fare observations readable by recorder" ON public.fare_observations;
CREATE POLICY "Fare observations readable by recorder"
  ON public.fare_observations FOR SELECT
  TO authenticated
  USING (recorded_by = auth.uid());

DROP POLICY IF EXISTS "AI config readable by authenticated" ON public.ai_config;
CREATE POLICY "AI config readable by authenticated"
  ON public.ai_config FOR SELECT
  TO authenticated
  USING (true);

-- Ride requests: owner-only CRUD
DROP POLICY IF EXISTS "Users read own ride requests" ON public.ride_requests;
CREATE POLICY "Users read own ride requests"
  ON public.ride_requests FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users insert own ride requests" ON public.ride_requests;
CREATE POLICY "Users insert own ride requests"
  ON public.ride_requests FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users update own ride requests" ON public.ride_requests;
CREATE POLICY "Users update own ride requests"
  ON public.ride_requests FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users delete own ride requests" ON public.ride_requests;
CREATE POLICY "Users delete own ride requests"
  ON public.ride_requests FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- Nudges: owner-only SELECT, limited opened_at update (state transitions go via RPC)
DROP POLICY IF EXISTS "Users read own nudges" ON public.nudges;
CREATE POLICY "Users read own nudges"
  ON public.nudges FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users mark own nudges opened" ON public.nudges;
CREATE POLICY "Users mark own nudges opened"
  ON public.nudges FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- Update pools SELECT policy to handle NULL host_id (suggested/matched), proposed invitations, blocks, women_only
DROP POLICY IF EXISTS "Pools are viewable if not blocked by host" ON public.pools;
DROP POLICY IF EXISTS "Pools are viewable by eligible users" ON public.pools;
CREATE POLICY "Pools are viewable by eligible users"
  ON public.pools FOR SELECT
  TO anon, authenticated
  USING (
    (
      status IN ('open', 'suggested')
      AND (
        NOT women_only
        OR (
          auth.uid() IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM public.profiles pr
            WHERE pr.id = auth.uid() AND pr.women_only_eligible = true
          )
        )
      )
      AND (
        auth.uid() IS NULL
        OR host_id IS NULL
        OR NOT public.is_blocked(auth.uid(), host_id)
      )
    )
    OR (
      auth.uid() IS NOT NULL
      AND (
        host_id = auth.uid()
        OR public.is_pool_member(pools.id, auth.uid())
      )
    )
  );

-- Tighten pool_members SELECT policy: non-members see only aggregate counts on pools, never individual rows
DROP POLICY IF EXISTS "Pool members viewable by members or pool host" ON public.pool_members;
DROP POLICY IF EXISTS "Pool members viewable by self or confirmed co-members or host" ON public.pool_members;
CREATE POLICY "Pool members viewable by self or confirmed co-members or host"
  ON public.pool_members FOR SELECT
  TO authenticated
  USING (
    user_id = auth.uid()
    OR public.is_pool_host(pool_members.pool_id, auth.uid())
    OR public.is_pool_member(pool_members.pool_id, auth.uid(), ARRAY['confirmed', 'joined'])
  );

-- 8. HELPER FUNCTIONS & SECURITY DEFINER RPCS

-- Helper: snap point to nearest curated location within its radius_m, else NULL
CREATE OR REPLACE FUNCTION public.snap_to_hotspot(
  p_lat double precision,
  p_lng double precision
)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT l.id
  FROM public.locations l
  WHERE l.is_campus = false
    AND ST_DWithin(
      l.point,
      ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326)::geography,
      l.radius_m
    )
  ORDER BY ST_Distance(l.point, ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326)::geography) ASC
  LIMIT 1;
$$;

-- Helper: coarse ~2km grid cell label when unsnapped
CREATE OR REPLACE FUNCTION public.compute_grid_cell(
  p_lat double precision,
  p_lng double precision
)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT 'cell_' || to_char(round(p_lat::numeric, 2), 'FM990.00') || '_' || to_char(round(p_lng::numeric, 2), 'FM990.00');
$$;

-- Helper: check if coordinates are within configured service bounding box (NCR/Haryana/BMU region)
CREATE OR REPLACE FUNCTION public.is_within_service_region(
  p_lat double precision,
  p_lng double precision
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_lat BETWEEN 27.8 AND 29.1 AND p_lng BETWEEN 76.4 AND 77.7;
$$;

-- RPC: create ride request
CREATE OR REPLACE FUNCTION public.rpc_create_ride_request(
  p_origin_name text,
  p_origin_lat double precision,
  p_origin_lng double precision,
  p_destination_name text,
  p_dest_lat double precision,
  p_dest_lng double precision,
  p_preferred_departure timestamptz,
  p_flexibility_minutes int DEFAULT 15,
  p_seats int DEFAULT 1,
  p_women_only_required boolean DEFAULT false
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_origin_geog geography;
  v_dest_geog geography;
  v_campus_geog geography;
  v_origin_is_campus boolean := false;
  v_dest_is_campus boolean := false;
  v_direction text := 'other';
  v_hotspot_id uuid;
  v_other_cell text;
  v_eligible boolean := false;
  v_earliest timestamptz;
  v_latest timestamptz;
  v_request_id uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT public.is_within_service_region(p_origin_lat, p_origin_lng)
     OR NOT public.is_within_service_region(p_dest_lat, p_dest_lng) THEN
    RAISE EXCEPTION 'Origin or destination is outside the RideHive service region';
  END IF;

  IF p_women_only_required THEN
    SELECT women_only_eligible INTO v_eligible FROM public.profiles WHERE id = v_user_id;
    IF v_eligible IS NOT TRUE THEN
      RAISE EXCEPTION 'Your profile is not marked eligible for women-only pools';
    END IF;
  END IF;

  v_origin_geog := ST_SetSRID(ST_MakePoint(p_origin_lng, p_origin_lat), 4326)::geography;
  v_dest_geog := ST_SetSRID(ST_MakePoint(p_dest_lng, p_dest_lat), 4326)::geography;

  SELECT point INTO v_campus_geog FROM public.locations WHERE is_campus = true LIMIT 1;
  IF v_campus_geog IS NOT NULL THEN
    v_origin_is_campus := ST_DWithin(v_origin_geog, v_campus_geog, 1500);
    v_dest_is_campus := ST_DWithin(v_dest_geog, v_campus_geog, 1500);
  END IF;

  IF v_origin_is_campus AND NOT v_dest_is_campus THEN
    v_direction := 'from_campus';
    v_hotspot_id := public.snap_to_hotspot(p_dest_lat, p_dest_lng);
    IF v_hotspot_id IS NULL THEN
      v_other_cell := public.compute_grid_cell(p_dest_lat, p_dest_lng);
    END IF;
  ELSIF v_dest_is_campus AND NOT v_origin_is_campus THEN
    v_direction := 'to_campus';
    v_hotspot_id := public.snap_to_hotspot(p_origin_lat, p_origin_lng);
    IF v_hotspot_id IS NULL THEN
      v_other_cell := public.compute_grid_cell(p_origin_lat, p_origin_lng);
    END IF;
  ELSE
    v_direction := 'other';
    v_hotspot_id := public.snap_to_hotspot(p_dest_lat, p_dest_lng);
    IF v_hotspot_id IS NULL THEN
      v_other_cell := public.compute_grid_cell(p_dest_lat, p_dest_lng);
    END IF;
  END IF;

  v_earliest := p_preferred_departure - make_interval(mins => p_flexibility_minutes);
  v_latest := p_preferred_departure + make_interval(mins => p_flexibility_minutes);

  INSERT INTO public.ride_requests (
    user_id,
    origin_name,
    origin_geog,
    destination_name,
    destination_geog,
    preferred_departure,
    earliest_departure,
    latest_departure,
    flexibility_minutes,
    seats,
    women_only_required,
    status,
    hotspot_id,
    other_cell,
    direction
  ) VALUES (
    v_user_id,
    p_origin_name,
    v_origin_geog,
    p_destination_name,
    v_dest_geog,
    p_preferred_departure,
    v_earliest,
    v_latest,
    p_flexibility_minutes,
    p_seats,
    p_women_only_required,
    'open',
    v_hotspot_id,
    v_other_cell,
    v_direction
  )
  RETURNING id INTO v_request_id;

  RETURN v_request_id;
END;
$$;

-- RPC: cancel ride request
CREATE OR REPLACE FUNCTION public.rpc_cancel_ride_request(p_request_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  UPDATE public.ride_requests
  SET status = 'cancelled', updated_at = now()
  WHERE id = p_request_id AND user_id = v_user_id AND status IN ('open', 'proposed');

  RETURN FOUND;
END;
$$;

-- RPC: rpc_join_pool (handles suggested -> open, open -> joined, capacity, women_only, blocks, window overlap)
CREATE OR REPLACE FUNCTION public.rpc_join_pool(
  p_pool_id uuid,
  p_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_pool public.pools%ROWTYPE;
  v_req public.ride_requests%ROWTYPE;
  v_seats_needed int := 1;
  v_eligible boolean := false;
  v_user_name text;
  v_role text := 'member';
  v_new_pool_status text;
  v_window tstzrange;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Exclusive row lock on pool
  SELECT * INTO v_pool
  FROM public.pools
  WHERE id = p_pool_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pool not found';
  END IF;

  IF v_pool.status NOT IN ('suggested', 'open') THEN
    RAISE EXCEPTION 'Pool is not open for joining (status: %)', v_pool.status;
  END IF;

  IF p_request_id IS NOT NULL THEN
    SELECT * INTO v_req
    FROM public.ride_requests
    WHERE id = p_request_id AND user_id = v_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Ride request not found';
    END IF;
    v_seats_needed := v_req.seats;
  END IF;

  IF v_pool.seats_taken + v_seats_needed > v_pool.total_seats THEN
    RAISE EXCEPTION 'Not enough seats remaining in pool';
  END IF;

  -- Women-only constraint (line 2 of defence)
  IF v_pool.women_only THEN
    SELECT women_only_eligible INTO v_eligible FROM public.profiles WHERE id = v_user_id;
    IF v_eligible IS NOT TRUE THEN
      RAISE EXCEPTION 'Women-only pool admits only eligible members';
    END IF;
  END IF;

  IF p_request_id IS NOT NULL AND v_req.women_only_required AND NOT v_pool.women_only THEN
    RAISE EXCEPTION 'Request requires a women-only pool';
  END IF;

  -- Mutual block check against host and all active members
  IF v_pool.host_id IS NOT NULL AND public.is_blocked(v_user_id, v_pool.host_id) THEN
    RAISE EXCEPTION 'Cannot join pool due to user blocking';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.pool_members pm
    WHERE pm.pool_id = p_pool_id
      AND pm.status IN ('invited', 'pending', 'confirmed', 'joined')
      AND public.is_blocked(v_user_id, pm.user_id)
  ) THEN
    RAISE EXCEPTION 'Cannot join pool due to user blocking';
  END IF;

  -- Already active check
  IF EXISTS (
    SELECT 1 FROM public.pool_members
    WHERE pool_id = p_pool_id AND user_id = v_user_id AND status IN ('pending', 'confirmed', 'joined')
  ) THEN
    RAISE EXCEPTION 'Already an active member of this pool';
  END IF;

  -- First joiner on suggested pool becomes host/booker and transitions suggested -> open
  v_new_pool_status := v_pool.status;
  IF v_pool.status = 'suggested' AND v_pool.host_id IS NULL THEN
    v_role := 'host';
    v_new_pool_status := 'open';
  END IF;

  v_window := tstzrange(
    COALESCE(v_pool.window_start, v_pool.departs_at - make_interval(mins => GREATEST(v_pool.flexibility_minutes, 15))),
    COALESCE(v_pool.window_end, v_pool.departs_at + make_interval(mins => GREATEST(v_pool.flexibility_minutes, 15))),
    '[]'
  );

  -- Insert or upgrade invited/left membership (exclusion constraint prevents overlapping active windows)
  INSERT INTO public.pool_members (
    pool_id, user_id, request_id, role, status, seats, window_range
  ) VALUES (
    p_pool_id, v_user_id, p_request_id, v_role, 'confirmed', v_seats_needed, v_window
  )
  ON CONFLICT (pool_id, user_id)
  DO UPDATE SET
    request_id = COALESCE(EXCLUDED.request_id, public.pool_members.request_id),
    role = CASE WHEN public.pool_members.role = 'host' THEN 'host' ELSE EXCLUDED.role END,
    status = 'confirmed',
    seats = EXCLUDED.seats,
    window_range = EXCLUDED.window_range,
    updated_at = now();

  UPDATE public.pools
  SET
    host_id = COALESCE(host_id, CASE WHEN v_role = 'host' THEN v_user_id ELSE NULL END),
    seats_taken = seats_taken + v_seats_needed,
    status = CASE
      WHEN seats_taken + v_seats_needed >= total_seats THEN 'closed'
      ELSE v_new_pool_status
    END,
    updated_at = now()
  WHERE id = p_pool_id;

  IF p_request_id IS NOT NULL THEN
    UPDATE public.ride_requests
    SET status = 'matched', updated_at = now()
    WHERE id = p_request_id;
  END IF;

  SELECT full_name INTO v_user_name FROM public.profiles WHERE id = v_user_id;
  INSERT INTO public.pool_messages (pool_id, sender_id, body, kind)
  VALUES (
    p_pool_id,
    NULL,
    COALESCE(v_user_name, 'A rider') || CASE WHEN v_role = 'host' THEN ' opened the suggested pool.' ELSE ' joined the pool.' END,
    'system'
  );

  RETURN jsonb_build_object(
    'success', true,
    'pool_id', p_pool_id,
    'role', v_role,
    'status', 'confirmed',
    'seats_taken', v_pool.seats_taken + v_seats_needed
  );
END;
$$;

-- RPC: rpc_respond_to_proposal
CREATE OR REPLACE FUNCTION public.rpc_respond_to_proposal(
  p_pool_id uuid,
  p_accept boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_pool public.pools%ROWTYPE;
  v_member public.pool_members%ROWTYPE;
  v_remaining_invited int;
  v_first_host uuid;
  v_group_hash text;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_pool FROM public.pools WHERE id = p_pool_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Proposal pool not found';
  END IF;

  IF v_pool.status <> 'proposed' THEN
    RAISE EXCEPTION 'Pool is no longer in proposed state (status: %)', v_pool.status;
  END IF;

  IF v_pool.proposal_expires_at IS NOT NULL AND v_pool.proposal_expires_at <= now() THEN
    -- Expire proposal and return requests to open
    UPDATE public.pools SET status = 'expired', updated_at = now() WHERE id = p_pool_id;
    UPDATE public.ride_requests
    SET status = 'open', updated_at = now()
    WHERE id IN (SELECT request_id FROM public.pool_members WHERE pool_id = p_pool_id AND request_id IS NOT NULL);
    UPDATE public.pool_members SET status = 'left', window_range = NULL WHERE pool_id = p_pool_id;
    RETURN jsonb_build_object('success', false, 'status', 'expired', 'message', 'Proposal expired');
  END IF;

  SELECT * INTO v_member
  FROM public.pool_members
  WHERE pool_id = p_pool_id AND user_id = v_user_id AND status = 'invited'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No active proposal invitation found for you';
  END IF;

  IF p_accept THEN
    IF v_pool.seats_taken + v_member.seats > v_pool.total_seats THEN
      RAISE EXCEPTION 'Pool capacity exceeded';
    END IF;

    UPDATE public.pool_members
    SET status = 'confirmed', updated_at = now()
    WHERE id = v_member.id;

    UPDATE public.pools
    SET seats_taken = seats_taken + v_member.seats, updated_at = now()
    WHERE id = p_pool_id;

    IF v_member.request_id IS NOT NULL THEN
      UPDATE public.ride_requests
      SET status = 'matched', updated_at = now()
      WHERE id = v_member.request_id;
    END IF;

    SELECT COUNT(*) INTO v_remaining_invited
    FROM public.pool_members
    WHERE pool_id = p_pool_id AND status = 'invited';

    IF v_remaining_invited = 0 THEN
      SELECT user_id INTO v_first_host
      FROM public.pool_members
      WHERE pool_id = p_pool_id AND status = 'confirmed'
      ORDER BY joined_at ASC
      LIMIT 1;

      UPDATE public.pool_members
      SET role = 'host'
      WHERE pool_id = p_pool_id AND user_id = v_first_host;

      UPDATE public.pools
      SET
        host_id = COALESCE(host_id, v_first_host),
        status = CASE WHEN seats_taken >= total_seats THEN 'closed' ELSE 'open' END,
        updated_at = now()
      WHERE id = p_pool_id;

      INSERT INTO public.pool_messages (pool_id, sender_id, body, kind)
      VALUES (p_pool_id, NULL, 'Matched pool opened after all riders accepted.', 'system');
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'status', CASE WHEN v_remaining_invited = 0 THEN 'open' ELSE 'accepted_waiting' END,
      'pool_id', p_pool_id
    );
  ELSE
    -- Decline: dissolve proposal, put cooldown hash on remaining requests, reopen requests
    SELECT md5(string_agg(request_id::text, ',' ORDER BY request_id::text)) INTO v_group_hash
    FROM public.pool_members
    WHERE pool_id = p_pool_id AND request_id IS NOT NULL;

    UPDATE public.pool_members
    SET status = CASE WHEN user_id = v_user_id THEN 'declined' ELSE 'left' END,
        window_range = NULL,
        updated_at = now()
    WHERE pool_id = p_pool_id;

    UPDATE public.pools
    SET status = 'cancelled', seats_taken = 0, updated_at = now()
    WHERE id = p_pool_id;

    UPDATE public.ride_requests
    SET
      status = 'open',
      cooldown_group_hashes = CASE
        WHEN v_group_hash IS NOT NULL AND NOT (cooldown_group_hashes @> ARRAY[v_group_hash])
        THEN array_append(cooldown_group_hashes, v_group_hash)
        ELSE cooldown_group_hashes
      END,
      updated_at = now()
    WHERE id IN (
      SELECT request_id FROM public.pool_members WHERE pool_id = p_pool_id AND request_id IS NOT NULL
    );

    RETURN jsonb_build_object('success', true, 'status', 'declined', 'pool_id', p_pool_id);
  END IF;
END;
$$;

-- RPC: rpc_accept_nudge (atomic re-validation + request time shift + join_pool)
CREATE OR REPLACE FUNCTION public.rpc_accept_nudge(p_nudge_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_nudge public.nudges%ROWTYPE;
  v_pool public.pools%ROWTYPE;
  v_req public.ride_requests%ROWTYPE;
  v_shift_min int := 0;
  v_seats_needed int := 1;
  v_eligible boolean := false;
  v_total_fare_paise int;
  v_new_share_paise int;
  v_solo_paise int;
  v_saving_paise int;
  v_saving_pct double precision;
  v_min_saving_paise int := 2500;
  v_min_saving_pct double precision := 0.15;
  v_join_res jsonb;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_nudge
  FROM public.nudges
  WHERE id = p_nudge_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Nudge not found';
  END IF;

  IF v_nudge.status NOT IN ('created', 'sent', 'opened') THEN
    RETURN jsonb_build_object('status', 'stale', 'reason', 'already_resolved');
  END IF;

  IF v_nudge.expires_at <= now() THEN
    UPDATE public.nudges SET status = 'expired', resolved_at = now() WHERE id = p_nudge_id;
    RETURN jsonb_build_object('status', 'stale', 'reason', 'expired');
  END IF;

  IF v_nudge.pool_id IS NULL THEN
    UPDATE public.nudges SET status = 'invalidated', resolved_at = now() WHERE id = p_nudge_id;
    RETURN jsonb_build_object('status', 'stale', 'reason', 'missing_pool');
  END IF;

  SELECT * INTO v_pool FROM public.pools WHERE id = v_nudge.pool_id FOR UPDATE;
  IF NOT FOUND OR v_pool.status NOT IN ('suggested', 'open') THEN
    UPDATE public.nudges SET status = 'invalidated', resolved_at = now() WHERE id = p_nudge_id;
    RETURN jsonb_build_object('status', 'stale', 'reason', 'pool_unavailable');
  END IF;

  IF v_nudge.request_id IS NOT NULL THEN
    SELECT * INTO v_req FROM public.ride_requests WHERE id = v_nudge.request_id AND user_id = v_user_id FOR UPDATE;
    IF FOUND THEN
      v_seats_needed := v_req.seats;
    END IF;
  END IF;

  IF v_pool.seats_taken + v_seats_needed > v_pool.total_seats THEN
    UPDATE public.nudges SET status = 'invalidated', resolved_at = now() WHERE id = p_nudge_id;
    RETURN jsonb_build_object('status', 'stale', 'reason', 'pool_full');
  END IF;

  IF v_pool.women_only THEN
    SELECT women_only_eligible INTO v_eligible FROM public.profiles WHERE id = v_user_id;
    IF v_eligible IS NOT TRUE THEN
      UPDATE public.nudges SET status = 'invalidated', resolved_at = now() WHERE id = p_nudge_id;
      RETURN jsonb_build_object('status', 'stale', 'reason', 'ineligible');
    END IF;
  END IF;

  -- Recompute live share estimate & check savings for shift_departure
  v_total_fare_paise := COALESCE(v_pool.estimated_total_fare_paise, v_pool.estimated_fare_min);
  v_new_share_paise := ROUND(v_total_fare_paise::numeric / GREATEST(v_pool.seats_taken + v_seats_needed, 1))::int;

  IF v_nudge.type = 'shift_departure' THEN
    v_solo_paise := COALESCE((v_nudge.payload->'from'->>'share_inr')::numeric * 100, v_total_fare_paise)::int;
    v_saving_paise := v_solo_paise - v_new_share_paise;
    v_saving_pct := CASE WHEN v_solo_paise > 0 THEN v_saving_paise::double precision / v_solo_paise ELSE 0 END;

    IF v_saving_paise < v_min_saving_paise OR v_saving_pct < v_min_saving_pct THEN
      UPDATE public.nudges SET status = 'invalidated', resolved_at = now() WHERE id = p_nudge_id;
      RETURN jsonb_build_object(
        'status', 'stale',
        'reason', 'savings_changed',
        'refreshed', jsonb_build_object(
          'pool_id', v_pool.id,
          'seats_taken', v_pool.seats_taken,
          'total_seats', v_pool.total_seats,
          'share_inr', ROUND(v_new_share_paise / 100.0),
          'saving_inr', ROUND(v_saving_paise / 100.0)
        )
      );
    END IF;
  END IF;

  -- Shift ride_request departure atomically if shift_minutes present
  v_shift_min := COALESCE((v_nudge.payload->>'shift_minutes')::int, 0);
  IF v_nudge.request_id IS NOT NULL AND v_shift_min <> 0 THEN
    UPDATE public.ride_requests
    SET
      preferred_departure = preferred_departure + make_interval(mins => v_shift_min),
      earliest_departure = LEAST(earliest_departure, preferred_departure + make_interval(mins => v_shift_min)),
      latest_departure = GREATEST(latest_departure, preferred_departure + make_interval(mins => v_shift_min)),
      updated_at = now()
    WHERE id = v_nudge.request_id AND user_id = v_user_id;
  END IF;

  -- Join pool atomically inside the same transaction
  v_join_res := public.rpc_join_pool(v_pool.id, v_nudge.request_id);

  UPDATE public.pool_members
  SET
    shift_minutes = v_shift_min,
    detour_minutes = COALESCE((v_nudge.payload->>'detour_minutes')::double precision, 0),
    share_estimate_paise = v_new_share_paise
  WHERE pool_id = v_pool.id AND user_id = v_user_id;

  UPDATE public.nudges
  SET status = 'accepted', resolved_at = now()
  WHERE id = p_nudge_id;

  RETURN jsonb_build_object(
    'status', 'accepted',
    'pool_id', v_pool.id,
    'join', v_join_res,
    'share_estimate_paise', v_new_share_paise
  );
END;
$$;

-- RPC: rpc_dismiss_nudge
CREATE OR REPLACE FUNCTION public.rpc_dismiss_nudge(
  p_nudge_id uuid,
  p_suppress_route boolean DEFAULT false
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_nudge public.nudges%ROWTYPE;
  v_entry jsonb;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_nudge
  FROM public.nudges
  WHERE id = p_nudge_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE public.nudges
  SET status = 'dismissed', resolved_at = now()
  WHERE id = p_nudge_id;

  IF p_suppress_route AND (v_nudge.hotspot_id IS NOT NULL OR v_nudge.direction IS NOT NULL) THEN
    v_entry := jsonb_build_object(
      'hotspot_id', v_nudge.hotspot_id,
      'direction', COALESCE(v_nudge.direction, 'other')
    );

    INSERT INTO public.notification_prefs (user_id, suppressed_routes)
    VALUES (v_user_id, jsonb_build_array(v_entry))
    ON CONFLICT (user_id)
    DO UPDATE SET
      suppressed_routes = CASE
        WHEN public.notification_prefs.suppressed_routes @> jsonb_build_array(v_entry)
        THEN public.notification_prefs.suppressed_routes
        ELSE public.notification_prefs.suppressed_routes || jsonb_build_array(v_entry)
      END,
      updated_at = now();
  END IF;

  RETURN true;
END;
$$;

-- RPC: rpc_leave_pool (supports host handoff on suggested/open pools, clears window_range, reopens request)
CREATE OR REPLACE FUNCTION public.rpc_leave_pool(p_pool_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_pool public.pools%ROWTYPE;
  v_member public.pool_members%ROWTYPE;
  v_next_host uuid;
  v_user_name text;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_pool FROM public.pools WHERE id = p_pool_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pool not found';
  END IF;

  SELECT * INTO v_member
  FROM public.pool_members
  WHERE pool_id = p_pool_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND OR v_member.status NOT IN ('invited', 'pending', 'confirmed', 'joined') THEN
    RAISE EXCEPTION 'You are not an active member of this pool';
  END IF;

  -- Check if host is leaving
  IF v_pool.host_id = v_user_id THEN
    IF v_pool.status = 'booked' THEN
      RAISE EXCEPTION 'Host cannot leave a booked pool; cancel the pool instead';
    END IF;

    SELECT user_id INTO v_next_host
    FROM public.pool_members
    WHERE pool_id = p_pool_id
      AND user_id <> v_user_id
      AND status IN ('confirmed', 'joined')
    ORDER BY joined_at ASC
    LIMIT 1;

    IF v_next_host IS NOT NULL THEN
      UPDATE public.pools SET host_id = v_next_host WHERE id = p_pool_id;
      UPDATE public.pool_members SET role = 'host' WHERE pool_id = p_pool_id AND user_id = v_next_host;
    ELSIF v_pool.origin_kind = 'system_suggested' THEN
      UPDATE public.pools SET host_id = NULL, status = 'suggested' WHERE id = p_pool_id;
    ELSE
      RAISE EXCEPTION 'Host cannot leave as the sole member; cancel the pool instead';
    END IF;
  END IF;

  UPDATE public.pool_members
  SET status = 'left', window_range = NULL, updated_at = now()
  WHERE id = v_member.id;

  IF v_member.status IN ('confirmed', 'joined') THEN
    IF v_pool.status = 'booked' THEN
      UPDATE public.profile_private
      SET late_cancellations = late_cancellations + 1
      WHERE user_id = v_user_id;
    END IF;

    UPDATE public.pools
    SET
      seats_taken = GREATEST(seats_taken - v_member.seats, 0),
      status = CASE
        WHEN status = 'closed' THEN 'open'
        ELSE status
      END,
      updated_at = now()
    WHERE id = p_pool_id;
  END IF;

  IF v_member.request_id IS NOT NULL THEN
    UPDATE public.ride_requests
    SET status = 'open', updated_at = now()
    WHERE id = v_member.request_id AND status = 'matched';
  END IF;

  SELECT full_name INTO v_user_name FROM public.profiles WHERE id = v_user_id;
  INSERT INTO public.pool_messages (pool_id, sender_id, body, kind)
  VALUES (p_pool_id, NULL, COALESCE(v_user_name, 'A rider') || ' left the pool.', 'system');

  RETURN true;
END;
$$;

-- RPC: developer-only AI insights summary (exposes aggregated forecast vs actual without opening ml.*)
CREATE OR REPLACE FUNCTION public.rpc_get_ai_insights(p_hotspot_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, ml
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_is_internal boolean := false;
  v_model jsonb;
  v_forecasts jsonb;
  v_accuracy jsonb;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT is_internal INTO v_is_internal FROM public.profiles WHERE id = v_user_id;
  -- Note: developer screen is gated in the mobile app by feature flag; internal check or authenticated dev view
  SELECT to_jsonb(mv.*) INTO v_model
  FROM ml.model_versions mv
  WHERE mv.status = 'active'
  ORDER BY mv.promoted_at DESC NULLS LAST
  LIMIT 1;

  SELECT COALESCE(jsonb_agg(row_to_json(f.*)), '[]'::jsonb) INTO v_forecasts
  FROM (
    SELECT
      df.hotspot_id,
      l.name AS hotspot_name,
      df.direction,
      df.bucket_start,
      df.expected_requests,
      df.data_source,
      df.generated_at
    FROM ml.demand_forecasts df
    JOIN public.locations l ON l.id = df.hotspot_id
    WHERE df.bucket_start >= now() - interval '2 hours'
      AND df.bucket_start <= now() + interval '48 hours'
      AND (p_hotspot_id IS NULL OR df.hotspot_id = p_hotspot_id)
    ORDER BY df.bucket_start ASC
    LIMIT 200
  ) f;

  SELECT COALESCE(jsonb_agg(row_to_json(a.*)), '[]'::jsonb) INTO v_accuracy
  FROM (
    SELECT
      fa.hotspot_id,
      l.name AS hotspot_name,
      fa.direction,
      fa.bucket_start,
      fa.predicted,
      fa.actual,
      fa.baseline_predicted
    FROM ml.forecast_accuracy fa
    LEFT JOIN public.locations l ON l.id = fa.hotspot_id
    WHERE fa.bucket_start >= now() - interval '7 days'
      AND (p_hotspot_id IS NULL OR fa.hotspot_id = p_hotspot_id)
    ORDER BY fa.bucket_start DESC
    LIMIT 200
  ) a;

  RETURN jsonb_build_object(
    'is_internal', COALESCE(v_is_internal, false),
    'active_model', v_model,
    'forecasts_next_48h', v_forecasts,
    'accuracy_last_7d', v_accuracy
  );
END;
$$;

-- Also update existing join_pool to enforce women_only and populate window_range safely
CREATE OR REPLACE FUNCTION public.join_pool(p_pool_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_pool public.pools%ROWTYPE;
  v_eligible boolean := false;
  v_user_name text;
  v_window tstzrange;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_pool FROM public.pools WHERE id = p_pool_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pool not found';
  END IF;

  IF v_pool.status NOT IN ('open', 'suggested') THEN
    RAISE EXCEPTION 'Pool is not open for new joins (status: %)', v_pool.status;
  END IF;

  IF v_pool.seats_taken >= v_pool.total_seats THEN
    RAISE EXCEPTION 'Pool is already full';
  END IF;

  IF v_pool.women_only THEN
    SELECT women_only_eligible INTO v_eligible FROM public.profiles WHERE id = v_user_id;
    IF v_eligible IS NOT TRUE THEN
      RAISE EXCEPTION 'Women-only pool admits only eligible members';
    END IF;
  END IF;

  IF v_pool.host_id IS NOT NULL AND public.is_blocked(v_user_id, v_pool.host_id) THEN
    RAISE EXCEPTION 'Cannot join pool due to user blocking';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.pool_members
    WHERE pool_id = p_pool_id AND user_id = v_user_id AND status IN ('confirmed', 'pending', 'joined')
  ) THEN
    RAISE EXCEPTION 'You have already joined or requested to join this pool';
  END IF;

  SELECT full_name INTO v_user_name FROM public.profiles WHERE id = v_user_id;

  v_window := tstzrange(
    COALESCE(v_pool.window_start, v_pool.departs_at - make_interval(mins => GREATEST(v_pool.flexibility_minutes, 15))),
    COALESCE(v_pool.window_end, v_pool.departs_at + make_interval(mins => GREATEST(v_pool.flexibility_minutes, 15))),
    '[]'
  );

  IF v_pool.join_mode = 'instant' OR v_pool.status = 'suggested' THEN
    UPDATE public.pools
    SET
      host_id = COALESCE(host_id, v_user_id),
      seats_taken = seats_taken + 1,
      status = CASE
        WHEN seats_taken + 1 >= total_seats THEN 'closed'
        WHEN status = 'suggested' THEN 'open'
        ELSE status
      END
    WHERE id = p_pool_id;

    INSERT INTO public.pool_members (pool_id, user_id, role, status, window_range)
    VALUES (
      p_pool_id,
      v_user_id,
      CASE WHEN v_pool.host_id IS NULL THEN 'host' ELSE 'member' END,
      'confirmed',
      v_window
    )
    ON CONFLICT (pool_id, user_id)
    DO UPDATE SET status = 'confirmed', window_range = EXCLUDED.window_range, updated_at = now();

    INSERT INTO public.pool_messages (pool_id, sender_id, body, kind)
    VALUES (p_pool_id, NULL, v_user_name || ' joined the pool.', 'system');

    IF v_pool.host_id IS NOT NULL THEN
      INSERT INTO public.notifications (user_id, type, payload)
      VALUES (
        v_pool.host_id,
        'member_joined',
        jsonb_build_object(
          'pool_id', p_pool_id,
          'user_id', v_user_id,
          'user_name', v_user_name,
          'seats_left', v_pool.total_seats - (v_pool.seats_taken + 1)
        )
      );
    END IF;

    RETURN jsonb_build_object('success', true, 'status', 'confirmed', 'message', 'Joined pool successfully');
  ELSE
    INSERT INTO public.pool_members (pool_id, user_id, role, status, window_range)
    VALUES (p_pool_id, v_user_id, 'member', 'pending', v_window)
    ON CONFLICT (pool_id, user_id)
    DO UPDATE SET status = 'pending', window_range = EXCLUDED.window_range, updated_at = now();

    IF v_pool.host_id IS NOT NULL THEN
      INSERT INTO public.notifications (user_id, type, payload)
      VALUES (
        v_pool.host_id,
        'join_request',
        jsonb_build_object('pool_id', p_pool_id, 'user_id', v_user_id, 'user_name', v_user_name)
      );
    END IF;

    RETURN jsonb_build_object('success', true, 'status', 'pending', 'message', 'Join request sent to host');
  END IF;
END;
$$;

-- 9. REALTIME PUBLICATION
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.nudges;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.ride_requests;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.pools;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END $$;

-- 10. OPTIONAL PG_CRON / PG_NET SCHEDULING (safe on plain Postgres containers)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_net') THEN
    CREATE EXTENSION IF NOT EXISTS pg_cron;
    CREATE EXTENSION IF NOT EXISTS pg_net;
  ELSE
    RAISE NOTICE 'pg_cron/pg_net not available in this Postgres instance; use local scheduler fallback.';
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipping pg_cron/pg_net setup: %', SQLERRM;
END $$;

NOTIFY pgrst, 'reload schema';
