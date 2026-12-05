"""Routing provider abstraction, OSRM HTTP client, TTL cache, and flagged haversine fallback."""

from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import datetime
from typing import Literal, Protocol

import httpx

from ridehive_ai.config.settings import RoutingConfig
from ridehive_ai.geo.utils import haversine_m, to_ist
from ridehive_ai.logging_config import get_logger

logger = get_logger(__name__)

RoutingSource = Literal["osrm", "fallback"]


@dataclass(frozen=True, slots=True)
class LatLng:
    lat: float
    lng: float

    def rounded_key(self) -> tuple[float, float]:
        """Round to 4 decimal places (~11 m) for cache keys."""
        return (round(self.lat, 4), round(self.lng, 4))


@dataclass(frozen=True, slots=True)
class TravelMatrixResult:
    durations_s: list[list[float]]
    distances_m: list[list[float]]
    routing_source: RoutingSource


@dataclass(frozen=True, slots=True)
class RouteSummary:
    duration_s: float
    distance_m: float
    routing_source: RoutingSource


class RoutingProvider(Protocol):
    """Protocol for travel matrix and point-sequence route calculations."""

    def travel_matrix(
        self, points: list[LatLng], departure_ts: datetime
    ) -> TravelMatrixResult: ...

    def route(
        self, points: list[LatLng], departure_ts: datetime | None = None
    ) -> RouteSummary: ...

    def check_health(self) -> bool: ...


def time_of_day_band(departure_ts: datetime) -> str:
    """Bucket IST hour into coarse static travel-time bands."""
    hour = to_ist(departure_ts).hour
    if 7 <= hour < 11:
        return "morning_peak"
    if 11 <= hour < 17:
        return "midday"
    if 17 <= hour < 22:
        return "evening_peak"
    return "night"


class HaversineRoutingProvider:
    """Fallback / test routing using haversine * circuity at fixed speed."""

    def __init__(self, cfg: RoutingConfig | None = None) -> None:
        self.cfg = cfg or RoutingConfig()

    def _pair_dist_dur(self, a: LatLng, b: LatLng) -> tuple[float, float]:
        if a.lat == b.lat and a.lng == b.lng:
            return 0.0, 0.0
        dist_m = haversine_m(a.lat, a.lng, b.lat, b.lng) * self.cfg.fallback_circuity
        speed_mps = (self.cfg.fallback_speed_kmh * 1000.0) / 3600.0
        dur_s = dist_m / speed_mps
        return dur_s, dist_m

    def travel_matrix(self, points: list[LatLng], departure_ts: datetime) -> TravelMatrixResult:
        n = len(points)
        durations: list[list[float]] = [[0.0] * n for _ in range(n)]
        distances: list[list[float]] = [[0.0] * n for _ in range(n)]
        for i in range(n):
            for j in range(n):
                if i != j:
                    dur, dist = self._pair_dist_dur(points[i], points[j])
                    durations[i][j] = dur
                    distances[i][j] = dist
        return TravelMatrixResult(
            durations_s=durations,
            distances_m=distances,
            routing_source="fallback",
        )

    def route(self, points: list[LatLng], departure_ts: datetime | None = None) -> RouteSummary:
        if len(points) < 2:
            return RouteSummary(duration_s=0.0, distance_m=0.0, routing_source="fallback")
        total_dur = 0.0
        total_dist = 0.0
        for a, b in zip(points[:-1], points[1:], strict=True):
            dur, dist = self._pair_dist_dur(a, b)
            total_dur += dur
            total_dist += dist
        return RouteSummary(
            duration_s=total_dur,
            distance_m=total_dist,
            routing_source="fallback",
        )

    def check_health(self) -> bool:
        return True


class OSRMRoutingProvider:
    """OSRM HTTP client (`table` and `route` services) with TTL cache and flagged fallback."""

    def __init__(
        self,
        base_url: str,
        cfg: RoutingConfig | None = None,
        client: httpx.Client | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.cfg = cfg or RoutingConfig()
        self._client = client or httpx.Client(timeout=self.cfg.osrm_timeout_seconds)
        self._fallback = HaversineRoutingProvider(self.cfg)
        self._pair_cache: dict[
            tuple[tuple[float, float], tuple[float, float], str],
            tuple[float, float, float],
        ] = {}

    def _get_cached_pair(
        self, a: LatLng, b: LatLng, band: str
    ) -> tuple[float, float] | None:
        key = (a.rounded_key(), b.rounded_key(), band)
        entry = self._pair_cache.get(key)
        if entry is None:
            return None
        dur, dist, ts = entry
        if (time.monotonic() - ts) > self.cfg.cache_ttl_seconds:
            self._pair_cache.pop(key, None)
            return None
        return dur, dist

    def _set_cached_pair(
        self, a: LatLng, b: LatLng, band: str, dur_s: float, dist_m: float
    ) -> None:
        key = (a.rounded_key(), b.rounded_key(), band)
        self._pair_cache[key] = (dur_s, dist_m, time.monotonic())

    def travel_matrix(self, points: list[LatLng], departure_ts: datetime) -> TravelMatrixResult:
        n = len(points)
        if n == 0:
            return TravelMatrixResult(durations_s=[], distances_m=[], routing_source="osrm")

        band = time_of_day_band(departure_ts)
        durations: list[list[float]] = [[0.0] * n for _ in range(n)]
        distances: list[list[float]] = [[0.0] * n for _ in range(n)]

        all_cached = True
        for i in range(n):
            for j in range(n):
                if i == j:
                    continue
                cached = self._get_cached_pair(points[i], points[j], band)
                if cached is None:
                    all_cached = False
                    break
                durations[i][j], distances[i][j] = cached
            if not all_cached:
                break

        if all_cached:
            return TravelMatrixResult(
                durations_s=durations,
                distances_m=distances,
                routing_source="osrm",
            )

        coords_str = ";".join(f"{p.lng:.6f},{p.lat:.6f}" for p in points)
        url = f"{self.base_url}/table/v1/driving/{coords_str}"
        try:
            resp = self._client.get(url, params={"annotations": "duration,distance"})
            resp.raise_for_status()
            payload = resp.json()
            if payload.get("code") != "Ok":
                raise ValueError(f"OSRM table non-Ok code: {payload.get('code')}")
            raw_dur = payload["durations"]
            raw_dist = payload["distances"]
            for i in range(n):
                for j in range(n):
                    d_val = float(raw_dur[i][j]) if raw_dur[i][j] is not None else 0.0
                    m_val = float(raw_dist[i][j]) if raw_dist[i][j] is not None else 0.0
                    durations[i][j] = d_val
                    distances[i][j] = m_val
                    if i != j and raw_dur[i][j] is not None and raw_dist[i][j] is not None:
                        self._set_cached_pair(points[i], points[j], band, d_val, m_val)
            return TravelMatrixResult(
                durations_s=durations,
                distances_m=distances,
                routing_source="osrm",
            )
        except Exception as exc:
            logger.warning("osrm_table_failed_using_fallback", error=str(exc), n_points=n)
            return self._fallback.travel_matrix(points, departure_ts)

    def route(self, points: list[LatLng], departure_ts: datetime | None = None) -> RouteSummary:
        if len(points) < 2:
            return RouteSummary(duration_s=0.0, distance_m=0.0, routing_source="osrm")

        coords_str = ";".join(f"{p.lng:.6f},{p.lat:.6f}" for p in points)
        url = f"{self.base_url}/route/v1/driving/{coords_str}"
        try:
            resp = self._client.get(url, params={"overview": "false"})
            resp.raise_for_status()
            payload = resp.json()
            if payload.get("code") != "Ok" or not payload.get("routes"):
                raise ValueError(f"OSRM route non-Ok code: {payload.get('code')}")
            first = payload["routes"][0]
            return RouteSummary(
                duration_s=float(first["duration"]),
                distance_m=float(first["distance"]),
                routing_source="osrm",
            )
        except Exception as exc:
            logger.warning("osrm_route_failed_using_fallback", error=str(exc), n_points=len(points))
            return self._fallback.route(points, departure_ts)

    def check_health(self) -> bool:
        """Probe OSRM using campus gate self-route."""
        try:
            url = f"{self.base_url}/route/v1/driving/76.81395,28.24765;77.07268,28.45927"
            resp = self._client.get(url, params={"overview": "false"})
            return resp.status_code == 200 and resp.json().get("code") == "Ok"
        except Exception:
            return False
