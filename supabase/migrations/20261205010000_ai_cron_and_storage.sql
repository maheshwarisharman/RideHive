-- Migration: Private ML model storage bucket, least-privilege AI service role, and optional pg_cron jobs.

-- 1. Create private storage bucket for ML model artifacts if storage schema exists
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'storage' AND table_name = 'buckets') THEN
    INSERT INTO storage.buckets (id, name, public)
    VALUES ('ml-models', 'ml-models', false)
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

-- 2. Optional pg_cron schedules using pg_net (requires app.ai_service_url / app.ai_service_token DB settings)
CREATE OR REPLACE FUNCTION public.invoke_ai_service(p_path text, p_run_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_base_url text := current_setting('app.ai_service_url', true);
  v_token text := current_setting('app.ai_service_token', true);
BEGIN
  IF v_base_url IS NULL OR v_base_url = '' OR v_token IS NULL OR v_token = '' THEN
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    PERFORM net.http_post(
      url := rtrim(v_base_url, '/') || p_path,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || v_token
      ),
      body := jsonb_build_object('run_key', p_run_key)
    );
  END IF;
END;
$$;

-- Trigger incremental matching webhook on ride_requests insert when pg_net + URL are configured
CREATE OR REPLACE FUNCTION public.notify_ai_on_ride_request_insert()
RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'open' THEN
    PERFORM public.invoke_ai_service('/v1/match/request/' || NEW.id::text, 'req-' || NEW.id::text);
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Never block user request insertion if pg_net or AI service URL is unset
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_ride_requests_incremental_match ON public.ride_requests;
CREATE TRIGGER trg_ride_requests_incremental_match
  AFTER INSERT ON public.ride_requests
  FOR EACH ROW EXECUTE FUNCTION public.notify_ai_on_ride_request_insert();

-- Register pg_cron schedules if pg_cron is active
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('ai-matching-batch', '*/5 * * * *', $cron$SELECT public.invoke_ai_service('/v1/jobs/matching/run', 'cron-match-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDDHH24MI'));$cron$);
    PERFORM cron.schedule('ai-proactive-pools', '*/30 * * * *', $cron$SELECT public.invoke_ai_service('/v1/jobs/proactive/run', 'cron-proactive-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDDHH24MI'));$cron$);
    PERFORM cron.schedule('ai-nudges-eval', '*/10 * * * *', $cron$SELECT public.invoke_ai_service('/v1/jobs/nudges/evaluate', 'cron-nudge-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDDHH24MI'));$cron$);
    PERFORM cron.schedule('ai-forecast-refresh', '0 */3 * * *', $cron$SELECT public.invoke_ai_service('/v1/jobs/forecast/run', 'cron-forecast-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDDHH24'));$cron$);
    PERFORM cron.schedule('ai-aggregate-demand', '15 19 * * *', $cron$SELECT public.invoke_ai_service('/v1/jobs/aggregate-demand/run', 'cron-agg-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD'));$cron$);
    PERFORM cron.schedule('ai-forecast-accuracy', '30 19 * * *', $cron$SELECT public.invoke_ai_service('/v1/jobs/accuracy/run', 'cron-acc-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD'));$cron$);
    PERFORM cron.schedule('ai-weekly-retrain', '0 20 * * 0', $cron$SELECT public.invoke_ai_service('/v1/jobs/retrain/run', 'cron-retrain-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD'));$cron$);
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipping pg_cron job registration: %', SQLERRM;
END $$;
