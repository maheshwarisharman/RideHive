"""Exact route ordering evaluation and full candidate group feasibility."""

from __future__ import annotations

from datetime import datetime
from functools import lru_cache

from ridehive_ai.config.settings import FareConfig, MatchingConfig
from ridehive_ai.fare.model import check_savings_threshold, estimate_fare_paise, split_fare_paise
from ridehive_ai.geo.utils import haversine_m
from ridehive_ai.matching.constraints import (
    CandidateGroup,
    ExistingPool,
    RideRequest,
    check_blocklists,
    check_capacity,
    check_cooldown,
    check_women_only,
    choose_group_departure,
    detour_limit_minutes,
    intersect_time_windows,
)
from ridehive_ai.routing.provider import LatLng, RoutingProvider, RoutingSource

# Stop token: ("P", rider_index) or ("D", rider_index)
Stop = tuple[str, int]


@lru_cache(maxsize=8)
def generate_precedence_orderings(n_riders: int) -> tuple[tuple[Stop, ...], ...]:
    """Generate all (2n)! / 2^n precedence-valid pickup/drop-off orderings for n riders."""
    if n_riders <= 0:
        return ((),)
    results: list[tuple[Stop, ...]] = []
    picked = [False] * n_riders
    dropped = [False] * n_riders
    cur: list[Stop] = []

    def _dfs() -> None:
        if len(cur) == 2 * n_riders:
            results.append(tuple(cur))
            return
        for i in range(n_riders):
            if not picked[i]:
                picked[i] = True
                cur.append(("P", i))
                _dfs()
                cur.pop()
                picked[i] = False
            elif not dropped[i]:
                dropped[i] = True
                cur.append(("D", i))
                _dfs()
                cur.pop()
                dropped[i] = False

    _dfs()
    return tuple(results)


class RouteEvalOutcome:
    """Best feasible route ordering and per-rider metrics."""

    __slots__ = (
        "route_order",
        "total_duration_s",
        "total_distance_m",
        "detour_minutes",
        "routing_source",
    )

    def __init__(
        self,
        route_order: tuple[Stop, ...],
        total_duration_s: float,
        total_distance_m: float,
        detour_minutes: list[float],
        routing_source: RoutingSource,
    ) -> None:
        self.route_order = route_order
        self.total_duration_s = total_duration_s
        self.total_distance_m = total_distance_m
        self.detour_minutes = detour_minutes
        self.routing_source = routing_source


def evaluate_best_route(
    requests: list[RideRequest],
    routing: RoutingProvider,
    departure_ts: datetime,
    cfg: MatchingConfig,
) -> RouteEvalOutcome | None:
    """Evaluate precedence-valid orderings for <= max_group_size riders with pruning."""
    n = len(requests)
    if n == 0 or n > cfg.max_group_size:
        return None

    points: list[LatLng] = []
    for r in requests:
        points.append(r.origin)
        points.append(r.destination)

    matrix = routing.travel_matrix(points, departure_ts)
    dur_mat = matrix.durations_s
    dist_mat = matrix.distances_m

    detour_limits_s = [
        detour_limit_minutes(r.direct_duration_s, cfg) * 60.0 for r in requests
    ]
    direct_durs = [r.direct_duration_s for r in requests]
    dwell_s = float(cfg.pickup_dwell_seconds)

    # Symmetry breaking: if pickup P_i is within 10m of earlier P_j (j < i),
    # force P_j before P_i (zero extra distance/dwell). Same for co-located dropoffs.
    same_origin_prev: list[int | None] = [None] * n
    same_dest_prev: list[int | None] = [None] * n
    for i in range(n):
        for j in range(i):
            if dist_mat[2 * j][2 * i] <= 10.0:
                same_origin_prev[i] = j
            if dist_mat[2 * j + 1][2 * i + 1] <= 10.0:
                same_dest_prev[i] = j

    best_order: tuple[Stop, ...] | None = None
    best_total_dur = float("inf")
    best_total_dist = 0.0
    best_detours_min: list[float] = []

    orderings = generate_precedence_orderings(n)
    for order in orderings:
        elapsed_s = 0.0
        total_dist_m = 0.0
        pickup_times: list[float] = [0.0] * n
        dropoff_times: list[float] = [0.0] * n
        picked_seen = [False] * n
        dropped_seen = [False] * n
        pruned = False

        first_kind, first_r = order[0]
        if same_origin_prev[first_r] is not None:
            continue
        prev_idx = 2 * first_r
        picked_seen[first_r] = True

        for step_pos in range(1, len(order)):
            kind, r_i = order[step_pos]
            if kind == "P":
                req_prev = same_origin_prev[r_i]
                if req_prev is not None and not picked_seen[req_prev]:
                    pruned = True
                    break
                picked_seen[r_i] = True
                cur_idx = 2 * r_i
            else:
                req_prev = same_dest_prev[r_i]
                if req_prev is not None and not dropped_seen[req_prev]:
                    pruned = True
                    break
                dropped_seen[r_i] = True
                cur_idx = 2 * r_i + 1

            leg_dur = dur_mat[prev_idx][cur_idx]
            leg_dist = dist_mat[prev_idx][cur_idx]

            dwell = dwell_s if (kind == "P" and leg_dist > 10.0) else 0.0
            elapsed_s += leg_dur + dwell
            total_dist_m += leg_dist

            if elapsed_s >= best_total_dur:
                pruned = True
                break

            if kind == "P":
                pickup_times[r_i] = elapsed_s
            else:
                dropoff_times[r_i] = elapsed_s
                if (elapsed_s - pickup_times[r_i]) - direct_durs[r_i] > detour_limits_s[r_i] + 1e-6:
                    pruned = True
                    break

            prev_idx = cur_idx

        if pruned:
            continue

        if elapsed_s < best_total_dur:
            best_total_dur = elapsed_s
            best_total_dist = total_dist_m
            best_order = order
            best_detours_min = [
                max(0.0, (dropoff_times[i] - pickup_times[i]) - direct_durs[i]) / 60.0
                for i in range(n)
            ]

    if best_order is None:
        return None

    return RouteEvalOutcome(
        route_order=best_order,
        total_duration_s=best_total_dur,
        total_distance_m=best_total_dist,
        detour_minutes=best_detours_min,
        routing_source=matrix.routing_source,
    )


def enrich_request_direct_metrics(
    req: RideRequest,
    routing: RoutingProvider,
    fare_cfg: FareConfig,
) -> RideRequest:
    """Populate direct_duration_s, direct_distance_m, and solo_fare_paise if missing."""
    if req.direct_duration_s > 0 and req.solo_fare_paise > 0:
        return req
    summary = routing.route([req.origin, req.destination], req.preferred_departure)
    solo_paise = estimate_fare_paise(summary.distance_m, summary.duration_s, fare_cfg)
    return RideRequest(
        id=req.id,
        user_id=req.user_id,
        origin=req.origin,
        destination=req.destination,
        origin_name=req.origin_name,
        destination_name=req.destination_name,
        preferred_departure=req.preferred_departure,
        earliest_departure=req.earliest_departure,
        latest_departure=req.latest_departure,
        seats=req.seats,
        women_only_required=req.women_only_required,
        women_only_eligible=req.women_only_eligible,
        direction=req.direction,
        hotspot_id=req.hotspot_id,
        blocked_user_ids=req.blocked_user_ids,
        cooldown_group_hashes=req.cooldown_group_hashes,
        direct_duration_s=summary.duration_s,
        direct_distance_m=summary.distance_m,
        solo_fare_paise=solo_paise,
    )


def evaluate_group_feasibility(
    requests: list[RideRequest],
    routing: RoutingProvider,
    matching_cfg: MatchingConfig,
    fare_cfg: FareConfig,
    capacity: int | None = None,
    existing_pool: ExistingPool | None = None,
    route_cache: dict[tuple[str, ...], RouteEvalOutcome | None] | None = None,
) -> CandidateGroup | None:
    """Check all feasibility rules (Section 8.2) and compute group value."""
    all_members: list[RideRequest] = (
        list(existing_pool.members) + requests if existing_pool else requests
    )
    n = len(all_members)
    if n < 2 or n > matching_cfg.max_group_size:
        return None

    cap = capacity if capacity is not None else (
        existing_pool.capacity if existing_pool else matching_cfg.capacity_default
    )
    if not check_capacity(all_members, cap):
        return None

    wo_ok, women_only = check_women_only(requests, existing_pool)
    if not wo_ok:
        return None

    if not check_blocklists(all_members):
        return None

    if not check_cooldown(all_members):
        return None

    pool_win = (existing_pool.window_start, existing_pool.window_end) if existing_pool else None
    win = intersect_time_windows(all_members, pool_window=pool_win)
    if win is None:
        return None

    departure_ts = (
        existing_pool.departs_at
        if existing_pool is not None and win[0] <= existing_pool.departs_at <= win[1]
        else choose_group_departure(all_members, win[0], win[1])
    )

    # Rough spatial sanity: avoid checking routes where pairwise origins & destinations are huge
    if len(all_members) == 2:
        r0, r1 = all_members[0], all_members[1]
        o_gap_km = haversine_m(r0.origin.lat, r0.origin.lng, r1.origin.lat, r1.origin.lng) / 1000.0
        d_gap_km = (
            haversine_m(
                r0.destination.lat, r0.destination.lng, r1.destination.lat, r1.destination.lng
            )
            / 1000.0
        )
        if o_gap_km > matching_cfg.pair_proximity_km and d_gap_km > matching_cfg.pair_proximity_km:
            return None

    enriched = [enrich_request_direct_metrics(r, routing, fare_cfg) for r in all_members]
    cache_key = tuple(sorted(r.id for r in enriched))
    if route_cache is not None and cache_key in route_cache:
        outcome = route_cache[cache_key]
    else:
        outcome = evaluate_best_route(enriched, routing, departure_ts, matching_cfg)
        if route_cache is not None:
            route_cache[cache_key] = outcome

    if outcome is None:
        return None

    total_fare_paise = estimate_fare_paise(
        outcome.total_distance_m, outcome.total_duration_s, fare_cfg
    )
    solo_fares = [r.solo_fare_paise for r in enriched]
    if total_fare_paise > sum(solo_fares):
        return None

    shares = split_fare_paise(total_fare_paise, solo_fares, strategy=matching_cfg.split_strategy)
    if not check_savings_threshold(
        solo_fares,
        shares,
        min_saving_inr=matching_cfg.min_saving_inr,
        min_saving_pct=matching_cfg.min_saving_pct,
    ):
        return None

    detours_map: dict[str, float] = {}
    shifts_map: dict[str, float] = {}
    shares_map: dict[str, int] = {}
    savings_map: dict[str, int] = {}
    total_value = matching_cfg.delta_match_bonus * n

    for idx, r in enumerate(enriched):
        detour_min = outcome.detour_minutes[idx]
        shift_min = abs((departure_ts - r.preferred_departure).total_seconds()) / 60.0
        saving_paise = r.solo_fare_paise - shares[idx]
        saving_inr = saving_paise / 100.0

        detours_map[r.id] = round(detour_min, 2)
        shifts_map[r.id] = round(shift_min, 2)
        shares_map[r.id] = shares[idx]
        savings_map[r.id] = saving_paise

        total_value += (
            matching_cfg.alpha_saving * saving_inr
            - matching_cfg.beta_detour * detour_min
            - matching_cfg.gamma_shift * shift_min
        )

    if total_value <= 0:
        return None

    req_ids = tuple(sorted(r.id for r in requests))
    pool_prefix = f"pool:{existing_pool.id}:" if existing_pool else "new:"
    group_key = pool_prefix + ",".join(req_ids)

    return CandidateGroup(
        group_key=group_key,
        request_ids=req_ids,
        existing_pool_id=existing_pool.id if existing_pool else None,
        departure_ts=departure_ts,
        route_order=outcome.route_order,
        total_duration_s=outcome.total_duration_s,
        total_distance_m=outcome.total_distance_m,
        total_fare_paise=total_fare_paise,
        member_detour_minutes=detours_map,
        member_shift_minutes=shifts_map,
        member_share_paise=shares_map,
        member_saving_paise=savings_map,
        women_only=women_only,
        value=total_value,
        routing_source=outcome.routing_source,
    )
