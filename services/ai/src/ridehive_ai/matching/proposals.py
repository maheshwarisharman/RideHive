"""Database-backed batch matching, incremental insertion, proposal creation, and expiry."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from psycopg.types.json import Jsonb

from ridehive_ai.config.settings import ConfigCache, EnvSettings, RuntimeConfig
from ridehive_ai.db.connection import Database, claim_run_key, load_runtime_config
from ridehive_ai.geo.utils import Direction
from ridehive_ai.logging_config import get_logger
from ridehive_ai.matching.constraints import (
    CandidateGroup,
    ExistingPool,
    RideRequest,
    compute_group_hash,
)
from ridehive_ai.matching.packing import evaluate_insertion, solve_set_packing
from ridehive_ai.matching.route_eval import enrich_request_direct_metrics
from ridehive_ai.matching.shareability import enumerate_candidate_groups
from ridehive_ai.routing.provider import LatLng, OSRMRoutingProvider, RoutingProvider

logger = get_logger(__name__)


def _fetch_blocks_map(conn: Any) -> dict[str, set[str]]:
    blocks: dict[str, set[str]] = {}
    with conn.cursor() as cur:
        cur.execute("SELECT blocker_id::text, blocked_id::text FROM public.blocks")
        for row in cur.fetchall():
            b1, b2 = row["blocker_id"], row["blocked_id"]
            blocks.setdefault(b1, set()).add(b2)
            blocks.setdefault(b2, set()).add(b1)
    return blocks


def _fetch_open_requests(
    conn: Any,
    horizon_hours: int,
    routing: RoutingProvider,
    cfg: RuntimeConfig,
) -> list[RideRequest]:
    blocks = _fetch_blocks_map(conn)
    now = datetime.now(UTC)
    horizon_end = now + timedelta(hours=horizon_hours)
    sql = """
        SELECT
          rr.id::text AS id,
          rr.user_id::text AS user_id,
          rr.origin_name,
          rr.origin_latitude,
          rr.origin_longitude,
          rr.destination_name,
          rr.destination_latitude,
          rr.destination_longitude,
          rr.preferred_departure,
          rr.earliest_departure,
          rr.latest_departure,
          rr.seats,
          rr.women_only_required,
          rr.direction,
          rr.hotspot_id::text AS hotspot_id,
          rr.cooldown_group_hashes,
          pr.women_only_eligible
        FROM public.ride_requests rr
        JOIN public.profiles pr ON pr.id = rr.user_id
        WHERE rr.status = 'open'
          AND rr.latest_departure >= %s
          AND rr.earliest_departure <= %s
        ORDER BY rr.earliest_departure ASC
    """
    out: list[RideRequest] = []
    with conn.cursor() as cur:
        cur.execute(sql, (now, horizon_end))
        for row in cur.fetchall():
            req = RideRequest(
                id=row["id"],
                user_id=row["user_id"],
                origin=LatLng(row["origin_latitude"], row["origin_longitude"]),
                destination=LatLng(row["destination_latitude"], row["destination_longitude"]),
                origin_name=row["origin_name"],
                destination_name=row["destination_name"],
                preferred_departure=row["preferred_departure"],
                earliest_departure=row["earliest_departure"],
                latest_departure=row["latest_departure"],
                seats=int(row["seats"]),
                women_only_required=bool(row["women_only_required"]),
                women_only_eligible=bool(row["women_only_eligible"]),
                direction=row["direction"],
                hotspot_id=row["hotspot_id"],
                blocked_user_ids=frozenset(blocks.get(row["user_id"], set())),
                cooldown_group_hashes=frozenset(row["cooldown_group_hashes"] or []),
            )
            out.append(enrich_request_direct_metrics(req, routing, cfg.fare))
    return out


def _fetch_open_pools(
    conn: Any,
    horizon_hours: int,
    routing: RoutingProvider,
    cfg: RuntimeConfig,
) -> list[ExistingPool]:
    blocks = _fetch_blocks_map(conn)
    now = datetime.now(UTC)
    horizon_end = now + timedelta(hours=horizon_hours)
    sql = """
        SELECT
          p.id::text AS id,
          p.origin_name,
          p.destination_name,
          p.origin_latitude,
          p.origin_longitude,
          p.destination_latitude,
          p.destination_longitude,
          p.departs_at,
          COALESCE(
            p.window_start,
            p.departs_at - make_interval(mins => p.flexibility_minutes)
          ) AS window_start,
          COALESCE(
            p.window_end,
            p.departs_at + make_interval(mins => p.flexibility_minutes)
          ) AS window_end,
          p.total_seats AS capacity,
          p.seats_taken,
          p.women_only,
          p.origin_kind,
          COALESCE(p.direction, 'other') AS direction,
          p.hotspot_id::text AS hotspot_id
        FROM public.pools p
        WHERE p.status IN ('open', 'suggested')
          AND p.seats_taken < p.total_seats
          AND p.departs_at >= %s - interval '30 minutes'
          AND p.departs_at <= %s
    """
    pools: list[ExistingPool] = []
    with conn.cursor() as cur:
        cur.execute(sql, (now, horizon_end))
        pool_rows = cur.fetchall()

        for prow in pool_rows:
            cur.execute(
                """
                SELECT
                  pm.user_id::text AS user_id,
                  COALESCE(pm.request_id::text, 'pool_member:' || pm.id::text) AS req_id,
                  pm.seats,
                  pr.women_only_eligible
                FROM public.pool_members pm
                JOIN public.profiles pr ON pr.id = pm.user_id
                WHERE pm.pool_id = %s::uuid
                  AND pm.status IN ('confirmed', 'joined', 'pending', 'invited')
                """,
                (prow["id"],),
            )
            members: list[RideRequest] = []
            for mrow in cur.fetchall():
                member_req = RideRequest(
                    id=mrow["req_id"],
                    user_id=mrow["user_id"],
                    origin=LatLng(prow["origin_latitude"], prow["origin_longitude"]),
                    destination=LatLng(prow["destination_latitude"], prow["destination_longitude"]),
                    origin_name=prow["origin_name"],
                    destination_name=prow["destination_name"],
                    preferred_departure=prow["departs_at"],
                    earliest_departure=prow["window_start"],
                    latest_departure=prow["window_end"],
                    seats=int(mrow["seats"]),
                    women_only_required=bool(prow["women_only"]),
                    women_only_eligible=bool(mrow["women_only_eligible"]),
                    direction=prow["direction"],
                    hotspot_id=prow["hotspot_id"],
                    blocked_user_ids=frozenset(blocks.get(mrow["user_id"], set())),
                )
                members.append(enrich_request_direct_metrics(member_req, routing, cfg.fare))

            pools.append(
                ExistingPool(
                    id=prow["id"],
                    origin_name=prow["origin_name"],
                    destination_name=prow["destination_name"],
                    origin=LatLng(prow["origin_latitude"], prow["origin_longitude"]),
                    destination=LatLng(prow["destination_latitude"], prow["destination_longitude"]),
                    departs_at=prow["departs_at"],
                    window_start=prow["window_start"],
                    window_end=prow["window_end"],
                    capacity=int(prow["capacity"]),
                    seats_taken=int(prow["seats_taken"]),
                    women_only=bool(prow["women_only"]),
                    origin_kind=prow["origin_kind"],
                    direction=prow["direction"],
                    hotspot_id=prow["hotspot_id"],
                    members=tuple(members),
                )
            )
    return pools


def expire_stale_proposals(conn: Any) -> int:
    """Expire proposed pools past proposal_expires_at and return requests to open with cooldown."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id::text AS id
            FROM public.pools
            WHERE status = 'proposed'
              AND proposal_expires_at IS NOT NULL
              AND proposal_expires_at <= now()
            FOR UPDATE SKIP LOCKED
            """
        )
        expired_pools = [r["id"] for r in cur.fetchall()]
        if not expired_pools:
            return 0

        for pid in expired_pools:
            cur.execute(
                """
                SELECT request_id::text AS request_id
                FROM public.pool_members
                WHERE pool_id = %s::uuid AND request_id IS NOT NULL
                """,
                (pid,),
            )
            req_ids = [r["request_id"] for r in cur.fetchall()]
            gh = compute_group_hash(req_ids) if req_ids else None

            cur.execute(
                "UPDATE public.pools SET status = 'expired', updated_at = now() "
                "WHERE id = %s::uuid",
                (pid,),
            )
            cur.execute(
                "UPDATE public.pool_members SET status = 'left', window_range = NULL, "
                "updated_at = now() WHERE pool_id = %s::uuid AND status = 'invited'",
                (pid,),
            )
            if req_ids:
                cur.execute(
                    """
                    UPDATE public.ride_requests
                    SET status = 'open',
                        cooldown_group_hashes = CASE
                          WHEN %s::text IS NOT NULL
                            AND NOT (cooldown_group_hashes @> ARRAY[%s::text])
                          THEN array_append(cooldown_group_hashes, %s::text)
                          ELSE cooldown_group_hashes
                        END,
                        updated_at = now()
                    WHERE id = ANY(%s::uuid[]) AND status = 'proposed'
                    """,
                    (gh, gh, gh, req_ids),
                )
        return len(expired_pools)


def persist_selected_proposals(
    conn: Any,
    selected: list[CandidateGroup],
    requests_by_id: dict[str, RideRequest],
    matching_run_id: str,
    cfg: RuntimeConfig,
) -> int:
    """Atomically claim open requests (CAS) and persist proposed pools/invitations."""
    created_count = 0
    ttl = timedelta(minutes=cfg.matching.proposal_ttl_minutes)
    expires_at = datetime.now(UTC) + ttl

    for grp in selected:
        if grp.routing_source == "fallback" and not cfg.matching.allow_fallback_proposals:
            logger.warning("skipping_proposal_from_fallback_routing", group_key=grp.group_key)
            continue

        req_ids = list(grp.request_ids)
        with conn.cursor() as cur:
            # Single-statement compare-and-set so concurrent runs cannot double-claim a request
            cur.execute(
                """
                UPDATE public.ride_requests
                SET status = 'proposed', updated_at = now()
                WHERE id = ANY(%s::uuid[]) AND status = 'open'
                RETURNING id::text AS id
                """,
                (req_ids,),
            )
            claimed = {r["id"] for r in cur.fetchall()}
            if len(claimed) != len(req_ids):
                # Partial claim: roll back claimed requests to open and skip this group
                if claimed:
                    cur.execute(
                        "UPDATE public.ride_requests SET status = 'open' "
                        "WHERE id = ANY(%s::uuid[])",
                        (list(claimed),),
                    )
                continue

            if grp.existing_pool_id is not None:
                target_pool_id = grp.existing_pool_id
                # Existing open/suggested pool receives invited member rows below
            else:
                first_req = requests_by_id[req_ids[0]]
                win_start = max(requests_by_id[rid].earliest_departure for rid in req_ids)
                win_end = min(requests_by_id[rid].latest_departure for rid in req_ids)
                cur.execute(
                    """
                    INSERT INTO public.pools (
                      host_id, origin_name, origin_geog, destination_name, destination_geog,
                      departs_at, flexibility_minutes, total_seats, seats_taken, join_mode,
                      status, origin_kind, women_only, window_start, window_end,
                      proposal_expires_at, estimated_fare_min, estimated_fare_max,
                      estimated_total_fare_paise, matching_run_id, hotspot_id, direction,
                      route_distance_m, route_duration_s
                    ) VALUES (
                      NULL, %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography,
                      %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography,
                      %s, %s, %s, 0, 'instant',
                      'proposed', 'system_matched', %s, %s, %s,
                      %s, %s, %s, %s, %s::uuid, %s::uuid, %s, %s, %s
                    )
                    RETURNING id::text AS id
                    """,
                    (
                        first_req.origin_name,
                        first_req.origin.lng,
                        first_req.origin.lat,
                        first_req.destination_name,
                        first_req.destination.lng,
                        first_req.destination.lat,
                        grp.departure_ts,
                        15,
                        cfg.matching.capacity_default,
                        grp.women_only,
                        win_start,
                        win_end,
                        expires_at,
                        int(round(grp.total_fare_paise * 0.9)),
                        int(round(grp.total_fare_paise * 1.15)),
                        grp.total_fare_paise,
                        matching_run_id,
                        first_req.hotspot_id,
                        first_req.direction,
                        int(round(grp.total_distance_m)),
                        int(round(grp.total_duration_s)),
                    ),
                )
                target_pool_id = str(cur.fetchone()["id"])

            for rid in req_ids:
                r = requests_by_id[rid]
                cur.execute(
                    """
                    INSERT INTO public.pool_members (
                      pool_id, user_id, request_id, role, status, seats,
                      detour_minutes, shift_minutes, solo_fare_estimate_paise, share_estimate_paise
                    ) VALUES (
                      %s::uuid, %s::uuid, %s::uuid, 'member', 'invited', %s,
                      %s, %s, %s, %s
                    )
                    ON CONFLICT (pool_id, user_id)
                    DO UPDATE SET
                      request_id = EXCLUDED.request_id,
                      status = 'invited',
                      seats = EXCLUDED.seats,
                      detour_minutes = EXCLUDED.detour_minutes,
                      shift_minutes = EXCLUDED.shift_minutes,
                      solo_fare_estimate_paise = EXCLUDED.solo_fare_estimate_paise,
                      share_estimate_paise = EXCLUDED.share_estimate_paise,
                      updated_at = now()
                    """,
                    (
                        target_pool_id,
                        r.user_id,
                        r.id,
                        r.seats,
                        grp.member_detour_minutes.get(rid, 0.0),
                        int(round(grp.member_shift_minutes.get(rid, 0.0))),
                        r.solo_fare_paise,
                        grp.member_share_paise.get(rid, grp.total_fare_paise),
                    ),
                )
                cur.execute(
                    """
                    INSERT INTO public.notifications (user_id, type, payload)
                    VALUES (%s::uuid, 'pool_proposal', %s)
                    """,
                    (
                        r.user_id,
                        Jsonb({
                            "pool_id": target_pool_id,
                            "request_id": r.id,
                            "destination_name": r.destination_name,
                            "departs_at": grp.departure_ts.isoformat(),
                            "expires_at": expires_at.isoformat(),
                            "share_paise": grp.member_share_paise.get(rid, grp.total_fare_paise),
                            "detour_minutes": grp.member_detour_minutes.get(rid, 0.0),
                        }),
                    ),
                )
            created_count += 1
    return created_count


def run_batch_matching(
    db: Database,
    env: EnvSettings,
    cfg_cache: ConfigCache,
    run_key: str,
    routing: RoutingProvider | None = None,
) -> dict[str, Any]:
    """Run idempotent batch matching across open requests and open/suggested pools."""
    cfg = load_runtime_config(db, cfg_cache, env)
    provider = routing or OSRMRoutingProvider(env.osrm_base_url, cfg.routing)

    with db.connection() as conn:
        run_id = claim_run_key(
            conn, "matching_runs", run_key, {"params": cfg.matching.model_dump()}
        )
        if run_id is None:
            conn.commit()
            return {"status": "skipped_duplicate", "run_key": run_key}

        # Advisory lock per batch matching execution
        with conn.cursor() as cur:
            cur.execute(
                "SELECT pg_try_advisory_xact_lock(hashtext('ridehive_batch_matching')) AS locked"
            )
            lock_row = cur.fetchone()
            locked = bool(lock_row and lock_row["locked"])
            if not locked:
                cur.execute(
                    "UPDATE public.matching_runs SET solver_status = 'LOCK_CONTENTION', "
                    "finished_at = now() WHERE id = %s::uuid",
                    (run_id,),
                )
                conn.commit()
                return {"status": "lock_contention", "run_key": run_key}

        expired = expire_stale_proposals(conn)
        requests = _fetch_open_requests(conn, cfg.matching.matching_horizon_hours, provider, cfg)
        pools = _fetch_open_pools(conn, cfg.matching.matching_horizon_hours, provider, cfg)

        # Group by direction for smaller shareability graphs
        by_dir: dict[Direction, list[RideRequest]] = {
            "from_campus": [],
            "to_campus": [],
            "other": [],
        }
        for r in requests:
            by_dir[r.direction].append(r)

        all_candidates: list[CandidateGroup] = []
        for direction, dir_reqs in by_dir.items():
            if not dir_reqs:
                continue
            dir_pools = [p for p in pools if p.direction == direction]
            all_candidates.extend(
                enumerate_candidate_groups(
                    dir_reqs,
                    routing=provider,
                    matching_cfg=cfg.matching,
                    fare_cfg=cfg.fare,
                    existing_pools=dir_pools,
                )
            )

        packing = solve_set_packing(all_candidates, cfg.matching.solver_time_limit_seconds)
        routing_source = (
            "fallback"
            if any(g.routing_source == "fallback" for g in packing.selected_groups)
            else "osrm"
        )
        req_map = {r.id: r for r in requests}
        persisted = persist_selected_proposals(conn, packing.selected_groups, req_map, run_id, cfg)

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public.matching_runs
                SET finished_at = now(),
                    n_requests = %s,
                    n_pools_considered = %s,
                    n_groups_enumerated = %s,
                    n_groups_selected = %s,
                    solver_status = %s,
                    gap = %s,
                    runtime_ms = %s,
                    routing_source = %s
                WHERE id = %s::uuid
                """,
                (
                    len(requests),
                    len(pools),
                    len(all_candidates),
                    persisted,
                    packing.solver_status,
                    packing.gap,
                    packing.runtime_ms,
                    routing_source,
                    run_id,
                ),
            )
        conn.commit()

    return {
        "status": "completed",
        "run_key": run_key,
        "run_id": run_id,
        "expired_proposals": expired,
        "n_requests": len(requests),
        "n_pools_considered": len(pools),
        "n_groups_enumerated": len(all_candidates),
        "n_groups_selected": persisted,
        "solver_status": packing.solver_status,
        "runtime_ms": packing.runtime_ms,
        "routing_source": routing_source,
    }


def run_incremental_match(
    db: Database,
    env: EnvSettings,
    cfg_cache: ConfigCache,
    request_id: str,
    run_key: str,
    routing: RoutingProvider | None = None,
) -> dict[str, Any]:
    """Incremental path on request insert: try cheap insertion into existing open pools first."""
    cfg = load_runtime_config(db, cfg_cache, env)
    provider = routing or OSRMRoutingProvider(env.osrm_base_url, cfg.routing)

    with db.connection() as conn:
        run_id = claim_run_key(
            conn, "matching_runs", run_key, {"params": {"request_id": request_id}}
        )
        if run_id is None:
            conn.commit()
            return {"status": "skipped_duplicate", "run_key": run_key}

        open_reqs = _fetch_open_requests(conn, cfg.matching.matching_horizon_hours, provider, cfg)
        target_req = next((r for r in open_reqs if r.id == request_id), None)
        if target_req is None:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE public.matching_runs SET solver_status = 'REQUEST_NOT_OPEN', "
                    "finished_at = now() WHERE id = %s::uuid",
                    (run_id,),
                )
            conn.commit()
            return {"status": "not_open", "request_id": request_id}

        pools = [
            p
            for p in _fetch_open_pools(conn, cfg.matching.matching_horizon_hours, provider, cfg)
            if p.direction == target_req.direction
        ]
        candidates = evaluate_insertion(target_req, pools, provider, cfg.matching, cfg.fare)
        persisted = 0
        if candidates:
            persisted = persist_selected_proposals(
                conn, [candidates[0]], {target_req.id: target_req}, run_id, cfg
            )

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public.matching_runs
                SET finished_at = now(),
                    n_requests = 1,
                    n_pools_considered = %s,
                    n_groups_enumerated = %s,
                    n_groups_selected = %s,
                    solver_status = %s,
                    routing_source = %s
                WHERE id = %s::uuid
                """,
                (
                    len(pools),
                    len(candidates),
                    persisted,
                    "INCREMENTAL_INSERTION" if persisted else "DEFERRED_TO_BATCH",
                    candidates[0].routing_source if candidates else "osrm",
                    run_id,
                ),
            )
        conn.commit()
        return {
            "status": "matched" if persisted else "deferred_to_batch",
            "request_id": request_id,
            "run_id": run_id,
        }
