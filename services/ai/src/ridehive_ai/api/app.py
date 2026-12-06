"""FastAPI service exposing health, readiness, job triggers, and active model status."""

from __future__ import annotations

import secrets
import time
from collections import defaultdict
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, Request, status
from pydantic import BaseModel, Field
from psycopg.types.json import Jsonb

from ridehive_ai.config.settings import ConfigCache, EnvSettings
from ridehive_ai.db.connection import Database
from ridehive_ai.forecasting.registry import ModelRegistry
from ridehive_ai.forecasting.serve import (
    run_accuracy_job,
    run_aggregate_demand_job,
    run_forecast_job,
    train_and_maybe_promote,
)
from ridehive_ai.jobs.proactive import run_proactive_job
from ridehive_ai.logging_config import configure_logging, get_logger
from ridehive_ai.matching.proposals import run_batch_matching, run_incremental_match
from ridehive_ai.nudges.delivery import run_nudge_evaluation_job
from ridehive_ai.routing.provider import OSRMRoutingProvider

logger = get_logger(__name__)


class JobRunRequest(BaseModel):
    run_key: str = Field(min_length=1, max_length=128)


class RateLimiter:
    """Simple sliding-window in-memory rate limiter per client IP."""

    def __init__(self, max_per_minute: int) -> None:
        self.max_per_minute = max(1, max_per_minute)
        self._hits: dict[str, list[float]] = defaultdict(list)

    def check(self, key: str) -> bool:
        now = time.monotonic()
        cutoff = now - 60.0
        timestamps = [t for t in self._hits[key] if t > cutoff]
        if len(timestamps) >= self.max_per_minute:
            self._hits[key] = timestamps
            return False
        timestamps.append(now)
        self._hits[key] = timestamps
        return True


def create_app(
    env: EnvSettings | None = None,
    db: Database | None = None,
) -> FastAPI:
    settings = env or EnvSettings()
    configure_logging(settings.log_level)
    database = db or Database(settings.database_url)
    cfg_cache = ConfigCache(ttl_seconds=settings.config_cache_ttl_seconds)
    limiter = RateLimiter(settings.rate_limit_per_minute)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> Any:
        if db is None:
            database.open()
        yield
        if db is None:
            database.close()

    app = FastAPI(title="RideHive AI Service", version="0.1.0", lifespan=lifespan)

    def require_token_and_rate_limit(
        request: Request,
        authorization: str | None = Header(default=None),
    ) -> None:
        client_ip = request.client.host if request.client else "unknown"
        if not limiter.check(client_ip):
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Rate limit exceeded",
            )
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Missing bearer service token",
            )
        token = authorization.removeprefix("Bearer ").strip()
        if not secrets.compare_digest(token, settings.ai_service_token):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Invalid service token",
            )

    @app.get("/healthz")
    def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/readyz")
    def readyz() -> dict[str, Any]:
        db_ok = database.check_health()
        routing = OSRMRoutingProvider(settings.osrm_base_url)
        osrm_ok = routing.check_health()
        active = ModelRegistry(database, settings).load_active_model() if db_ok else None
        ready = db_ok and (osrm_ok or settings.allow_fallback_proposals)
        payload = {
            "ready": ready,
            "db": db_ok,
            "osrm": osrm_ok,
            "active_model": active[0]["id"] if active else None,
        }
        if not db_ok:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=payload)
        return payload

    @app.post("/v1/jobs/forecast/run", dependencies=[Depends(require_token_and_rate_limit)])
    def trigger_forecast(body: JobRunRequest) -> dict[str, Any]:
        return run_forecast_job(database, settings, cfg_cache, run_key=body.run_key)

    @app.post("/v1/jobs/proactive/run", dependencies=[Depends(require_token_and_rate_limit)])
    def trigger_proactive(_: JobRunRequest) -> dict[str, Any]:
        return run_proactive_job(database, settings, cfg_cache)

    @app.post("/v1/jobs/matching/run", dependencies=[Depends(require_token_and_rate_limit)])
    def trigger_matching(body: JobRunRequest) -> dict[str, Any]:
        return run_batch_matching(database, settings, cfg_cache, run_key=body.run_key)

    @app.post(
        "/v1/match/request/{request_id}", dependencies=[Depends(require_token_and_rate_limit)]
    )
    def trigger_incremental_match(request_id: str, body: JobRunRequest) -> dict[str, Any]:
        return run_incremental_match(
            database, settings, cfg_cache, request_id=request_id, run_key=body.run_key
        )

    @app.post("/v1/jobs/nudges/evaluate", dependencies=[Depends(require_token_and_rate_limit)])
    def trigger_nudges(_: JobRunRequest) -> dict[str, Any]:
        return run_nudge_evaluation_job(database, settings, cfg_cache)

    @app.post("/v1/jobs/demo/refresh", dependencies=[Depends(require_token_and_rate_limit)])
    def trigger_demo_refresh(body: JobRunRequest) -> dict[str, Any]:
        """Run the demo-facing AI pipeline in dependency order and record its result."""
        try:
            forecast = run_forecast_job(
                database, settings, cfg_cache, run_key=f"{body.run_key}-forecast"
            )
            proactive = run_proactive_job(database, settings, cfg_cache)
            nudges = run_nudge_evaluation_job(database, settings, cfg_cache)
            result = {"forecast": forecast, "suggestions": proactive, "nudges": nudges}
            run_status = "completed"
            error = None
        except Exception as exc:
            result = None
            run_status = "failed"
            error = str(exc)[:500]
            logger.exception("demo_ai_refresh_failed", run_key=body.run_key)

        with database.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE public.ai_demo_refresh_runs
                    SET status = %s, result = %s, error = %s, finished_at = now()
                    WHERE run_key = %s
                    """,
                    (run_status, Jsonb(result) if result is not None else None, error, body.run_key),
                )
            conn.commit()
        return {"status": run_status, "result": result, "error": error}

    @app.post(
        "/v1/jobs/aggregate-demand/run", dependencies=[Depends(require_token_and_rate_limit)]
    )
    def trigger_aggregate_demand(_: JobRunRequest) -> dict[str, Any]:
        return run_aggregate_demand_job(database)

    @app.post("/v1/jobs/retrain/run", dependencies=[Depends(require_token_and_rate_limit)])
    def trigger_retrain(_: JobRunRequest) -> dict[str, Any]:
        return train_and_maybe_promote(database, settings, cfg_cache, auto_promote=True)

    @app.post("/v1/jobs/accuracy/run", dependencies=[Depends(require_token_and_rate_limit)])
    def trigger_accuracy(_: JobRunRequest) -> dict[str, Any]:
        return run_accuracy_job(database, settings, cfg_cache)

    @app.get("/v1/models/active", dependencies=[Depends(require_token_and_rate_limit)])
    def get_active_model() -> dict[str, Any]:
        active = ModelRegistry(database, settings).load_active_model()
        if active is None:
            return {"active": None, "data_source": "baseline_fallback"}
        meta, _ = active
        dc = meta.get("data_composition") or {}
        return {
            "active": {
                "id": meta["id"],
                "algorithm": meta["algorithm"],
                "promoted_at": meta.get("promoted_at"),
                "metrics": meta.get("metrics"),
                "data_source": dc.get("data_source", "synthetic"),
                "artifact_sha256": meta.get("artifact_sha256"),
            }
        }

    return app
