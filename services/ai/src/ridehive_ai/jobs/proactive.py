"""Proactive suggested pool formation, expiry, and audience ranking with bootstrap guard."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from ridehive_ai.config.settings import ConfigCache, EnvSettings, RuntimeConfig
from ridehive_ai.db.connection import Database, load_runtime_config
from ridehive_ai.fare.model import estimate_fare_paise
from ridehive_ai.forecasting.model import prob_at_least
from ridehive_ai.logging_config import get_logger
from ridehive_ai.routing.provider import LatLng, OSRMRoutingProvider, RoutingProvider

logger = get_logger(__name__)


@dataclass(frozen=True, slots=True)
class AudienceMemberScore:
    user_id: str
    score: float
    real_signal_count: int
    has_active_request: bool
    women_only_eligible: bool


def combine_window_lambda(
    lambdas_ordered: list[float],
    center_idx: int,
    radius_buckets: int = 1,
) -> float:
    """Sum expected demand lambda over a flexible rider's combinable bucket window."""
    lo = max(0, center_idx - radius_buckets)
    hi = min(len(lambdas_ordered), center_idx + radius_buckets + 1)
    return float(sum(max(0.0, x) for x in lambdas_ordered[lo:hi]))


def rank_audience_candidates(
    candidates: list[dict[str, Any]],
    data_source: str,
    pool_women_only: bool,
) -> list[AudienceMemberScore]:
    """Rank users for join_suggested_pool nudges with transparent heuristic & bootstrap guard.

    Bootstrap guard (Section 7.5): while data_source is 'synthetic' or 'baseline_fallback',
    ONLY users with >= 1 real signal (own past request or active overlapping request) qualify.
    """
    is_bootstrap = data_source in ("synthetic", "baseline_fallback")
    scored: list[AudienceMemberScore] = []

    for c in candidates:
        eligible = bool(c.get("women_only_eligible", False))
        if pool_women_only and not eligible:
            continue
        if bool(c.get("has_overlapping_pool", False)):
            continue

        real_signals = int(c.get("past_matching_requests", 0)) + (
            1 if c.get("has_active_request", False) else 0
        )
        if is_bootstrap and real_signals < 1:
            continue

        recency_score = float(c.get("recency_weighted_freq", 0.0))
        active_bonus = 5.0 if c.get("has_active_request", False) else 0.0
        total_score = recency_score + active_bonus
        if total_score <= 0.0:
            continue

        scored.append(
            AudienceMemberScore(
                user_id=str(c["user_id"]),
                score=round(total_score, 4),
                real_signal_count=real_signals,
                has_active_request=bool(c.get("has_active_request", False)),
                women_only_eligible=eligible,
            )
        )

    scored.sort(key=lambda s: s.score, reverse=True)
    return scored


def expire_stale_suggested_and_underfilled_pools(
    conn: Any, min_riders_to_confirm: int
) -> dict[str, int]:
    """Expire suggested pools past window_end and open pools under minimum past cutoff."""
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE public.pools
            SET status = 'expired', updated_at = now()
            WHERE status = 'suggested'
              AND COALESCE(window_end, departs_at) <= now()
            """
        )
        expired_suggested = int(cur.rowcount)

        # Open pools that never reached min_riders_to_confirm by departure time
        cur.execute(
            """
            UPDATE public.pools
            SET status = 'expired', updated_at = now()
            WHERE status = 'open'
              AND seats_taken < %s
              AND departs_at <= now()
            RETURNING id::text AS id, destination_name
            """,
            (min_riders_to_confirm,),
        )
        expired_open_rows = list(cur.fetchall())
        for er in expired_open_rows:
            cur.execute(
                """
                INSERT INTO public.notifications (user_id, type, payload)
                SELECT pm.user_id, 'pool_expired', jsonb_build_object(
                  'pool_id', %s::text,
                  'destination_name', %s::text,
                  'message', 'Pool expired before reaching minimum riders.'
                )
                FROM public.pool_members pm
                WHERE pm.pool_id = %s::uuid AND pm.status IN ('confirmed', 'joined')
                """,
                (er["id"], er["destination_name"], er["id"]),
            )
        return {
            "expired_suggested": expired_suggested,
            "expired_open": len(expired_open_rows),
        }


def _resolve_pool_capacity(hotspot_kind: str, cfg: RuntimeConfig) -> int:
    if (
        hotspot_kind == "airport"
        and cfg.service_region.airport_capacity_override_enabled
    ):
        return cfg.service_region.airport_capacity_override
    return cfg.matching.capacity_default


def run_proactive_job(
    db: Database,
    env: EnvSettings,
    cfg_cache: ConfigCache,
    now_utc: datetime | None = None,
    routing: RoutingProvider | None = None,
) -> dict[str, Any]:
    """Convert ml.demand_forecasts into deduplicated status='suggested' pools."""
    cfg = load_runtime_config(db, cfg_cache, env)
    provider = routing or OSRMRoutingProvider(env.osrm_base_url, cfg.routing)
    now = now_utc or datetime.now(UTC)
    horizon_end = now + timedelta(hours=cfg.forecasting.proactive_horizon_hours)
    min_riders = cfg.matching.min_riders_to_confirm
    threshold = cfg.forecasting.suggest_prob_threshold

    created = 0
    updated = 0

    with db.connection() as conn:
        expiry_stats = expire_stale_suggested_and_underfilled_pools(conn, min_riders)

        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                  df.id::text AS forecast_id,
                  df.hotspot_id::text AS hotspot_id,
                  l.name AS hotspot_name,
                  l.type AS hotspot_kind,
                  l.latitude AS hotspot_lat,
                  l.longitude AS hotspot_lng,
                  df.direction,
                  df.bucket_start,
                  df.expected_requests,
                  COALESCE(df.dispersion_alpha, 0.0) AS dispersion_alpha,
                  df.data_source
                FROM ml.demand_forecasts df
                JOIN public.locations l ON l.id = df.hotspot_id
                WHERE df.bucket_start >= %s
                  AND df.bucket_start <= %s
                ORDER BY df.hotspot_id, df.direction, df.bucket_start ASC
                """,
                (now, horizon_end),
            )
            rows = list(cur.fetchall())

        # Group time-ordered buckets by (hotspot_id, direction)
        grouped: dict[tuple[str, str], list[dict[str, Any]]] = {}
        for r in rows:
            grouped.setdefault((r["hotspot_id"], r["direction"]), []).append(r)

        campus_pt = LatLng(cfg.service_region.campus_lat, cfg.service_region.campus_lng)
        campus_name = cfg.service_region.campus_name

        for (hotspot_id, direction), series in grouped.items():
            lambdas = [float(x["expected_requests"]) for x in series]
            last_window_end: datetime | None = None

            for idx, center in enumerate(series):
                b_start: datetime = center["bucket_start"]
                if last_window_end is not None and b_start < last_window_end:
                    continue

                lam_sum = combine_window_lambda(lambdas, idx, radius_buckets=1)
                alpha = float(center["dispersion_alpha"])
                prob = prob_at_least(lam_sum, min_riders=min_riders, dispersion_alpha=alpha)
                if prob < threshold:
                    continue

                win_start = b_start - timedelta(minutes=cfg.forecasting.time_bucket_minutes)
                win_end = b_start + timedelta(minutes=2 * cfg.forecasting.time_bucket_minutes)
                departs_at = b_start + timedelta(minutes=cfg.forecasting.time_bucket_minutes // 2)
                h_pt = LatLng(float(center["hotspot_lat"]), float(center["hotspot_lng"]))
                h_name = str(center["hotspot_name"])
                h_kind = str(center["hotspot_kind"])
                cap = _resolve_pool_capacity(h_kind, cfg)

                if direction == "from_campus":
                    o_name, o_pt = campus_name, campus_pt
                    d_name, d_pt = h_name, h_pt
                else:
                    o_name, o_pt = h_name, h_pt
                    d_name, d_pt = campus_name, campus_pt

                route_sum = provider.route([o_pt, d_pt], departs_at)
                total_fare_paise = estimate_fare_paise(
                    route_sum.distance_m, route_sum.duration_s, cfg.fare
                )

                with conn.cursor() as cur:
                    # Check for existing open/suggested pool covering this hotspot+direction+window
                    cur.execute(
                        """
                        SELECT id::text AS id, status
                        FROM public.pools
                        WHERE hotspot_id = %s::uuid
                          AND direction = %s
                          AND status IN ('suggested', 'open')
                          AND COALESCE(window_start, departs_at - interval '30 minutes') <= %s
                          AND COALESCE(window_end, departs_at + interval '30 minutes') >= %s
                        LIMIT 1
                        """,
                        (hotspot_id, direction, win_end, win_start),
                    )
                    existing = cur.fetchone()
                    if existing:
                        if existing["status"] == "suggested":
                            cur.execute(
                                """
                                UPDATE public.pools
                                SET forecast_id = %s::uuid,
                                    estimated_total_fare_paise = %s,
                                    estimated_fare_min = %s,
                                    estimated_fare_max = %s,
                                    updated_at = now()
                                WHERE id = %s::uuid
                                """,
                                (
                                    center["forecast_id"],
                                    total_fare_paise,
                                    int(round(total_fare_paise * 0.9)),
                                    int(round(total_fare_paise * 1.15)),
                                    existing["id"],
                                ),
                            )
                            updated += 1
                        last_window_end = win_end
                        continue

                    cur.execute(
                        """
                        INSERT INTO public.pools (
                          host_id, origin_name, origin_geog, destination_name, destination_geog,
                          departs_at, flexibility_minutes, total_seats, seats_taken, join_mode,
                          status, origin_kind, women_only, window_start, window_end,
                          estimated_fare_min, estimated_fare_max, estimated_total_fare_paise,
                          forecast_id, hotspot_id, direction, route_distance_m, route_duration_s
                        ) VALUES (
                          NULL, %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography,
                          %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography,
                          %s, 30, %s, 0, 'instant',
                          'suggested', 'system_suggested', false, %s, %s,
                          %s, %s, %s, %s::uuid, %s::uuid, %s, %s, %s
                        )
                        """,
                        (
                            o_name,
                            o_pt.lng,
                            o_pt.lat,
                            d_name,
                            d_pt.lng,
                            d_pt.lat,
                            departs_at,
                            cap,
                            win_start,
                            win_end,
                            int(round(total_fare_paise * 0.9)),
                            int(round(total_fare_paise * 1.15)),
                            total_fare_paise,
                            center["forecast_id"],
                            hotspot_id,
                            direction,
                            int(round(route_sum.distance_m)),
                            int(round(route_sum.duration_s)),
                        ),
                    )
                    created += 1
                    last_window_end = win_end
        conn.commit()

    return {
        "status": "completed",
        "created_suggested_pools": created,
        "updated_suggested_pools": updated,
        **expiry_stats,
    }
