-- Demo-only suggestion seeding.
-- The forecast worker often has nothing useful in the next two days, and the home
-- feed was then filled with whichever system pool departed soonest. This refresh
-- makes sure three joinable trips exist: the rider's own recent route, then the
-- campus trips people actually recognize (airport, Cyber Hub, HUDA metro, NDLS).

CREATE OR REPLACE FUNCTION public.demo_upsert_suggestion_pool(
  p_user_id uuid,
  p_origin_name text,
  p_origin_lng double precision,
  p_origin_lat double precision,
  p_destination_name text,
  p_dest_lng double precision,
  p_dest_lat double precision,
  p_departs_at timestamptz,
  p_hotspot_id uuid,
  p_direction text,
  p_women_only boolean
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_existing uuid;
  v_demo_id uuid;
  v_origin geography;
  v_dest geography;
  v_direction text;
  v_meters integer;
  v_duration integer;
  v_total integer;
  v_min integer;
  v_max integer;
BEGIN
  v_direction := CASE
    WHEN p_direction IN ('from_campus', 'to_campus', 'other') THEN p_direction
    ELSE 'other'
  END;
  v_origin := ST_SetSRID(ST_MakePoint(p_origin_lng, p_origin_lat), 4326)::geography;
  v_dest := ST_SetSRID(ST_MakePoint(p_dest_lng, p_dest_lat), 4326)::geography;

  IF EXISTS (
    SELECT 1
    FROM public.notification_prefs pref
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(pref.suppressed_routes, '[]'::jsonb)) route
    WHERE pref.user_id = p_user_id
      AND COALESCE(route->>'hotspot_id', '') = COALESCE(p_hotspot_id::text, '')
      AND COALESCE(route->>'direction', 'other') = v_direction
  ) THEN
    UPDATE public.pools
    SET status = 'expired', updated_at = now()
    WHERE note = 'demo-suggestion'
      AND origin_kind = 'system_suggested'
      AND seats_taken = 0
      AND status IN ('suggested', 'open')
      AND ST_DWithin(destination_geog, v_dest, 1500)
      AND COALESCE(direction, 'other') = v_direction;
    RETURN NULL;
  END IF;

  v_meters := GREATEST(0, ROUND(ST_Distance(v_origin, v_dest))::integer);
  v_duration := GREATEST(60, ROUND(v_meters / 8.5)::integer);
  v_total := GREATEST(8000, ROUND(5000 + (v_meters / 1000.0) * 1400)::integer);
  v_min := GREATEST(0, ROUND(v_total * 0.9)::integer);
  v_max := GREATEST(v_min, ROUND(v_total * 1.15)::integer);

  -- A pool already leaving near this time is enough. Don't stack a duplicate.
  SELECT id INTO v_existing
  FROM public.pools
  WHERE status IN ('suggested', 'open')
    AND seats_taken < total_seats
    AND departs_at BETWEEN GREATEST(now() - interval '15 minutes', p_departs_at - interval '6 hours')
                      AND p_departs_at + interval '6 hours'
    AND ST_DWithin(destination_geog, v_dest, 1500)
    AND COALESCE(direction, 'other') = v_direction
  LIMIT 1;

  IF v_existing IS NOT NULL THEN
    RETURN v_existing;
  END IF;

  SELECT id INTO v_demo_id
  FROM public.pools
  WHERE note = 'demo-suggestion'
    AND origin_kind = 'system_suggested'
    AND seats_taken = 0
    AND status IN ('suggested', 'expired')
    AND ST_DWithin(destination_geog, v_dest, 1500)
    AND COALESCE(direction, 'other') = v_direction
  ORDER BY departs_at DESC
  LIMIT 1;

  IF v_demo_id IS NOT NULL THEN
    UPDATE public.pools
    SET departs_at = p_departs_at,
        window_start = p_departs_at - interval '30 minutes',
        window_end = p_departs_at + interval '30 minutes',
        estimated_fare_min = v_min,
        estimated_fare_max = v_max,
        estimated_total_fare_paise = v_total,
        route_distance_m = v_meters,
        route_duration_s = v_duration,
        hotspot_id = COALESCE(p_hotspot_id, hotspot_id),
        status = 'suggested',
        updated_at = now()
    WHERE id = v_demo_id;
    RETURN v_demo_id;
  END IF;

  INSERT INTO public.pools (
    host_id, origin_name, origin_geog, destination_name, destination_geog,
    departs_at, flexibility_minutes, total_seats, seats_taken, join_mode,
    status, origin_kind, women_only, window_start, window_end,
    estimated_fare_min, estimated_fare_max, estimated_total_fare_paise,
    hotspot_id, direction, route_distance_m, route_duration_s, note
  ) VALUES (
    NULL, p_origin_name, v_origin, p_destination_name, v_dest,
    p_departs_at, 30, 4, 0, 'instant',
    'suggested', 'system_suggested', COALESCE(p_women_only, false),
    p_departs_at - interval '30 minutes',
    p_departs_at + interval '30 minutes',
    v_min, v_max, v_total,
    p_hotspot_id, v_direction, v_meters, v_duration, 'demo-suggestion'
  ) RETURNING id INTO v_demo_id;

  RETURN v_demo_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.demo_refresh_suggestion_pools(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_campus_name text;
  v_campus_geog geography;
  v_local timestamp;
  v_base timestamptz;
  v_request public.ride_requests%ROWTYPE;
  v_eligible boolean := false;
  v_personal_geog geography;
  v_personal_direction text;
  v_depart timestamptz;
  v_direction text;
  v_hotspot uuid;
  v_count integer := 0;
  v_slot_index integer := 0;
  v_pattern text;
  v_loc_id uuid;
  v_loc_name text;
  v_loc_point geography;
BEGIN
  SELECT name, point
  INTO v_campus_name, v_campus_geog
  FROM public.locations
  WHERE is_campus
  ORDER BY name
  LIMIT 1;

  IF NOT FOUND THEN
    v_campus_name := 'BML Munjal University Main Gate';
    v_campus_geog := ST_SetSRID(ST_MakePoint(76.81395, 28.24765), 4326)::geography;
  END IF;

  v_local := now() AT TIME ZONE 'Asia/Kolkata';
  IF v_local::time < time '16:00' THEN
    v_base := (date_trunc('day', v_local) + time '18:00') AT TIME ZONE 'Asia/Kolkata';
  ELSIF v_local::time < time '19:30' THEN
    v_base := (date_trunc('day', v_local) + time '20:00') AT TIME ZONE 'Asia/Kolkata';
  ELSE
    v_base := (date_trunc('day', v_local) + interval '1 day' + time '08:30') AT TIME ZONE 'Asia/Kolkata';
  END IF;

  SELECT COALESCE(women_only_eligible, false)
  INTO v_eligible
  FROM public.profiles
  WHERE id = p_user_id;
  IF NOT FOUND THEN
    v_eligible := false;
  END IF;

  SELECT *
  INTO v_request
  FROM public.ride_requests
  WHERE user_id = p_user_id
    AND created_at >= now() - interval '90 days'
    AND status IN ('open', 'proposed', 'matched', 'cancelled')
    AND (NOT women_only_required OR v_eligible)
  ORDER BY CASE WHEN status IN ('open', 'proposed') THEN 0 ELSE 1 END, created_at DESC
  LIMIT 1;

  IF FOUND THEN
    v_personal_geog := v_request.destination_geog;
    v_depart := v_request.preferred_departure;
    IF v_depart IS NULL
      OR v_depart < now() + interval '45 minutes'
      OR v_depart > now() + interval '40 hours' THEN
      v_depart := v_base;
    END IF;

    v_direction := v_request.direction;
    IF v_direction IS NULL OR v_direction NOT IN ('from_campus', 'to_campus', 'other') THEN
      IF ST_DWithin(v_request.origin_geog, v_campus_geog, 2000) THEN
        v_direction := 'from_campus';
      ELSIF ST_DWithin(v_request.destination_geog, v_campus_geog, 2000) THEN
        v_direction := 'to_campus';
      ELSE
        v_direction := 'other';
      END IF;
    END IF;

    v_hotspot := COALESCE(
      v_request.hotspot_id,
      public.snap_to_hotspot(v_request.destination_latitude, v_request.destination_longitude)
    );

    IF public.demo_upsert_suggestion_pool(
      p_user_id,
      v_request.origin_name,
      v_request.origin_longitude,
      v_request.origin_latitude,
      v_request.destination_name,
      v_request.destination_longitude,
      v_request.destination_latitude,
      v_depart,
      v_hotspot,
      v_direction,
      v_request.women_only_required
    ) IS NOT NULL THEN
      v_count := 1;
      v_personal_direction := v_direction;
    END IF;
  END IF;

  FOREACH v_pattern IN ARRAY ARRAY[
    '%Terminal 3%',
    '%Cyber Hub%',
    '%HUDA City Centre%',
    '%New Delhi Railway%'
  ]
  LOOP
    EXIT WHEN v_count >= 3;

    SELECT id, name, point
    INTO v_loc_id, v_loc_name, v_loc_point
    FROM public.locations
    WHERE is_campus = false
      AND name ILIKE v_pattern
    ORDER BY length(name)
    LIMIT 1;

    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    IF v_personal_geog IS NOT NULL
      AND COALESCE(v_personal_direction, 'from_campus') IS DISTINCT FROM 'to_campus'
      AND ST_DWithin(v_loc_point, v_personal_geog, 2000) THEN
      CONTINUE;
    END IF;

    IF public.demo_upsert_suggestion_pool(
      p_user_id,
      v_campus_name,
      ST_X(v_campus_geog::geometry),
      ST_Y(v_campus_geog::geometry),
      v_loc_name,
      ST_X(v_loc_point::geometry),
      ST_Y(v_loc_point::geometry),
      v_base + (v_slot_index * interval '40 minutes'),
      v_loc_id,
      'from_campus',
      false
    ) IS NOT NULL THEN
      v_count := v_count + 1;
      v_slot_index := v_slot_index + 1;
    END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_refresh_ai_demo()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, ml, extensions
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_request public.ride_requests%ROWTYPE;
  v_pool public.pools%ROWTYPE;
  v_request_id uuid;
  v_pool_id uuid;
  v_nudge_id uuid;
  v_expected_requests double precision := 0;
  v_group_size integer;
  v_total_fare_paise integer;
  v_solo_share numeric;
  v_group_share numeric;
  v_saving numeric;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('ridehive-ai-demo-refresh:' || v_user_id::text));

  PERFORM public.demo_refresh_suggestion_pools(v_user_id);

  -- Pair a rider's recent route with a suggestion in the same direction
  -- and within 5 km. Departure time, exact hotspot, and distance rank the fit.
  SELECT rr.id, p.id
  INTO v_request_id, v_pool_id
  FROM public.ride_requests rr
  JOIN public.pools p
    ON p.direction = rr.direction
   AND ST_DWithin(p.destination_geog, rr.destination_geog, 5000)
  LEFT JOIN public.notification_prefs pref ON pref.user_id = rr.user_id
  WHERE rr.user_id = v_user_id
    AND rr.created_at >= now() - interval '90 days'
    AND rr.status IN ('open', 'proposed', 'matched', 'cancelled')
    AND p.origin_kind IN ('system_suggested', 'system_matched')
    AND p.status IN ('suggested', 'open')
    AND p.departs_at BETWEEN now() - interval '15 minutes' AND now() + interval '48 hours'
    AND p.seats_taken < p.total_seats
    AND COALESCE(pref.nudge_join_suggested, true)
    AND (NOT p.women_only OR EXISTS (
      SELECT 1 FROM public.profiles profile
      WHERE profile.id = v_user_id AND profile.women_only_eligible
    ))
    AND NOT EXISTS (
      SELECT 1 FROM public.pool_members member
      WHERE member.pool_id = p.id
        AND member.user_id = v_user_id
        AND member.status IN ('invited', 'pending', 'confirmed', 'joined')
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.notification_prefs suppressed_pref
      CROSS JOIN LATERAL jsonb_array_elements(suppressed_pref.suppressed_routes) route
      WHERE suppressed_pref.user_id = v_user_id
        AND COALESCE(route->>'hotspot_id', '') = COALESCE(p.hotspot_id::text, '')
        AND COALESCE(route->>'direction', 'other') = COALESCE(p.direction, 'other')
    )
  ORDER BY
    (rr.hotspot_id IS DISTINCT FROM p.hotspot_id),
    ST_Distance(p.destination_geog, rr.destination_geog),
    abs(EXTRACT(EPOCH FROM (p.departs_at - rr.preferred_departure))),
    rr.created_at DESC
  LIMIT 1;

  IF v_pool_id IS NULL THEN
    RETURN jsonb_build_object(
      'refreshed', true,
      'nudge_created', false,
      'nudge_available', false,
      'message', 'Suggestions refreshed with popular campus routes.'
    );
  END IF;

  SELECT * INTO v_request FROM public.ride_requests WHERE id = v_request_id;
  SELECT * INTO v_pool FROM public.pools WHERE id = v_pool_id;

  SELECT COALESCE(MAX(forecast.expected_requests), 0)
  INTO v_expected_requests
  FROM ml.demand_forecasts forecast
  WHERE forecast.hotspot_id = v_pool.hotspot_id
    AND forecast.direction = v_pool.direction
    AND forecast.bucket_start BETWEEN
      COALESCE(v_pool.window_start, v_pool.departs_at) - interval '30 minutes'
      AND COALESCE(v_pool.window_end, v_pool.departs_at) + interval '30 minutes';

  -- The projected group size is explicitly an estimate. Only create a cost
  -- nudge when the forecast supports at least one other rider.
  v_group_size := LEAST(
    v_pool.total_seats,
    GREATEST(v_pool.seats_taken + 1, v_pool.seats_taken + 1 + CEIL(v_expected_requests)::integer)
  );
  IF v_group_size <= v_pool.seats_taken + 1 THEN
    RETURN jsonb_build_object(
      'refreshed', true,
      'nudge_created', false,
      'nudge_available', false,
      'pool_id', v_pool.id,
      'message', 'Suggestions refreshed for your routes.'
    );
  END IF;

  SELECT id INTO v_nudge_id
  FROM public.nudges
  WHERE user_id = v_user_id
    AND pool_id = v_pool.id
    AND type = 'join_suggested_pool'
    AND status IN ('created', 'sent', 'opened')
    AND expires_at > now()
  ORDER BY created_at DESC
  LIMIT 1;

  IF v_nudge_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'refreshed', true,
      'nudge_created', false,
      'nudge_available', true,
      'pool_id', v_pool.id,
      'message', 'Suggestions refreshed; your route nudge is ready.'
    );
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.nudges
    WHERE user_id = v_user_id
      AND pool_id = v_pool.id
      AND type = 'join_suggested_pool'
      AND created_at > now() - interval '12 hours'
  ) THEN
    RETURN jsonb_build_object(
      'refreshed', true,
      'nudge_created', false,
      'nudge_available', false,
      'pool_id', v_pool.id,
      'message', 'Suggestions refreshed; this route was already nudged recently.'
    );
  END IF;

  v_total_fare_paise := COALESCE(v_pool.estimated_total_fare_paise, v_pool.estimated_fare_min);
  v_solo_share := ROUND(v_total_fare_paise / 100.0);
  v_group_share := ROUND(v_total_fare_paise::numeric / v_group_size / 100.0);
  v_saving := GREATEST(0, v_solo_share - v_group_share);

  INSERT INTO public.nudges (
    user_id, type, status, payload, pool_id, request_id, hotspot_id, direction,
    dedupe_key, expires_at, algo_version
  ) VALUES (
    v_user_id,
    'join_suggested_pool',
    'created',
    jsonb_build_object(
      'type', 'join_suggested_pool',
      'from', jsonb_build_object(
        'pool_id', NULL,
        'departure_at', v_request.preferred_departure,
        'group_size', 1,
        'share_inr', v_solo_share
      ),
      'to', jsonb_build_object(
        'pool_id', v_pool.id,
        'departure_at', v_pool.departs_at,
        'group_size', v_group_size,
        'share_inr', v_group_share
      ),
      'destination_name', v_pool.destination_name,
      'shift_minutes', 0,
      'saving_inr', v_saving,
      'saving_pct', CASE WHEN v_solo_share > 0 THEN ROUND(v_saving * 100 / v_solo_share, 1) ELSE 0 END,
      'detour_minutes', 0,
      'estimate', true,
      'algo_version', 'supabase-forecast-demo-v1'
    ),
    v_pool.id,
    v_request.id,
    v_pool.hotspot_id,
    v_pool.direction,
    'supabase-demo:' || v_pool.id::text,
    LEAST(v_pool.departs_at, now() + interval '6 hours'),
    'supabase-forecast-demo-v1'
  ) RETURNING id INTO v_nudge_id;

  RETURN jsonb_build_object(
    'refreshed', true,
    'nudge_created', true,
    'nudge_available', true,
    'pool_id', v_pool.id,
    'message', 'Suggestions refreshed and a forecast-backed route nudge is ready.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.demo_upsert_suggestion_pool(
  uuid, text, double precision, double precision, text, double precision, double precision, timestamptz, uuid, text, boolean
) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.demo_refresh_suggestion_pools(uuid) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.rpc_refresh_ai_demo() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_refresh_ai_demo() TO authenticated;

NOTIFY pgrst, 'reload schema';
