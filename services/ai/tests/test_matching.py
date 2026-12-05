"""Unit, property-based, cross-check, and batch-performance tests for matching engine."""

from __future__ import annotations

import random
import time
from datetime import UTC, datetime, timedelta

from hypothesis import given, settings
from hypothesis import strategies as st

from ridehive_ai.config.settings import FareConfig, MatchingConfig
from ridehive_ai.matching.constraints import ExistingPool, RideRequest, detour_limit_minutes
from ridehive_ai.matching.packing import (
    evaluate_insertion,
    solve_exhaustive_for_test,
    solve_greedy,
    solve_set_packing,
)
from ridehive_ai.matching.route_eval import (
    enrich_request_direct_metrics,
    evaluate_group_feasibility,
    generate_precedence_orderings,
)
from ridehive_ai.matching.shareability import enumerate_candidate_groups
from ridehive_ai.routing.provider import HaversineRoutingProvider, LatLng

BMU = LatLng(28.24765, 76.81395)
HUDA = LatLng(28.45927, 77.07268)
IFFCO = LatLng(28.47214, 77.07255)
IGI_T3 = LatLng(28.55616, 77.08638)
FAR_SOUTH = LatLng(28.05000, 76.60000)


def _make_req(
    rid: str,
    uid: str,
    origin: LatLng = BMU,
    dest: LatLng = HUDA,
    offset_min: int = 0,
    flex_min: int = 20,
    seats: int = 1,
    women_only_required: bool = False,
    women_only_eligible: bool = True,
    blocked: frozenset[str] = frozenset(),
) -> RideRequest:
    base = datetime(2026, 12, 6, 11, 30, tzinfo=UTC)  # 17:00 IST
    pref = base + timedelta(minutes=offset_min)
    return RideRequest(
        id=rid,
        user_id=uid,
        origin=origin,
        destination=dest,
        origin_name="Origin",
        destination_name="Dest",
        preferred_departure=pref,
        earliest_departure=pref - timedelta(minutes=flex_min),
        latest_departure=pref + timedelta(minutes=flex_min),
        seats=seats,
        women_only_required=women_only_required,
        women_only_eligible=women_only_eligible,
        direction="from_campus",
        blocked_user_ids=blocked,
    )


def test_precedence_valid_ordering_counts() -> None:
    assert len(generate_precedence_orderings(2)) == 6
    assert len(generate_precedence_orderings(3)) == 90
    assert len(generate_precedence_orderings(4)) == 2520


def test_women_only_hard_constraint_and_blocklist() -> None:
    routing = HaversineRoutingProvider()
    mcfg = MatchingConfig()
    fcfg = FareConfig()

    r_wo = _make_req("r1", "u1", women_only_required=True, women_only_eligible=True)
    r_ineligible = _make_req("r2", "u2", women_only_required=False, women_only_eligible=False)
    r_eligible = _make_req("r3", "u3", women_only_required=False, women_only_eligible=True)

    assert evaluate_group_feasibility([r_wo, r_ineligible], routing, mcfg, fcfg) is None

    grp = evaluate_group_feasibility([r_wo, r_eligible], routing, mcfg, fcfg)
    assert grp is not None
    assert grp.women_only is True

    # Blocklist check
    r_blocked = _make_req("r4", "u4", women_only_eligible=True, blocked=frozenset({"u1"}))
    assert evaluate_group_feasibility([r_wo, r_blocked], routing, mcfg, fcfg) is None


def test_detour_limit_and_existing_pool_insertion() -> None:
    routing = HaversineRoutingProvider()
    mcfg = MatchingConfig(max_detour_minutes=10.0, max_detour_pct=0.25)
    fcfg = FareConfig()

    # Large detour in opposite direction fails feasibility
    r1 = _make_req("r1", "u1", origin=BMU, dest=HUDA)
    r_opp = _make_req("r_opp", "u_opp", origin=BMU, dest=FAR_SOUTH)
    assert evaluate_group_feasibility([r1, r_opp], routing, mcfg, fcfg) is None

    # Compatible rider along same corridor inserts into existing open pool
    existing_member = enrich_request_direct_metrics(
        _make_req("m1", "u_host", origin=BMU, dest=HUDA), routing, fcfg
    )
    pool = ExistingPool(
        id="p1",
        origin_name="BMU Gate",
        destination_name="HUDA Metro",
        origin=BMU,
        destination=HUDA,
        departs_at=existing_member.preferred_departure,
        window_start=existing_member.earliest_departure,
        window_end=existing_member.latest_departure,
        capacity=4,
        seats_taken=1,
        women_only=False,
        origin_kind="user_created",
        direction="from_campus",
        members=(existing_member,),
    )
    r_new = _make_req("r2", "u2", origin=BMU, dest=IFFCO)
    insertions = evaluate_insertion(r_new, [pool], routing, mcfg, fcfg)
    assert len(insertions) == 1
    assert insertions[0].existing_pool_id == "p1"
    assert insertions[0].member_saving_paise["r2"] > 0


@given(
    n_reqs=st.integers(min_value=2, max_value=8),
    seed=st.integers(min_value=1, max_value=10_000),
)
@settings(max_examples=40, deadline=None)
def test_property_matching_invariants_and_ilp_exhaustive_crosscheck(n_reqs: int, seed: int) -> None:
    rng = random.Random(seed)
    routing = HaversineRoutingProvider()
    mcfg = MatchingConfig()
    fcfg = FareConfig()

    destinations = [HUDA, IFFCO, IGI_T3, LatLng(28.48197, 77.09312)]
    reqs: list[RideRequest] = []
    for i in range(n_reqs):
        dest = rng.choice(destinations)
        jitter_lat = dest.lat + rng.uniform(-0.015, 0.015)
        jitter_lng = dest.lng + rng.uniform(-0.015, 0.015)
        eligible = rng.choice([True, False])
        wo_req = eligible and rng.random() < 0.25
        offset = rng.randint(-20, 20)
        flex = rng.choice([15, 30, 45])
        seats = rng.choices([1, 2], weights=[0.85, 0.15])[0]
        r = _make_req(
            rid=f"r_{i}",
            uid=f"u_{i}",
            origin=BMU,
            dest=LatLng(jitter_lat, jitter_lng),
            offset_min=offset,
            flex_min=flex,
            seats=seats,
            women_only_required=wo_req,
            women_only_eligible=eligible,
        )
        reqs.append(enrich_request_direct_metrics(r, routing, fcfg))

    groups = enumerate_candidate_groups(reqs, routing, mcfg, fcfg)
    req_map = {r.id: r for r in reqs}

    # Verify all candidate groups satisfy every hard invariant
    for g in groups:
        members = [req_map[rid] for rid in g.request_ids]
        assert sum(m.seats for m in members) <= mcfg.capacity_default
        assert all(m.earliest_departure <= g.departure_ts <= m.latest_departure for m in members)
        for m in members:
            limit = detour_limit_minutes(m.direct_duration_s, mcfg)
            assert g.member_detour_minutes[m.id] <= limit + 1e-4
        if g.women_only:
            assert all(m.women_only_eligible for m in members)
        if any(m.women_only_required for m in members):
            assert g.women_only

    ilp = solve_set_packing(groups, time_limit_seconds=mcfg.solver_time_limit_seconds)
    _, greedy_val = solve_greedy(groups)
    _, exhaustive_val = solve_exhaustive_for_test(groups)

    # Disjointness invariant
    seen_reqs: set[str] = set()
    for g in ilp.selected_groups:
        for rid in g.request_ids:
            assert rid not in seen_reqs
            seen_reqs.add(rid)

    # Optimality cross-check against greedy and exhaustive exact search
    assert ilp.total_value + 1e-6 >= greedy_val
    assert abs(ilp.total_value - exhaustive_val) < 1e-3


def test_batch_300_requests_performance_under_solver_limit() -> None:
    rng = random.Random(42)
    routing = HaversineRoutingProvider()
    mcfg = MatchingConfig(solver_time_limit_seconds=5.0)
    fcfg = FareConfig()

    destinations = [HUDA, IFFCO, IGI_T3, LatLng(28.48197, 77.09312)]
    reqs: list[RideRequest] = []
    for i in range(300):
        dest = rng.choice(destinations)
        r = _make_req(
            rid=f"req_{i:03d}",
            uid=f"user_{i:03d}",
            origin=BMU,
            dest=LatLng(
                dest.lat + rng.uniform(-0.008, 0.008), dest.lng + rng.uniform(-0.008, 0.008)
            ),
            offset_min=rng.randint(-120, 120),
            flex_min=rng.choice([15, 30, 45]),
            women_only_eligible=(i % 2 == 0),
            women_only_required=(i % 10 == 0),
        )
        reqs.append(enrich_request_direct_metrics(r, routing, fcfg))

    t0 = time.perf_counter()
    groups = enumerate_candidate_groups(reqs, routing, mcfg, fcfg)
    res = solve_set_packing(groups, time_limit_seconds=mcfg.solver_time_limit_seconds)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    assert len(groups) > 0
    assert len(res.selected_groups) > 0
    assert res.runtime_ms <= int(mcfg.solver_time_limit_seconds * 1000) + 500
    assert elapsed_ms < 8500.0
