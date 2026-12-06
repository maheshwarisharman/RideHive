-- Queue a complete AI home-feed refresh from the authenticated app.
-- The service token remains in Postgres settings and never reaches the client.

CREATE TABLE IF NOT EXISTS public.ai_demo_refresh_runs (
  run_key text PRIMARY KEY,
  requested_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'completed', 'failed')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  result jsonb,
  error text
);

ALTER TABLE public.ai_demo_refresh_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_demo_refresh_runs FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.rpc_refresh_ai_demo()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_base_url text := current_setting('app.ai_service_url', true);
  v_token text := current_setting('app.ai_service_token', true);
  v_latest timestamptz;
  v_run_key text;
  v_retry_seconds integer;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF v_base_url IS NULL OR v_base_url = '' OR v_token IS NULL OR v_token = '' THEN
    RETURN jsonb_build_object(
      'queued', false,
      'message', 'AI service is not configured for on-demand refresh.'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    RETURN jsonb_build_object(
      'queued', false,
      'message', 'On-demand refresh is unavailable; background scheduling is not enabled.'
    );
  END IF;

  -- The refresh runs forecasts, pool generation, and nudge evaluation for all users.
  -- One global cooldown prevents repeated taps from queueing expensive overlapping runs.
  PERFORM pg_advisory_xact_lock(hashtext('ridehive-ai-demo-refresh'));
  SELECT requested_at INTO v_latest
  FROM public.ai_demo_refresh_runs
  ORDER BY requested_at DESC
  LIMIT 1;

  IF v_latest IS NOT NULL AND v_latest > now() - interval '10 minutes' THEN
    v_retry_seconds := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_latest + interval '10 minutes' - now())))::integer);
    RETURN jsonb_build_object(
      'queued', false,
      'retry_after_seconds', v_retry_seconds,
      'message', 'An AI refresh was just requested. Please wait a moment.'
    );
  END IF;

  v_run_key := 'demo-' || gen_random_uuid()::text;
  INSERT INTO public.ai_demo_refresh_runs (run_key, requested_by)
  VALUES (v_run_key, v_user_id);

  PERFORM net.http_post(
    url := rtrim(v_base_url, '/') || '/v1/jobs/demo/refresh',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_token
    ),
    body := jsonb_build_object('run_key', v_run_key)
  );

  RETURN jsonb_build_object('queued', true, 'run_key', v_run_key);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_get_ai_demo_refresh(p_run_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_run public.ai_demo_refresh_runs%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_run
  FROM public.ai_demo_refresh_runs
  WHERE run_key = p_run_key AND requested_by = v_user_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  RETURN jsonb_build_object(
    'status', v_run.status,
    'requested_at', v_run.requested_at,
    'finished_at', v_run.finished_at,
    'result', v_run.result,
    'error', v_run.error
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_refresh_ai_demo() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rpc_get_ai_demo_refresh(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_refresh_ai_demo() TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_get_ai_demo_refresh(text) TO authenticated;

NOTIFY pgrst, 'reload schema';
