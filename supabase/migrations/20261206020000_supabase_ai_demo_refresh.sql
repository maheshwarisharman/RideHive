-- Keep the demo refresh inside the existing Supabase project. The refresh
-- ranks route requests against forecast pools and creates an in-app nudge;
-- it does not require an external Python worker or service URL.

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

  -- Pair a rider's recent route with a forecast pool in the same direction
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
      'message', 'Suggestions refreshed; no close route match needs a nudge right now.'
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
      'message', 'Suggestions refreshed; the demand forecast does not support a cost-saving nudge yet.'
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

REVOKE ALL ON FUNCTION public.rpc_refresh_ai_demo() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_refresh_ai_demo() TO authenticated;

NOTIFY pgrst, 'reload schema';
