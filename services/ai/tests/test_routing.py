"""Unit tests for OSRM routing provider, caching, and flagged fallback."""

from __future__ import annotations

from datetime import UTC, datetime

import httpx

from ridehive_ai.config.settings import RoutingConfig
from ridehive_ai.routing.provider import (
    HaversineRoutingProvider,
    LatLng,
    OSRMRoutingProvider,
    time_of_day_band,
)


def test_haversine_fallback_tags_source() -> None:
    provider = HaversineRoutingProvider(
        RoutingConfig(fallback_circuity=1.35, fallback_speed_kmh=35.0)
    )
    pts = [LatLng(28.24765, 76.81395), LatLng(28.45927, 77.07268)]
    res = provider.travel_matrix(pts, datetime(2026, 12, 5, 10, 0, tzinfo=UTC))
    assert res.routing_source == "fallback"
    assert res.durations_s[0][0] == 0.0
    assert res.distances_m[0][1] > 30_000
    assert res.durations_s[0][1] > 0.0

    route_res = provider.route(pts)
    assert route_res.routing_source == "fallback"
    assert route_res.distance_m == res.distances_m[0][1]


def test_osrm_table_caches_by_rounded_coords_and_band() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if "/table/" in request.url.path:
            return httpx.Response(
                200,
                json={
                    "code": "Ok",
                    "durations": [[0.0, 1800.0], [1820.0, 0.0]],
                    "distances": [[0.0, 38000.0], [38100.0, 0.0]],
                },
            )
        return httpx.Response(
            200, json={"code": "Ok", "routes": [{"duration": 1800.0, "distance": 38000.0}]}
        )

    client = httpx.Client(transport=httpx.MockTransport(handler))
    provider = OSRMRoutingProvider(
        "http://osrm.local", RoutingConfig(cache_ttl_seconds=3600), client=client
    )

    pts = [LatLng(28.247651, 76.813951), LatLng(28.459271, 77.072681)]
    ts_morning = datetime(2026, 12, 5, 3, 30, tzinfo=UTC)  # 09:00 IST -> morning_peak
    assert time_of_day_band(ts_morning) == "morning_peak"

    r1 = provider.travel_matrix(pts, ts_morning)
    assert r1.routing_source == "osrm"
    assert calls == 1

    # Coordinates within ~1m round to same 4-decimal key and hit cache
    pts_nearby = [LatLng(28.247654, 76.813954), LatLng(28.459274, 77.072684)]
    r2 = provider.travel_matrix(pts_nearby, ts_morning)
    assert r2.routing_source == "osrm"
    assert calls == 1

    # Different IST time band misses cache and calls OSRM again
    ts_night = datetime(2026, 12, 5, 18, 30, tzinfo=UTC)  # 00:00 IST -> night
    assert time_of_day_band(ts_night) == "night"
    r3 = provider.travel_matrix(pts, ts_night)
    assert r3.routing_source == "osrm"
    assert calls == 2


def test_osrm_failure_degrades_safely_to_flagged_fallback() -> None:
    def failing_handler(_: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused")

    client = httpx.Client(transport=httpx.MockTransport(failing_handler))
    provider = OSRMRoutingProvider("http://osrm.local", client=client)
    pts = [LatLng(28.24765, 76.81395), LatLng(28.55616, 77.08638)]

    res = provider.travel_matrix(pts, datetime(2026, 12, 5, 10, 0, tzinfo=UTC))
    assert res.routing_source == "fallback"
    assert res.distances_m[0][1] > 0

    route_res = provider.route(pts)
    assert route_res.routing_source == "fallback"
    assert provider.check_health() is False
