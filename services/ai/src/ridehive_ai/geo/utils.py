"""Geographic, hotspot snapping, and Asia/Kolkata time helpers."""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal
from zoneinfo import ZoneInfo

from ridehive_ai.config.settings import ServiceRegionConfig

IST = ZoneInfo("Asia/Kolkata")
EARTH_RADIUS_M = 6_371_000.0

Direction = Literal["from_campus", "to_campus", "other"]


@dataclass(frozen=True, slots=True)
class Hotspot:
    id: str
    name: str
    kind: str
    lat: float
    lng: float
    radius_m: float = 1500.0
    is_campus: bool = False


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in meters."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lam = math.radians(lng2 - lng1)
    a = math.sin(d_phi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(d_lam / 2.0) ** 2
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    return EARTH_RADIUS_M * c


def is_in_service_region(lat: float, lng: float, region: ServiceRegionConfig) -> bool:
    """Check if coordinates fall within the configured service bounding box."""
    return region.min_lat <= lat <= region.max_lat and region.min_lng <= lng <= region.max_lng


def compute_grid_cell(lat: float, lng: float) -> str:
    """Coarse ~1.1km grid cell identifier for unsnapped long-tail locations."""
    return f"cell_{lat:.2f}_{lng:.2f}"


def snap_to_hotspot(
    lat: float,
    lng: float,
    hotspots: list[Hotspot],
) -> tuple[str | None, str | None]:
    """Return (hotspot_id, None) if within a non-campus hotspot radius, else (None, grid_cell)."""
    best_id: str | None = None
    best_dist = float("inf")
    for h in hotspots:
        if h.is_campus:
            continue
        dist = haversine_m(lat, lng, h.lat, h.lng)
        if dist <= h.radius_m and dist < best_dist:
            best_dist = dist
            best_id = h.id
    if best_id is not None:
        return best_id, None
    return None, compute_grid_cell(lat, lng)


def infer_direction(
    origin_lat: float,
    origin_lng: float,
    dest_lat: float,
    dest_lng: float,
    region: ServiceRegionConfig,
    campus_radius_m: float = 1500.0,
) -> Direction:
    """Determine trip direction relative to campus."""
    o_campus = (
        haversine_m(origin_lat, origin_lng, region.campus_lat, region.campus_lng)
        <= campus_radius_m
    )
    d_campus = (
        haversine_m(dest_lat, dest_lng, region.campus_lat, region.campus_lng) <= campus_radius_m
    )
    if o_campus and not d_campus:
        return "from_campus"
    if d_campus and not o_campus:
        return "to_campus"
    return "other"


def to_ist(dt: datetime) -> datetime:
    """Convert any datetime (naive treated as UTC) to Asia/Kolkata."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt.astimezone(IST)


def to_utc(dt: datetime) -> datetime:
    """Convert any datetime (naive treated as IST) to UTC."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=IST)
    return dt.astimezone(UTC)


def ist_bucket_start(dt: datetime, bucket_minutes: int = 30) -> datetime:
    """Snap a datetime to the start of its IST bucket and return in UTC."""
    local = to_ist(dt)
    floored_min = (local.minute // bucket_minutes) * bucket_minutes
    local_bucket = local.replace(minute=floored_min, second=0, microsecond=0)
    return local_bucket.astimezone(UTC)


def iter_ist_buckets(
    start_utc: datetime, end_utc: datetime, bucket_minutes: int = 30
) -> list[datetime]:
    """Enumerate UTC bucket starts covering [start_utc, end_utc)."""
    cur = ist_bucket_start(start_utc, bucket_minutes)
    out: list[datetime] = []
    step = timedelta(minutes=bucket_minutes)
    end_utc_norm = to_utc(end_utc)
    while cur < end_utc_norm:
        out.append(cur)
        cur += step
    return out
