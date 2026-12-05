"""Unit tests for proactive pool formation, bootstrap guard, shift nudges, and nudge policy."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta

import httpx

from ridehive_ai.config.settings import FareConfig, MatchingConfig, NudgeConfig
from ridehive_ai.jobs.proactive import combine_window_lambda, rank_audience_candidates
from ridehive_ai.matching.constraints import ExistingPool, RideRequest
from ridehive_ai.matching.route_eval import enrich_request_direct_metrics
from ridehive_ai.nudges.candidates import evaluate_shift_nudge
from ridehive_ai.nudges.delivery import send_expo_push_batch
from ridehive_ai.nudges.policy import (
    UserNudgePolicyState,
    compute_nudge_expiry,
    evaluate_nudge_policy,
    is_quiet_hours_ist,
)
from ridehive_ai.routing.provider import HaversineRoutingProvider, LatLng

BMU = LatLng(28.24765, 76.81395)
HUDA = LatLng(28.45927, 77.07268)


def test_proactive_window_lambda_and_bootstrap_guard() -> None:
    lambdas = [0.4, 0.9, 1.1, 0.5, 0.2]
    assert abs(combine_window_lambda(lambdas, center_idx=2, radius_buckets=1) - 2.5) < 1e-9

    candidates = [
        {
            "user_id": "u_no_signal",
            "past_matching_requests": 0,
            "has_active_request": False,
            "recency_weighted_freq": 3.0,
            "women_only_eligible": True,
        },
        {
            "user_id": "u_real_signal",
            "past_matching_requests": 2,
            "has_active_request": False,
            "recency_weighted_freq": 2.0,
            "women_only_eligible": False,
        },
        {
            "user_id": "u_active_req",
            "past_matching_requests": 0,
            "has_active_request": True,
            "recency_weighted_freq": 0.5,
            "women_only_eligible": True,
        },
    ]

    # Bootstrap guard ON during synthetic phase: u_no_signal MUST be excluded
    ranked_synth = rank_audience_candidates(
        candidates, data_source="synthetic", pool_women_only=False
    )
    ids_synth = [r.user_id for r in ranked_synth]
    assert "u_no_signal" not in ids_synth
    assert ids_synth == ["u_active_req", "u_real_signal"]

    # Women-only pool filters out ineligible users
    ranked_wo = rank_audience_candidates(candidates, data_source="real", pool_women_only=True)
    assert all(r.women_only_eligible for r in ranked_wo)


def test_counterfactual_shift_nudge_generation() -> None:
    routing = HaversineRoutingProvider()
    mcfg = MatchingConfig()
    fcfg = FareConfig()
    ncfg = NudgeConfig(min_saving_inr=25.0, min_saving_pct=0.15)

    # Rider wants 17:00 IST (±10m), existing pool of 2 leaves at 17:15 IST (±10m)
    t_1700 = datetime(2026, 12, 6, 11, 30, tzinfo=UTC)
    t_1715 = t_1700 + timedelta(minutes=15)

    m1 = enrich_request_direct_metrics(
        RideRequest(
            id="m1",
            user_id="u_h",
            origin=BMU,
            destination=HUDA,
            origin_name="BMU",
            destination_name="HUDA",
            preferred_departure=t_1715,
            earliest_departure=t_1715 - timedelta(minutes=10),
            latest_departure=t_1715 + timedelta(minutes=10),
        ),
        routing,
        fcfg,
    )
    m2 = enrich_request_direct_metrics(
        RideRequest(
            id="m2",
            user_id="u_m",
            origin=BMU,
            destination=HUDA,
            origin_name="BMU",
            destination_name="HUDA",
            preferred_departure=t_1715,
            earliest_departure=t_1715 - timedelta(minutes=10),
            latest_departure=t_1715 + timedelta(minutes=10),
        ),
        routing,
        fcfg,
    )
    pool = ExistingPool(
        id="pool_1715",
        origin_name="BMU",
        destination_name="HUDA Metro",
        origin=BMU,
        destination=HUDA,
        departs_at=t_1715,
        window_start=t_1715 - timedelta(minutes=10),
        window_end=t_1715 + timedelta(minutes=10),
        capacity=4,
        seats_taken=2,
        women_only=False,
        origin_kind="user_created",
        direction="from_campus",
        members=(m1, m2),
    )

    req = RideRequest(
        id="r_shift",
        user_id="u_shift",
        origin=BMU,
        destination=HUDA,
        origin_name="BMU",
        destination_name="HUDA Metro",
        preferred_departure=t_1700,
        earliest_departure=t_1700 - timedelta(minutes=10),
        latest_departure=t_1700 + timedelta(minutes=10),
        direction="from_campus",
        hotspot_id="huda",
    )
    # Without shift, [16:50, 17:10] and [17:05, 17:25] overlap at 17:05-17:10,
    # Wait: make pool window tight [17:12, 17:25] so shift=+15 is strictly required!
    pool_tight = replace(
        pool,
        window_start=t_1715 - timedelta(minutes=3),
        window_end=t_1715 + timedelta(minutes=10),
    )
    # Fallback routing refused unless explicitly allowed
    assert evaluate_shift_nudge(req, [pool_tight], routing, mcfg, fcfg, ncfg) is None

    mcfg_allow = MatchingConfig(allow_fallback_proposals=True)
    cand = evaluate_shift_nudge(req, [pool_tight], routing, mcfg_allow, fcfg, ncfg)
    assert cand is not None
    assert cand.nudge_type == "shift_departure"
    assert cand.payload.shift_minutes == 15
    assert cand.payload.saving_inr >= 25
    assert cand.payload.saving_pct >= 15
    assert cand.payload.estimate is True
    assert cand.payload.to_state.group_size == 3


def test_nudge_policy_caps_quiet_hours_cooldown_suppression_expiry() -> None:
    cfg = NudgeConfig()
    # 2026-12-06 17:00 UTC == 22:30 IST -> Quiet hours!
    quiet_utc = datetime(2026, 12, 6, 17, 0, tzinfo=UTC)
    assert is_quiet_hours_ist(quiet_utc, cfg) is True
    # 2026-12-06 05:00 UTC == 10:30 IST -> Active hours!
    day_utc = datetime(2026, 12, 6, 5, 0, tzinfo=UTC)
    assert is_quiet_hours_ist(day_utc, cfg) is False

    dep = day_utc + timedelta(hours=4)
    exp = compute_nudge_expiry(day_utc, dep, cfg)
    assert exp == day_utc + timedelta(hours=2)

    dep_soon = day_utc + timedelta(minutes=90)
    assert compute_nudge_expiry(day_utc, dep_soon, cfg) == dep_soon - timedelta(minutes=45)

    # Quiet hours allows in-app, blocks push
    d_quiet = evaluate_nudge_policy(
        "shift_departure", "huda", "from_campus", "k1", quiet_utc + timedelta(hours=3),
        quiet_utc, UserNudgePolicyState(), cfg
    )
    assert d_quiet.allow_in_app is True and d_quiet.allow_push is False

    # Daily push cap blocks push
    d_cap = evaluate_nudge_policy(
        "shift_departure", "huda", "from_campus", "k1", dep,
        day_utc, UserNudgePolicyState(pushes_sent_today_ist=2), cfg
    )
    assert d_cap.allow_in_app is True and d_cap.allow_push is False

    # Cooldown blocks both
    last_sent = {("huda", "from_campus"): day_utc - timedelta(hours=2)}
    d_cd = evaluate_nudge_policy(
        "shift_departure",
        "huda",
        "from_campus",
        "k1",
        dep,
        day_utc,
        UserNudgePolicyState(last_route_nudge_at=last_sent),
        cfg,
    )
    assert d_cd.allow_in_app is False

    # Suppressed route blocks
    d_sup = evaluate_nudge_policy(
        "shift_departure", "huda", "from_campus", "k1", dep,
        day_utc, UserNudgePolicyState(suppressed_routes=frozenset({("huda", "from_campus")})), cfg
    )
    assert d_sup.allow_in_app is False

    # Dismissed dedupe key blocks
    d_ded = evaluate_nudge_policy(
        "shift_departure", "huda", "from_campus", "k1", dep,
        day_utc, UserNudgePolicyState(dismissed_dedupe_keys=frozenset({"k1"})), cfg
    )
    assert d_ded.allow_in_app is False


def test_expo_push_batch_detects_invalid_tokens() -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "data": [
                    {"status": "ok", "id": "ticket-1"},
                    {"status": "error", "details": {"error": "DeviceNotRegistered"}},
                ]
            },
        )

    client = httpx.Client(transport=httpx.MockTransport(handler))
    from ridehive_ai.config.settings import EnvSettings

    res = send_expo_push_batch(
        [{"to": "ExponentPushToken[ok]"}, {"to": "ExponentPushToken[dead]"}],
        EnvSettings(),
        client=client,
    )
    assert res["ticket-1"] == "ExponentPushToken[ok]"
    assert res["INVALID:ExponentPushToken[dead]"] == "ExponentPushToken[dead]"
