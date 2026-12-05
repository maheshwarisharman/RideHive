"""Counterfactual shift evaluation and nudge candidate generation (Section 8.5 & 9.2)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from ridehive_ai.config.settings import FareConfig, MatchingConfig, NudgeConfig
from ridehive_ai.geo.utils import Direction
from ridehive_ai.matching.constraints import ExistingPool, RideRequest, shifted_request
from ridehive_ai.matching.packing import evaluate_insertion
from ridehive_ai.matching.route_eval import enrich_request_direct_metrics
from ridehive_ai.nudges.params import NudgePayload, NudgeStateEndpoint, NudgeType
from ridehive_ai.routing.provider import RoutingProvider


@dataclass(frozen=True, slots=True)
class NudgeCandidate:
    user_id: str
    nudge_type: NudgeType
    pool_id: str
    request_id: str | None
    hotspot_id: str | None
    direction: Direction
    departure_at: datetime
    dedupe_key: str
    payload: NudgePayload


def evaluate_shift_nudge(
    request: RideRequest,
    candidate_pools: list[ExistingPool],
    routing: RoutingProvider,
    matching_cfg: MatchingConfig,
    fare_cfg: FareConfig,
    nudge_cfg: NudgeConfig,
    current_pool: ExistingPool | None = None,
    current_share_paise: int | None = None,
    model_version_id: str | None = None,
) -> NudgeCandidate | None:
    """Evaluate shift options s in nudge_cfg.shift_options_minutes and return best nudge."""
    enriched_req = enrich_request_direct_metrics(request, routing, fare_cfg)
    baseline_share_paise = (
        current_share_paise if current_share_paise is not None else enriched_req.solo_fare_paise
    )
    baseline_group_size = current_pool.seats_taken if current_pool else 1
    baseline_pool_id = current_pool.id if current_pool else None

    best_cand: NudgeCandidate | None = None
    best_saving_paise = 0
    best_abs_shift = 10**9

    for shift_min in nudge_cfg.shift_options_minutes:
        if abs(shift_min) > nudge_cfg.max_nudge_shift_minutes or shift_min == 0:
            continue
        shifted = shifted_request(enriched_req, shift_min)
        feasible_groups = evaluate_insertion(
            shifted,
            candidate_pools=[
                p for p in candidate_pools if current_pool is None or p.id != current_pool.id
            ],
            routing=routing,
            matching_cfg=matching_cfg,
            fare_cfg=fare_cfg,
        )
        for grp in feasible_groups:
            if grp.routing_source == "fallback" and not matching_cfg.allow_fallback_proposals:
                continue
            new_share_paise = grp.member_share_paise.get(shifted.id, grp.total_fare_paise)
            saving_paise = baseline_share_paise - new_share_paise
            saving_inr = saving_paise / 100.0
            saving_pct = (
                saving_paise / float(baseline_share_paise) if baseline_share_paise > 0 else 0.0
            )

            if saving_inr < nudge_cfg.min_saving_inr or saving_pct < nudge_cfg.min_saving_pct:
                continue

            pool_obj = next(
                (p for p in candidate_pools if p.id == grp.existing_pool_id), None
            )
            new_group_size = (pool_obj.seats_taken if pool_obj else 1) + shifted.seats
            detour_min = int(round(grp.member_detour_minutes.get(shifted.id, 0.0)))

            if saving_paise > best_saving_paise or (
                saving_paise == best_saving_paise and abs(shift_min) < best_abs_shift
            ):
                best_saving_paise = saving_paise
                best_abs_shift = abs(shift_min)
                target_pool_id = grp.existing_pool_id or ""
                payload = NudgePayload(
                    type="shift_departure",
                    from_state=NudgeStateEndpoint(
                        pool_id=baseline_pool_id,
                        departure_at=enriched_req.preferred_departure,
                        group_size=baseline_group_size,
                        share_inr=int(round(baseline_share_paise / 100.0)),
                    ),
                    to_state=NudgeStateEndpoint(
                        pool_id=target_pool_id,
                        departure_at=grp.departure_ts,
                        group_size=new_group_size,
                        share_inr=int(round(new_share_paise / 100.0)),
                    ),
                    destination_name=enriched_req.destination_name,
                    shift_minutes=shift_min,
                    saving_inr=int(round(saving_inr)),
                    saving_pct=int(round(saving_pct * 100.0)),
                    detour_minutes=detour_min,
                    estimate=True,
                    algo_version=nudge_cfg.algo_version,
                    model_version_id=model_version_id,
                )
                best_cand = NudgeCandidate(
                    user_id=enriched_req.user_id,
                    nudge_type="shift_departure",
                    pool_id=target_pool_id,
                    request_id=enriched_req.id,
                    hotspot_id=enriched_req.hotspot_id,
                    direction=enriched_req.direction,
                    departure_at=grp.departure_ts,
                    dedupe_key=f"shift:{enriched_req.id}:{target_pool_id}:{shift_min}",
                    payload=payload,
                )

    return best_cand


def build_invite_to_open_pool_nudge(
    request: RideRequest,
    pool: ExistingPool,
    routing: RoutingProvider,
    matching_cfg: MatchingConfig,
    fare_cfg: FareConfig,
    nudge_cfg: NudgeConfig,
    model_version_id: str | None = None,
) -> NudgeCandidate | None:
    """Invite an open request into a compatible open pool with free seats (no time shift)."""
    enriched_req = enrich_request_direct_metrics(request, routing, fare_cfg)
    insertions = evaluate_insertion(
        enriched_req, [pool], routing=routing, matching_cfg=matching_cfg, fare_cfg=fare_cfg
    )
    if not insertions:
        return None
    grp = insertions[0]
    if grp.routing_source == "fallback" and not matching_cfg.allow_fallback_proposals:
        return None
    new_share_paise = grp.member_share_paise.get(enriched_req.id, grp.total_fare_paise)
    saving_paise = enriched_req.solo_fare_paise - new_share_paise
    saving_pct = (
        saving_paise / float(enriched_req.solo_fare_paise)
        if enriched_req.solo_fare_paise > 0
        else 0.0
    )
    if saving_paise <= 0:
        return None

    payload = NudgePayload(
        type="invite_to_open_pool",
        from_state=NudgeStateEndpoint(
            pool_id=None,
            departure_at=enriched_req.preferred_departure,
            group_size=1,
            share_inr=int(round(enriched_req.solo_fare_paise / 100.0)),
        ),
        to_state=NudgeStateEndpoint(
            pool_id=pool.id,
            departure_at=grp.departure_ts,
            group_size=pool.seats_taken + enriched_req.seats,
            share_inr=int(round(new_share_paise / 100.0)),
        ),
        destination_name=pool.destination_name,
        shift_minutes=0,
        saving_inr=int(round(saving_paise / 100.0)),
        saving_pct=int(round(saving_pct * 100.0)),
        detour_minutes=int(round(grp.member_detour_minutes.get(enriched_req.id, 0.0))),
        estimate=True,
        algo_version=nudge_cfg.algo_version,
        model_version_id=model_version_id,
    )
    return NudgeCandidate(
        user_id=enriched_req.user_id,
        nudge_type="invite_to_open_pool",
        pool_id=pool.id,
        request_id=enriched_req.id,
        hotspot_id=pool.hotspot_id,
        direction=pool.direction,
        departure_at=grp.departure_ts,
        dedupe_key=f"invite:{enriched_req.id}:{pool.id}",
        payload=payload,
    )


def build_join_suggested_nudge(
    user_id: str,
    pool_id: str,
    destination_name: str,
    departure_at: datetime,
    seats_taken: int,
    capacity: int,
    total_fare_paise: int,
    hotspot_id: str | None,
    direction: Direction,
    nudge_cfg: NudgeConfig,
    model_version_id: str | None = None,
) -> NudgeCandidate:
    """Create a join_suggested_pool nudge showing ONLY live counts and estimated shares."""
    solo_inr = int(round(total_fare_paise / 100.0))
    after_riders = max(1, seats_taken + 1)
    est_share_inr = int(round((total_fare_paise / max(after_riders, min(capacity, 2))) / 100.0))
    saving_inr = max(0, solo_inr - est_share_inr)
    saving_pct = int(round((saving_inr / solo_inr) * 100.0)) if solo_inr > 0 else 0

    payload = NudgePayload(
        type="join_suggested_pool",
        from_state=NudgeStateEndpoint(
            pool_id=None,
            departure_at=departure_at,
            group_size=1,
            share_inr=solo_inr,
        ),
        to_state=NudgeStateEndpoint(
            pool_id=pool_id,
            departure_at=departure_at,
            group_size=seats_taken,  # Honest live member count (0 if still suggested!)
            share_inr=est_share_inr,
        ),
        destination_name=destination_name,
        shift_minutes=0,
        saving_inr=saving_inr,
        saving_pct=saving_pct,
        detour_minutes=0,
        estimate=True,
        algo_version=nudge_cfg.algo_version,
        model_version_id=model_version_id,
    )
    return NudgeCandidate(
        user_id=user_id,
        nudge_type="join_suggested_pool",
        pool_id=pool_id,
        request_id=None,
        hotspot_id=hotspot_id,
        direction=direction,
        departure_at=departure_at,
        dedupe_key=f"suggested:{user_id}:{pool_id}",
        payload=payload,
    )
