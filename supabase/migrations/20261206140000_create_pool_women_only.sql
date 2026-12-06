-- Let a host mark a new pool women-only at creation time.
-- The existing member trigger still rejects ineligible riders, including the host.

DROP FUNCTION IF EXISTS public.create_pool(
  text,
  double precision,
  double precision,
  text,
  double precision,
  double precision,
  text,
  timestamptz,
  integer,
  integer,
  text,
  text,
  integer,
  integer,
  text,
  integer,
  integer
);

CREATE OR REPLACE FUNCTION public.create_pool(
  p_origin_name text,
  p_origin_lat double precision,
  p_origin_lng double precision,
  p_destination_name text,
  p_dest_lat double precision,
  p_dest_lng double precision,
  p_destination_place_id text,
  p_departs_at timestamptz,
  p_flexibility_minutes int,
  p_total_seats int,
  p_join_mode text,
  p_note text,
  p_estimated_fare_min int,
  p_estimated_fare_max int,
  p_route_polyline text DEFAULT NULL,
  p_route_distance_m int DEFAULT NULL,
  p_route_duration_s int DEFAULT NULL,
  p_women_only boolean DEFAULT false
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_pool_id uuid;
  v_origin_geog geography;
  v_dest_geog geography;
  v_conflict_count int;
  v_alert record;
  v_eligible boolean;
  v_women_only boolean := COALESCE(p_women_only, false);
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF v_women_only THEN
    SELECT women_only_eligible INTO v_eligible
    FROM public.profiles
    WHERE id = v_user_id;

    IF v_eligible IS NOT TRUE THEN
      RAISE EXCEPTION 'Only riders who opted in can host a women-only pool';
    END IF;
  END IF;

  SELECT COUNT(*) INTO v_conflict_count
  FROM public.pool_members pm
  JOIN public.pools p ON p.id = pm.pool_id
  WHERE pm.user_id = v_user_id
    AND pm.status = 'confirmed'
    AND p.status IN ('open', 'closed', 'booked')
    AND ABS(EXTRACT(EPOCH FROM (p.departs_at - p_departs_at))) < 3600;

  IF v_conflict_count > 0 THEN
    RAISE EXCEPTION 'You are already in a pool departing within 60 minutes of this time.';
  END IF;

  v_origin_geog := ST_SetSRID(ST_MakePoint(p_origin_lng, p_origin_lat), 4326)::geography;
  v_dest_geog := ST_SetSRID(ST_MakePoint(p_dest_lng, p_dest_lat), 4326)::geography;

  INSERT INTO public.pools (
    host_id,
    origin_name,
    origin_geog,
    destination_name,
    destination_geog,
    destination_place_id,
    route_polyline,
    route_distance_m,
    route_duration_s,
    departs_at,
    flexibility_minutes,
    total_seats,
    seats_taken,
    join_mode,
    status,
    note,
    estimated_fare_min,
    estimated_fare_max,
    women_only
  ) VALUES (
    v_user_id,
    p_origin_name,
    v_origin_geog,
    p_destination_name,
    v_dest_geog,
    p_destination_place_id,
    p_route_polyline,
    p_route_distance_m,
    p_route_duration_s,
    p_departs_at,
    p_flexibility_minutes,
    p_total_seats,
    1,
    p_join_mode,
    'open',
    p_note,
    p_estimated_fare_min,
    p_estimated_fare_max,
    v_women_only
  )
  RETURNING id INTO v_pool_id;

  INSERT INTO public.pool_members (
    pool_id,
    user_id,
    role,
    status
  ) VALUES (
    v_pool_id,
    v_user_id,
    'host',
    'confirmed'
  );

  INSERT INTO public.pool_messages (
    pool_id,
    sender_id,
    body,
    kind
  ) VALUES (
    v_pool_id,
    NULL,
    CASE
      WHEN v_women_only THEN 'Pool created by host. This pool is women-only.'
      ELSE 'Pool created by host.'
    END,
    'system'
  );

  FOR v_alert IN
    SELECT ra.user_id, ra.id AS alert_id
    FROM public.ride_alerts ra
    WHERE ra.active = true
      AND ra.user_id <> v_user_id
      AND ST_DWithin(ra.origin_geog, v_origin_geog, 1500)
      AND ST_DWithin(ra.destination_geog, v_dest_geog, 1500)
      AND p_departs_at >= ra.window_start
      AND p_departs_at <= ra.window_end
  LOOP
    INSERT INTO public.notifications (
      user_id,
      type,
      payload
    ) VALUES (
      v_alert.user_id,
      'alert_match',
      jsonb_build_object(
        'pool_id', v_pool_id,
        'destination_name', p_destination_name,
        'departs_at', p_departs_at,
        'seats_left', p_total_seats - 1
      )
    );
  END LOOP;

  RETURN v_pool_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_pool(
  text,
  double precision,
  double precision,
  text,
  double precision,
  double precision,
  text,
  timestamptz,
  integer,
  integer,
  text,
  text,
  integer,
  integer,
  text,
  integer,
  integer,
  boolean
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.create_pool(
  text,
  double precision,
  double precision,
  text,
  double precision,
  double precision,
  text,
  timestamptz,
  integer,
  integer,
  text,
  text,
  integer,
  integer,
  text,
  integer,
  integer,
  boolean
) TO authenticated, service_role;
