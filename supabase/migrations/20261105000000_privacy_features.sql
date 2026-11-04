-- Migration: Privacy Enhancements
-- 1. Identity Masking (Branch / Batch / Privacy Mode)
-- 2. Progressive Identity Disclosure (Public search vs confirmed pool)
-- 3. Contact & Phone Shielding (Opt-in phone sharing)

-- 1. Alter public.profiles to add branch, batch, and privacy_mode
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS branch text,
  ADD COLUMN IF NOT EXISTS batch int,
  ADD COLUMN IF NOT EXISTS privacy_mode text NOT NULL DEFAULT 'cohort'
    CHECK (privacy_mode IN ('cohort', 'masked', 'full'));

-- 2. Alter public.profile_private to add share_phone
ALTER TABLE public.profile_private
  ADD COLUMN IF NOT EXISTS share_phone boolean NOT NULL DEFAULT false;

-- 3. Helper function to compute display name based on privacy settings
CREATE OR REPLACE FUNCTION public.format_display_name(
  p_full_name text,
  p_branch text,
  p_batch int,
  p_privacy_mode text
)
RETURNS text AS $$
DECLARE
  v_cohort text;
  v_first_name text;
  v_last_initial text;
  v_parts text[];
BEGIN
  -- Compute cohort label (e.g. "CSE '26" or "BMU Student")
  IF p_branch IS NOT NULL AND p_branch <> '' AND p_batch IS NOT NULL THEN
    v_cohort := p_branch || ' ''' || right(p_batch::text, 2);
  ELSIF p_branch IS NOT NULL AND p_branch <> '' THEN
    v_cohort := p_branch;
  ELSIF p_batch IS NOT NULL THEN
    v_cohort := 'Batch ''' || right(p_batch::text, 2);
  ELSE
    v_cohort := 'BMU Student';
  END IF;

  IF p_privacy_mode = 'cohort' THEN
    RETURN v_cohort;
  ELSIF p_privacy_mode = 'masked' THEN
    v_parts := string_to_array(trim(COALESCE(p_full_name, 'Student')), ' ');
    v_first_name := v_parts[1];
    IF array_length(v_parts, 1) > 1 AND length(v_parts[2]) > 0 THEN
      v_last_initial := left(v_parts[2], 1) || '.';
      RETURN v_first_name || ' ' || v_last_initial || ' (' || v_cohort || ')';
    ELSE
      RETURN v_first_name || ' (' || v_cohort || ')';
    END IF;
  ELSE
    -- 'full'
    RETURN COALESCE(NULLIF(p_full_name, ''), v_cohort);
  END IF;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- 4. Update search_pools RPC with privacy display name & avatar masking
CREATE OR REPLACE FUNCTION public.search_pools(
  p_origin_lat double precision,
  p_origin_lng double precision,
  p_dest_lat double precision,
  p_dest_lng double precision,
  p_window_start timestamptz,
  p_window_end timestamptz,
  p_seats_needed int DEFAULT 1,
  p_user_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  host_id uuid,
  host_name text,
  host_avatar_url text,
  host_rating_avg numeric,
  origin_name text,
  destination_name text,
  departs_at timestamptz,
  flexibility_minutes int,
  total_seats int,
  seats_taken int,
  seats_left int,
  status text,
  join_mode text,
  estimated_fare_per_person int,
  time_diff_minutes int,
  dest_distance_m int
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_origin_geog geography;
  v_dest_geog geography;
  v_origin_radius int := 2500;
  v_dest_radius int := 3000;
  v_corridor_radius int := 1500;
  v_results_count int;
  v_window_midpoint timestamptz;
BEGIN
  v_origin_geog := ST_SetSRID(ST_MakePoint(p_origin_lng, p_origin_lat), 4326)::geography;
  v_dest_geog := ST_SetSRID(ST_MakePoint(p_dest_lng, p_dest_lat), 4326)::geography;
  v_window_midpoint := p_window_start + ((p_window_end - p_window_start) / 2);

  SELECT COALESCE((value->>'origin_radius_m')::int, 2500) INTO v_origin_radius FROM public.app_config WHERE key = 'matching';
  SELECT COALESCE((value->>'dest_radius_m')::int, 3000) INTO v_dest_radius FROM public.app_config WHERE key = 'matching';
  SELECT COALESCE((value->>'corridor_radius_m')::int, 1500) INTO v_corridor_radius FROM public.app_config WHERE key = 'matching';

  RETURN QUERY
  WITH matched_pools AS (
    SELECT
      p.id,
      p.host_id,
      public.format_display_name(pr.full_name, pr.branch, pr.batch, pr.privacy_mode) AS host_name,
      CASE 
        WHEN pr.privacy_mode = 'cohort' THEN NULL
        ELSE pr.avatar_url
      END AS host_avatar_url,
      pr.rating_avg AS host_rating_avg,
      p.origin_name,
      p.destination_name,
      p.departs_at,
      p.flexibility_minutes,
      p.total_seats,
      p.seats_taken,
      (p.total_seats - p.seats_taken) AS seats_left,
      p.status,
      p.join_mode,
      ROUND(p.estimated_fare_min / GREATEST(p.seats_taken + p_seats_needed, 1))::int AS estimated_fare_per_person,
      ABS(EXTRACT(EPOCH FROM (p.departs_at - v_window_midpoint)) / 60)::int AS time_diff_minutes,
      ROUND(ST_Distance(p.destination_geog, v_dest_geog))::int AS dest_distance_m
    FROM public.pools p
    JOIN public.profiles pr ON pr.id = p.host_id
    WHERE p.status = 'open'
      AND (p.total_seats - p.seats_taken) >= p_seats_needed
      AND ST_DWithin(p.origin_geog, v_origin_geog, v_origin_radius)
      AND (
        ST_DWithin(p.destination_geog, v_dest_geog, v_dest_radius)
        OR (p.route_geog IS NOT NULL AND ST_DWithin(p.route_geog, v_dest_geog, v_corridor_radius))
      )
      AND (p.departs_at + (p.flexibility_minutes || ' minutes')::interval) >= p_window_start
      AND (p.departs_at - (p.flexibility_minutes || ' minutes')::interval) <= p_window_end
      AND (
        p_user_id IS NULL OR (
          NOT EXISTS (
            SELECT 1 FROM public.blocks b
            WHERE (b.blocker_id = p_user_id AND b.blocked_id = p.host_id)
               OR (b.blocker_id = p.host_id AND b.blocked_id = p_user_id)
          )
        )
      )
  )
  SELECT * FROM matched_pools
  ORDER BY time_diff_minutes ASC, dest_distance_m ASC;

  GET DIAGNOSTICS v_results_count = ROW_COUNT;
  BEGIN
    INSERT INTO public.demand_events (
      origin_name,
      origin_geog,
      destination_name,
      destination_geog,
      window_start,
      window_end,
      seats_requested,
      matched_pools_count
    ) VALUES (
      'Origin',
      v_origin_geog,
      'Destination',
      v_dest_geog,
      p_window_start,
      p_window_end,
      p_seats_needed,
      v_results_count
    );
  EXCEPTION WHEN OTHERS THEN
    -- Suppress logging errors to keep search resilient
  END;
END;
$$;

-- 5. Update get_pool_member_contacts RPC: Progressive Disclosure & Phone Shielding
CREATE OR REPLACE FUNCTION public.get_pool_member_contacts(
  p_pool_id uuid
)
RETURNS TABLE (
  user_id uuid,
  full_name text,
  role text,
  phone text,
  upi_id text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_viewer_id uuid := auth.uid();
  v_is_confirmed boolean;
BEGIN
  IF v_viewer_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Verify viewer is a confirmed member or host of the pool
  SELECT EXISTS (
    SELECT 1 FROM public.pool_members
    WHERE pool_id = p_pool_id AND user_id = v_viewer_id AND status = 'confirmed'
  ) INTO v_is_confirmed;

  IF NOT v_is_confirmed THEN
    RAISE EXCEPTION 'Access denied: You must be a confirmed member of this pool to view contacts.';
  END IF;

  RETURN QUERY
  SELECT
    pr.id AS user_id,
    CASE 
      WHEN pr.privacy_mode = 'cohort' THEN
        -- Confirmed co-riders see progressive masked handle (e.g. "Aarav S. (CSE '26)") for coordination trust
        public.format_display_name(pr.full_name, pr.branch, pr.batch, 'masked')
      ELSE
        pr.full_name
    END AS full_name,
    pm.role,
    CASE 
      WHEN pp.share_phone = true THEN pp.phone
      ELSE NULL
    END AS phone,
    pp.upi_id
  FROM public.pool_members pm
  JOIN public.profiles pr ON pr.id = pm.user_id
  LEFT JOIN public.profile_private pp ON pp.user_id = pm.user_id
  WHERE pm.pool_id = p_pool_id AND pm.status = 'confirmed';
END;
$$;

