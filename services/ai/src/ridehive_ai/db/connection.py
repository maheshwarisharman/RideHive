"""Database connection pool, runtime config loader, and run-key idempotency helpers."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

from ridehive_ai.config.settings import ConfigCache, EnvSettings, FareConfig, RuntimeConfig
from ridehive_ai.logging_config import get_logger

logger = get_logger(__name__)


class Database:
    """Thread-safe psycopg 3 connection pool wrapper."""

    def __init__(self, database_url: str, min_size: int = 1, max_size: int = 10) -> None:
        self.database_url = database_url
        self._pool: ConnectionPool[psycopg.Connection[dict[str, Any]]] | None = None
        self._min_size = min_size
        self._max_size = max_size

    def open(self) -> None:
        if self._pool is None:
            self._pool = ConnectionPool(
                conninfo=self.database_url,
                min_size=self._min_size,
                max_size=self._max_size,
                kwargs={"row_factory": dict_row},
                open=True,
            )

    def close(self) -> None:
        if self._pool is not None:
            self._pool.close()
            self._pool = None

    @contextmanager
    def connection(self) -> Iterator[psycopg.Connection[dict[str, Any]]]:
        if self._pool is not None:
            with self._pool.connection() as conn:
                yield conn
        else:
            with psycopg.connect(self.database_url, row_factory=dict_row) as conn:
                yield conn

    def check_health(self) -> bool:
        try:
            with self.connection() as conn:
                with conn.cursor() as cur:
                    cur.execute("SELECT 1 AS ok")
                    row = cur.fetchone()
                    return bool(row and row.get("ok") == 1)
        except Exception as exc:
            logger.error("db_healthcheck_failed", error=str(exc))
            return False


def load_runtime_config(db: Database, cache: ConfigCache, env: EnvSettings) -> RuntimeConfig:
    """Fetch ai_config + fare_config overrides from Postgres with TTL caching."""

    def _loader() -> dict[str, dict[str, Any]]:
        overrides: dict[str, dict[str, Any]] = {}
        try:
            with db.connection() as conn:
                with conn.cursor() as cur:
                    cur.execute("SELECT key, value FROM public.ai_config")
                    for row in cur.fetchall():
                        val = row["value"]
                        if isinstance(val, dict):
                            overrides[row["key"]] = val
                    cur.execute(
                        "SELECT base_paise, per_km_paise, per_minute_paise, minimum_paise, "
                        "is_placeholder, COALESCE(notes, '') AS notes "
                        "FROM public.fare_config WHERE name = 'default' LIMIT 1"
                    )
                    fare_row = cur.fetchone()
                    if fare_row:
                        overrides["fare"] = FareConfig(**fare_row).model_dump()
        except Exception as exc:
            logger.warning("config_db_load_failed_using_defaults", error=str(exc))
        if env.allow_fallback_proposals:
            overrides.setdefault("matching", {})["allow_fallback_proposals"] = True
        return overrides

    return cache.get(_loader)


def claim_run_key(
    conn: psycopg.Connection[dict[str, Any]],
    table: str,
    run_key: str,
    extra_cols: dict[str, Any] | None = None,
) -> str | None:
    """Idempotently insert a run_key row into matching_runs or forecast_runs.

    Returns the new run UUID string, or None if run_key already existed.
    """
    if table not in {"matching_runs", "forecast_runs"}:
        raise ValueError(f"Unsupported run table: {table}")

    cols = ["run_key"]
    vals: list[Any] = [run_key]
    placeholders = ["%s"]
    if extra_cols:
        for k, v in extra_cols.items():
            cols.append(k)
            vals.append(Jsonb(v) if isinstance(v, dict | list) else v)
            placeholders.append("%s")

    sql = (
        f"INSERT INTO public.{table} ({', '.join(cols)}) "
        f"VALUES ({', '.join(placeholders)}) "
        f"ON CONFLICT (run_key) DO NOTHING RETURNING id::text AS id"
    )
    with conn.cursor() as cur:
        cur.execute(sql, vals)
        row = cur.fetchone()
        return str(row["id"]) if row else None
