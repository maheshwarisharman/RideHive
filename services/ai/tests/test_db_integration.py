"""Live PostgreSQL + PostGIS integration tests for migrations, RLS, constraints, and RPCs.

Set TEST_DATABASE_URL (or start local PostGIS container on port 55432) to execute.
"""

from __future__ import annotations

import os
import socket
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path

import psycopg
import pytest
from psycopg.errors import ExclusionViolation, InsufficientPrivilege, RaiseException
from psycopg.rows import dict_row

from ridehive_ai.config.settings import ConfigCache, EnvSettings
from ridehive_ai.db.connection import Database
from ridehive_ai.matching.proposals import run_batch_matching
from ridehive_ai.routing.provider import HaversineRoutingProvider

REPO_ROOT = Path(__file__).resolve().parents[3]
MIGRATIONS_DIR = REPO_ROOT / "supabase" / "migrations"
SEED_MAIN = REPO_ROOT / "supabase" / "seed.sql"
SEED_AI = REPO_ROOT / "supabase" / "seed_ai.sql"


def _resolve_test_db_url() -> str | None:
    if env_url := os.environ.get("TEST_DATABASE_URL"):
        return env_url
    candidates = (
        ("127.0.0.1", 55432, "postgresql://postgres:postgres@127.0.0.1:55432/ridehive"),
        ("127.0.0.1", 54329, "postgresql://postgres:postgres@127.0.0.1:54329/ridehive_test"),
    )
    for host, port, url in candidates:
        try:
            with socket.create_connection((host, port), timeout=0.5):
                return url
        except OSError:
            continue
    return None


TEST_DB_URL = _resolve_test_db_url()

SUPABASE_SHIM_SQL = """
DROP SCHEMA IF EXISTS ml CASCADE;
DROP SCHEMA IF EXISTS auth CASCADE;
DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE SCHEMA auth;

GRANT ALL ON SCHEMA public TO postgres;
GRANT USAGE ON SCHEMA public TO PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;

CREATE TABLE auth.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION auth.role()
RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), current_user);
$$;

CREATE OR REPLACE FUNCTION auth.jwt()
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  SELECT '{}'::jsonb;
$$;
"""


@pytest.fixture(scope="module")
def migrated_db() -> str:
    if TEST_DB_URL is None:
        pytest.skip("TEST_DATABASE_URL not configured and port 55432 unreachable")

    with psycopg.connect(TEST_DB_URL, autocommit=True) as conn:
        with conn.cursor() as cur:
            cur.execute(SUPABASE_SHIM_SQL)
            for sql_file in sorted(MIGRATIONS_DIR.glob("*.sql")):
                cur.execute(sql_file.read_text(encoding="utf-8"))
            if SEED_MAIN.exists():
                cur.execute(SEED_MAIN.read_text(encoding="utf-8"))
            if SEED_AI.exists():
                cur.execute(SEED_AI.read_text(encoding="utf-8"))
            cur.execute(
                "GRANT SELECT, INSERT, UPDATE, DELETE "
                "ON ALL TABLES IN SCHEMA public TO authenticated;"
            )
            cur.execute("GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;")
            cur.execute("GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated;")
    return TEST_DB_URL


def _create_user(
    conn: psycopg.Connection[dict[str, object]],
    email_prefix: str,
    women_eligible: bool = False,
) -> str:
    uid = str(uuid.uuid4())
    email = f"{email_prefix}.{uid[:8]}@bmu.edu.in"
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO auth.users (id, email, raw_user_meta_data) "
            "VALUES (%s::uuid, %s, %s::jsonb)",
            (uid, email, '{"full_name": "Test Student"}'),
        )
        cur.execute(
            "UPDATE public.profiles SET women_only_eligible = %s WHERE id = %s::uuid",
            (women_eligible, uid),
        )
    return uid


def test_rls_isolation_and_ml_schema_lockdown(migrated_db: str) -> None:
    with psycopg.connect(migrated_db, row_factory=dict_row) as conn:
        user_a = _create_user(conn, "alice", women_eligible=True)
        user_b = _create_user(conn, "bob", women_eligible=False)
        departs = datetime.now(UTC) + timedelta(hours=4)

        with conn.cursor() as cur:
            cur.execute(
                "SELECT set_config('request.jwt.claim.sub', %s, true)",
                (user_a,),
            )
            cur.execute(
                "SELECT public.rpc_create_ride_request("
                "'BMU Gate', 28.24765, 76.81395, 'HUDA Metro', 28.45927, 77.07268, "
                "%s, 15, 1, false)",
                (departs,),
            )
        conn.commit()

        # User B cannot read User A's ride_requests; pools/pool_members avoid RLS recursion
        with conn.cursor() as cur:
            cur.execute("SET LOCAL ROLE authenticated")
            cur.execute("SELECT set_config('request.jwt.claim.sub', %s, true)", (user_b,))
            cur.execute("SELECT count(*) AS cnt FROM public.ride_requests")
            row = cur.fetchone()
            assert row is not None and row["cnt"] == 0

            # Verify home/pool queries do NOT trigger RLS infinite recursion (42P17)
            cur.execute("SELECT id, status, origin_kind, women_only FROM public.pools LIMIT 5")
            cur.fetchall()
            cur.execute(
                "SELECT p.id, pm.user_id FROM public.pools p "
                "LEFT JOIN public.pool_members pm ON pm.pool_id = p.id LIMIT 5"
            )
            cur.fetchall()
            cur.execute("SELECT id, name, verified FROM public.locations LIMIT 5")
            cur.fetchall()

            # authenticated cannot read ml.* tables
            with pytest.raises(InsufficientPrivilege):
                cur.execute("SELECT count(*) FROM ml.demand_observations")
        conn.rollback()

        # anon also cannot read ml.* tables
        with conn.cursor() as cur:
            cur.execute("SET LOCAL ROLE anon")
            with pytest.raises(InsufficientPrivilege):
                cur.execute("SELECT count(*) FROM ml.model_versions")
        conn.rollback()


def test_women_only_three_layer_and_overlap_constraint(migrated_db: str) -> None:
    with psycopg.connect(migrated_db, row_factory=dict_row) as conn:
        host = _create_user(conn, "host_w", women_eligible=True)
        male_user = _create_user(conn, "male_u", women_eligible=False)
        female_user = _create_user(conn, "female_u", women_eligible=True)
        departs = datetime.now(UTC) + timedelta(hours=6)

        pool_id = str(uuid.uuid4())
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO public.pools (
                  id, host_id, origin_name, origin_geog, destination_name, destination_geog,
                  departs_at, window_start, window_end, total_seats, seats_taken, status,
                  women_only, estimated_fare_min, estimated_fare_max
                ) VALUES (
                  %s::uuid, %s::uuid, 'BMU', ST_GeogFromText('SRID=4326;POINT(76.81395 28.24765)'),
                  'HUDA', ST_GeogFromText('SRID=4326;POINT(77.07268 28.45927)'),
                  %s, %s, %s, 4, 1, 'open', true, 50000, 60000
                )
                """,
                (
                    pool_id,
                    host,
                    departs,
                    departs - timedelta(minutes=15),
                    departs + timedelta(minutes=15),
                ),
            )
            cur.execute(
                "INSERT INTO public.pool_members (pool_id, user_id, role, status) "
                "VALUES (%s::uuid, %s::uuid, 'host', 'joined')",
                (pool_id, host),
            )
        conn.commit()

        # Direct DB trigger blocks ineligible user from women_only pool
        with conn.cursor() as cur:
            with pytest.raises(RaiseException, match="Women-only"):
                cur.execute(
                    "INSERT INTO public.pool_members (pool_id, user_id, role, status) "
                    "VALUES (%s::uuid, %s::uuid, 'member', 'joined')",
                    (pool_id, male_user),
                )
        conn.rollback()

        # Overlapping pool trigger & exclusion constraint blocks female_user in 2 overlapping pools
        pool_2 = str(uuid.uuid4())
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO public.pools (
                  id, host_id, origin_name, origin_geog, destination_name, destination_geog,
                  departs_at, window_start, window_end, total_seats, seats_taken, status,
                  women_only, estimated_fare_min, estimated_fare_max
                ) VALUES (
                  %s::uuid, %s::uuid, 'BMU', ST_GeogFromText('SRID=4326;POINT(76.81395 28.24765)'),
                  'Airport', ST_GeogFromText('SRID=4326;POINT(77.08638 28.55616)'),
                  %s, %s, %s, 4, 1, 'open', false, 60000, 75000
                )
                """,
                (
                    pool_2,
                    male_user,
                    departs,
                    departs - timedelta(minutes=15),
                    departs + timedelta(minutes=15),
                ),
            )
            cur.execute(
                "INSERT INTO public.pool_members (pool_id, user_id, role, status) "
                "VALUES (%s::uuid, %s::uuid, 'host', 'joined')",
                (pool_2, male_user),
            )
            cur.execute(
                "INSERT INTO public.pool_members (pool_id, user_id, role, status) "
                "VALUES (%s::uuid, %s::uuid, 'member', 'joined')",
                (pool_id, female_user),
            )
        conn.commit()

        with conn.cursor() as cur:
            with pytest.raises(ExclusionViolation):
                cur.execute(
                    "INSERT INTO public.pool_members (pool_id, user_id, role, status) "
                    "VALUES (%s::uuid, %s::uuid, 'member', 'joined')",
                    (pool_2, female_user),
                )
        conn.rollback()


def test_concurrent_rpc_join_pool_prevents_overbooking(migrated_db: str) -> None:
    with psycopg.connect(migrated_db, row_factory=dict_row) as conn:
        host = _create_user(conn, "conc_host")
        racer_ids = [_create_user(conn, f"racer_{i}") for i in range(6)]
        departs = datetime.now(UTC) + timedelta(hours=8)
        pool_id = str(uuid.uuid4())
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO public.pools (
                  id, host_id, origin_name, origin_geog, destination_name, destination_geog,
                  departs_at, window_start, window_end, total_seats, seats_taken, status,
                  women_only, estimated_fare_min, estimated_fare_max
                ) VALUES (
                  %s::uuid, %s::uuid, 'BMU', ST_GeogFromText('SRID=4326;POINT(76.81395 28.24765)'),
                  'HUDA', ST_GeogFromText('SRID=4326;POINT(77.07268 28.45927)'),
                  %s, %s, %s, 4, 3, 'open', false, 50000, 60000
                )
                """,
                (
                    pool_id,
                    host,
                    departs,
                    departs - timedelta(minutes=15),
                    departs + timedelta(minutes=15),
                ),
            )
            cur.execute(
                "INSERT INTO public.pool_members (pool_id, user_id, role, status) "
                "VALUES (%s::uuid, %s::uuid, 'host', 'joined')",
                (pool_id, host),
            )
        conn.commit()

    def try_join(uid: str) -> bool:
        try:
            with psycopg.connect(migrated_db, row_factory=dict_row) as c:
                with c.cursor() as cur:
                    cur.execute("SELECT set_config('request.jwt.claim.sub', %s, true)", (uid,))
                    cur.execute("SELECT public.rpc_join_pool(%s::uuid, NULL) AS res", (pool_id,))
                    res_row = cur.fetchone()
                c.commit()
                assert res_row is not None
                payload = res_row["res"]
                assert isinstance(payload, dict)
                return bool(payload.get("success", False))
        except RaiseException:
            return False

    with ThreadPoolExecutor(max_workers=6) as ex:
        outcomes = list(ex.map(try_join, racer_ids))

    assert sum(1 for ok in outcomes if ok) == 1

    with psycopg.connect(migrated_db, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT seats_taken, total_seats FROM public.pools WHERE id = %s::uuid",
                (pool_id,),
            )
            pool_row = cur.fetchone()
            assert pool_row is not None
            assert pool_row["seats_taken"] == 4
            assert pool_row["seats_taken"] <= pool_row["total_seats"]


def test_end_to_end_matching_proposal_and_acceptance(migrated_db: str) -> None:
    with psycopg.connect(migrated_db, row_factory=dict_row) as conn:
        u1 = _create_user(conn, "e2e_1")
        u2 = _create_user(conn, "e2e_2")
        departs = datetime.now(UTC) + timedelta(hours=10)
        for uid in (u1, u2):
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('request.jwt.claim.sub', %s, true)", (uid,))
                cur.execute(
                    "SELECT public.rpc_create_ride_request("
                    "'BMU Gate', 28.24765, 76.81395, 'HUDA Metro', 28.45927, 77.07268, "
                    "%s, 30, 1, false)",
                    (departs,),
                )
        conn.commit()

    db = Database(migrated_db)
    db.open()
    try:
        env = EnvSettings(
            database_url=migrated_db,
            ai_service_token="test-token-123456789",
            allow_fallback_proposals=True,
        )
        res = run_batch_matching(
            db=db,
            env=env,
            cfg_cache=ConfigCache(ttl_seconds=60),
            run_key=f"e2e-test-{uuid.uuid4()}",
            routing=HaversineRoutingProvider(),
        )
        assert res["status"] == "completed"
        assert res["n_groups_selected"] >= 1
    finally:
        db.close()

    with psycopg.connect(migrated_db, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id::text FROM public.pools WHERE status = 'proposed' "
                "ORDER BY created_at DESC LIMIT 1"
            )
            p_row = cur.fetchone()
            assert p_row is not None
            pool_id = str(p_row["id"])

            for uid in (u1, u2):
                cur.execute("SELECT set_config('request.jwt.claim.sub', %s, true)", (uid,))
                cur.execute(
                    "SELECT public.rpc_respond_to_proposal(%s::uuid, true) AS res",
                    (pool_id,),
                )
        conn.commit()

        with conn.cursor() as cur:
            cur.execute(
                "SELECT status, seats_taken FROM public.pools WHERE id = %s::uuid", (pool_id,)
            )
            final_pool = cur.fetchone()
            assert final_pool is not None
            assert final_pool["status"] == "open"
            assert final_pool["seats_taken"] == 2
