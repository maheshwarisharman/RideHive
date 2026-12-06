"""Live re-validation, DB persistence, batched Expo push delivery, and receipt cleanup."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import httpx
from psycopg.types.json import Jsonb

from ridehive_ai.config.settings import ConfigCache, EnvSettings, RuntimeConfig
from ridehive_ai.db.connection import Database, load_runtime_config
from ridehive_ai.fare.model import estimate_fare_paise
from ridehive_ai.geo.utils import IST
from ridehive_ai.jobs.proactive import rank_audience_candidates
from ridehive_ai.logging_config import get_logger
from ridehive_ai.matching.proposals import _fetch_open_pools, _fetch_open_requests
from ridehive_ai.nudges.candidates import (
    NudgeCandidate,
    build_invite_to_open_pool_nudge,
    build_join_suggested_nudge,
    evaluate_shift_nudge,
)
from ridehive_ai.nudges.policy import (
    UserNudgePolicyState,
    compute_nudge_expiry,
    evaluate_nudge_policy,
)
from ridehive_ai.routing.provider import OSRMRoutingProvider, RoutingProvider

logger = get_logger(__name__)


def render_push_copy(cand: NudgeCandidate) -> tuple[str, str]:
    """Deterministic notification title and body matching Section 9.2 (no emojis)."""
    p = cand.payload
    if p.type == "shift_departure":
        direction_word = "later" if p.shift_minutes > 0 else "earlier"
        mins = abs(p.shift_minutes)
        title = f"Save ~₹{p.saving_inr} to {p.destination_name}"
        body = (
            f"Leave {mins} min {direction_word} to join a pool of {p.to_state.group_size}. "
            f"About ₹{p.to_state.share_inr} instead of ₹{p.from_state.share_inr} (estimate)."
        )
        return title, body
    if p.type == "join_suggested_pool":
        title = f"Suggested ride to {p.destination_name}"
        body = (
            f"About ₹{p.to_state.share_inr} estimated per rider "
            f"({p.to_state.group_size} joined so far)."
        )
        return title, body
    title = f"Pool match to {p.destination_name}"
    body = (
        f"Join {p.to_state.group_size - 1} other rider(s) for about "
        f"₹{p.to_state.share_inr} estimated share."
    )
    return title, body


def send_expo_push_batch(
    messages: list[dict[str, Any]],
    env: EnvSettings,
    client: httpx.Client | None = None,
) -> dict[str, str]:
    """Send batched Expo push messages and return token -> ticket_id mapping."""
    if not messages:
        return {}
    http = client or httpx.Client(timeout=10.0)
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if env.expo_access_token:
        headers["Authorization"] = f"Bearer {env.expo_access_token}"

    ticket_to_token: dict[str, str] = {}
    # Expo Push API allows up to 100 messages per batch
    for start in range(0, len(messages), 100):
        chunk = messages[start : start + 100]
        try:
            resp = http.post(env.expo_push_url, headers=headers, json=chunk)
            resp.raise_for_status()
            data = resp.json().get("data", [])
            for msg, item in zip(chunk, data, strict=False):
                if item.get("status") == "ok" and item.get("id"):
                    ticket_to_token[str(item["id"])] = str(msg["to"])
                elif item.get("status") == "error":
                    details = item.get("details", {})
                    if details.get("error") == "DeviceNotRegistered":
                        ticket_to_token[f"INVALID:{msg['to']}"] = str(msg["to"])
        except Exception as exc:
            logger.error("expo_push_batch_failed", error=str(exc), batch_size=len(chunk))
    return ticket_to_token


def check_expo_receipts_and_cleanup(
    db: Database,
    ticket_to_token: dict[str, str],
    env: EnvSettings,
    client: httpx.Client | None = None,
) -> int:
    """Verify Expo push receipts and deactivate DeviceNotRegistered tokens."""
    invalid_tokens: list[str] = [
        tok for key, tok in ticket_to_token.items() if key.startswith("INVALID:")
    ]
    ticket_ids = [tid for tid in ticket_to_token if not tid.startswith("INVALID:")]

    if ticket_ids:
        http = client or httpx.Client(timeout=10.0)
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if env.expo_access_token:
            headers["Authorization"] = f"Bearer {env.expo_access_token}"
        try:
            resp = http.post(env.expo_receipts_url, headers=headers, json={"ids": ticket_ids})
            resp.raise_for_status()
            receipts = resp.json().get("data", {})
            for tid, rec in receipts.items():
                if rec.get("status") == "error":
                    err_code = (rec.get("details") or {}).get("error", "")
                    if err_code == "DeviceNotRegistered" and tid in ticket_to_token:
                        invalid_tokens.append(ticket_to_token[tid])
        except Exception as exc:
            logger.warning("expo_receipts_check_failed", error=str(exc))

    if not invalid_tokens:
        return 0

    with db.connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE public.device_tokens "
                "SET is_active = false, last_error = 'DeviceNotRegistered' "
                "WHERE token = ANY(%s)",
                (invalid_tokens,),
            )
            deactivated = int(cur.rowcount)
        conn.commit()
    return deactivated


def _load_user_policy_state(
    conn: Any, user_id: str, now_utc: datetime
) -> UserNudgePolicyState:
    today_ist = now_utc.astimezone(IST).date()
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT nudge_join_suggested, nudge_shift_departure, nudge_invite_open, suppressed_routes
            FROM public.notification_prefs
            WHERE user_id = %s::uuid
            """,
            (user_id,),
        )
        pref = cur.fetchone()
        enabled: set[Any] = set()
        suppressed: set[tuple[str | None, str]] = set()
        if pref is None:
            enabled = {"join_suggested_pool", "shift_departure", "invite_to_open_pool"}
        else:
            if pref["nudge_join_suggested"]:
                enabled.add("join_suggested_pool")
            if pref["nudge_shift_departure"]:
                enabled.add("shift_departure")
            if pref["nudge_invite_open"]:
                enabled.add("invite_to_open_pool")
            for sr in pref["suppressed_routes"] or []:
                suppressed.add((sr.get("hotspot_id"), str(sr.get("direction", "other"))))

        cur.execute(
            """
            SELECT type, status, hotspot_id::text AS hotspot_id, direction, dedupe_key,
                   sent_at, created_at
            FROM public.nudges
            WHERE user_id = %s::uuid
              AND created_at >= %s - interval '48 hours'
            """,
            (user_id, now_utc),
        )
        pushes_today = 0
        last_route: dict[tuple[str | None, Any], datetime] = {}
        dismissed_keys: set[str] = set()
        active_keys: set[str] = set()

        for row in cur.fetchall():
            if row["sent_at"] and row["sent_at"].astimezone(IST).date() == today_ist:
                pushes_today += 1
            rkey = (row["hotspot_id"], row["direction"] or "other")
            ts = row["created_at"]
            if rkey not in last_route or ts > last_route[rkey]:
                last_route[rkey] = ts
            dk = row["dedupe_key"]
            if dk:
                if row["status"] == "dismissed":
                    dismissed_keys.add(dk)
                elif row["status"] in ("created", "sent", "opened"):
                    active_keys.add(dk)

    return UserNudgePolicyState(
        pushes_sent_today_ist=pushes_today,
        last_route_nudge_at=last_route,
        dismissed_dedupe_keys=frozenset(dismissed_keys),
        active_dedupe_keys=frozenset(active_keys),
        suppressed_routes=frozenset(suppressed),
        enabled_types=frozenset(enabled),
    )


def _revalidate_pool_at_send(conn: Any, cand: NudgeCandidate) -> bool:
    """Re-verify pool still exists, is open/suggested, and has free seats right before send."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT status, seats_taken, total_seats FROM public.pools WHERE id = %s::uuid",
            (cand.pool_id,),
        )
        row = cur.fetchone()
        if row is None or row["status"] not in ("suggested", "open"):
            return False
        if int(row["seats_taken"]) >= int(row["total_seats"]):
            return False
    return True


def run_nudge_evaluation_job(
    db: Database,
    env: EnvSettings,
    cfg_cache: ConfigCache,
    now_utc: datetime | None = None,
    routing: RoutingProvider | None = None,
) -> dict[str, Any]:
    """Evaluate shift, invite, and suggested-pool nudges, enforce policy, and deliver."""
    cfg: RuntimeConfig = load_runtime_config(db, cfg_cache, env)
    provider = routing or OSRMRoutingProvider(env.osrm_base_url, cfg.routing)
    now = now_utc or datetime.now(UTC)

    candidates: list[NudgeCandidate] = []
    active_model_id: str | None = None
    data_source = "synthetic"

    with db.connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id::text AS id, data_composition FROM ml.model_versions "
                "WHERE status = 'active' LIMIT 1"
            )
            mv = cur.fetchone()
            if mv:
                active_model_id = str(mv["id"])
                dc = mv.get("data_composition") or {}
                data_source = str(dc.get("data_source", "synthetic"))

        open_reqs = _fetch_open_requests(conn, cfg.matching.matching_horizon_hours, provider, cfg)
        open_pools = _fetch_open_pools(conn, cfg.matching.matching_horizon_hours, provider, cfg)

        # 1. Shift & invite nudges for open ride requests
        for req in open_reqs:
            dir_pools = [
                p for p in open_pools if p.direction == req.direction and p.seats_taken > 0
            ]
            invite = None
            for p in dir_pools:
                invite = build_invite_to_open_pool_nudge(
                    req, p, provider, cfg.matching, cfg.fare, cfg.nudges, active_model_id
                )
                if invite is not None:
                    candidates.append(invite)
                    break
            if invite is None:
                shift_cand = evaluate_shift_nudge(
                    req,
                    dir_pools,
                    provider,
                    cfg.matching,
                    cfg.fare,
                    cfg.nudges,
                    model_version_id=active_model_id,
                )
                if shift_cand is not None:
                    candidates.append(shift_cand)

        # 2. join_suggested_pool nudges with bootstrap guard
        suggested_pools = [p for p in open_pools if p.origin_kind == "system_suggested"]
        for sp in suggested_pools:
            if not sp.hotspot_id:
                continue
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT
                      pr.id::text AS user_id,
                      pr.women_only_eligible,
                      COUNT(rr.id) FILTER (
                        WHERE rr.hotspot_id = %s::uuid
                          AND rr.direction = %s
                          AND rr.status IN ('open', 'proposed', 'matched', 'cancelled')
                          AND rr.created_at >= now() - interval '90 days'
                      ) AS past_matching_requests,
                      COALESCE(SUM(
                        EXP(-EXTRACT(EPOCH FROM (now() - rr.created_at)) / 3888000.0)
                      ) FILTER (
                        WHERE rr.hotspot_id = %s::uuid
                          AND rr.direction = %s
                          AND rr.status IN ('open', 'proposed', 'matched', 'cancelled')
                          AND rr.created_at >= now() - interval '90 days'
                      ), 0.0) AS recency_weighted_freq,
                      BOOL_OR(
                        rr.status = 'open'
                        AND rr.hotspot_id = %s::uuid
                        AND rr.direction = %s
                        AND rr.latest_departure >= %s
                        AND rr.earliest_departure <= %s
                      ) AS has_active_request,
                      EXISTS (
                        SELECT 1 FROM public.pool_members pm
                        WHERE pm.user_id = pr.id
                          AND pm.status IN ('invited', 'pending', 'confirmed', 'joined')
                          AND pm.window_range && tstzrange(%s, %s, '[]')
                      ) AS has_overlapping_pool
                    FROM public.profiles pr
                    LEFT JOIN public.ride_requests rr ON rr.user_id = pr.id
                    WHERE pr.is_internal = false
                    GROUP BY pr.id, pr.women_only_eligible
                    HAVING COUNT(rr.id) FILTER (
                      WHERE rr.hotspot_id = %s::uuid
                        AND rr.direction = %s
                        AND rr.status IN ('open', 'proposed', 'matched', 'cancelled')
                        AND rr.created_at >= now() - interval '90 days'
                    ) > 0 OR BOOL_OR(
                      rr.status = 'open'
                      AND rr.hotspot_id = %s::uuid
                      AND rr.direction = %s
                      AND rr.latest_departure >= %s
                      AND rr.earliest_departure <= %s
                    ) IS TRUE
                    """,
                    (
                        sp.hotspot_id,
                        sp.direction,
                        sp.hotspot_id,
                        sp.direction,
                        sp.hotspot_id,
                        sp.direction,
                        sp.window_start,
                        sp.window_end,
                        sp.window_start,
                        sp.window_end,
                        sp.hotspot_id,
                        sp.direction,
                        sp.hotspot_id,
                        sp.direction,
                        sp.window_start,
                        sp.window_end,
                    ),
                )
                raw_audience = [
                    {
                        **row,
                        "recency_weighted_freq": float(row["recency_weighted_freq"] or 0),
                    }
                    for row in cur.fetchall()
                ]
            ranked = rank_audience_candidates(raw_audience, data_source, sp.women_only)
            route = provider.route([sp.origin, sp.destination], sp.departs_at)
            total_fare_paise = estimate_fare_paise(
                route.distance_m, route.duration_s, cfg.fare
            )
            for aud in ranked[:10]:
                candidates.append(
                    build_join_suggested_nudge(
                        user_id=aud.user_id,
                        pool_id=sp.id,
                        destination_name=sp.destination_name,
                        departure_at=sp.departs_at,
                        seats_taken=sp.seats_taken,
                        capacity=sp.capacity,
                        total_fare_paise=total_fare_paise,
                        hotspot_id=sp.hotspot_id,
                        direction=sp.direction,
                        nudge_cfg=cfg.nudges,
                        model_version_id=active_model_id,
                    )
                )

        # 3. Enforce policy, re-validate at send time, persist nudges, collect push batch
        created_in_app = 0
        invalidated_at_send = 0
        push_messages: list[dict[str, Any]] = []
        sent_nudge_ids: list[str] = []

        for cand in candidates:
            state = _load_user_policy_state(conn, cand.user_id, now)
            decision = evaluate_nudge_policy(
                cand.nudge_type,
                cand.hotspot_id,
                cand.direction,
                cand.dedupe_key,
                cand.departure_at,
                now,
                state,
                cfg.nudges,
            )
            if not decision.allow_in_app:
                continue

            if not _revalidate_pool_at_send(conn, cand):
                invalidated_at_send += 1
                continue

            expiry = compute_nudge_expiry(now, cand.departure_at, cfg.nudges)
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO public.nudges (
                      user_id, type, status, payload, pool_id, request_id, hotspot_id,
                      direction, dedupe_key, expires_at, algo_version, model_version_id
                    ) VALUES (
                      %s::uuid, %s, 'created', %s, %s::uuid, %s::uuid, %s::uuid,
                      %s, %s, %s, %s, %s::uuid
                    )
                    RETURNING id::text AS id
                    """,
                    (
                        cand.user_id,
                        cand.nudge_type,
                        Jsonb(cand.payload.to_json_dict()),
                        cand.pool_id,
                        cand.request_id,
                        cand.hotspot_id,
                        cand.direction,
                        cand.dedupe_key,
                        expiry,
                        cfg.nudges.algo_version,
                        active_model_id,
                    ),
                )
                inserted_row = cur.fetchone()
                assert inserted_row is not None
                nudge_id = str(inserted_row["id"])
                created_in_app += 1

                if decision.allow_push:
                    cur.execute(
                        "SELECT token FROM public.device_tokens "
                        "WHERE user_id = %s::uuid AND is_active = true",
                        (cand.user_id,),
                    )
                    tokens = [r["token"] for r in cur.fetchall()]
                    if tokens:
                        title, body = render_push_copy(cand)
                        for tok in tokens:
                            push_messages.append({
                                "to": tok,
                                "title": title,
                                "body": body,
                                "data": {"nudge_id": nudge_id, "type": cand.nudge_type},
                            })
                        sent_nudge_ids.append(nudge_id)

        if sent_nudge_ids:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE public.nudges SET status = 'sent', sent_at = now() "
                    "WHERE id = ANY(%s::uuid[])",
                    (sent_nudge_ids,),
                )
        conn.commit()

    tickets = send_expo_push_batch(push_messages, env)
    deactivated_tokens = check_expo_receipts_and_cleanup(db, tickets, env)

    return {
        "status": "completed",
        "candidates_evaluated": len(candidates),
        "nudges_created": created_in_app,
        "nudges_pushed": len(sent_nudge_ids),
        "invalidated_at_send": invalidated_at_send,
        "deactivated_tokens": deactivated_tokens,
    }
