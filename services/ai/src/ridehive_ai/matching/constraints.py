"""Matching domain types and hard constraint checks."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from statistics import median

from ridehive_ai.config.settings import MatchingConfig
from ridehive_ai.geo.utils import Direction
from ridehive_ai.routing.provider import LatLng, RoutingSource


@dataclass(frozen=True, slots=True)
class RideRequest:
    id: str
    user_id: str
    origin: LatLng
    destination: LatLng
    origin_name: str
    destination_name: str
    preferred_departure: datetime
    earliest_departure: datetime
    latest_departure: datetime
    seats: int = 1
    women_only_required: bool = False
    women_only_eligible: bool = False
    direction: Direction = "other"
    hotspot_id: str | None = None
    blocked_user_ids: frozenset[str] = frozenset()
    cooldown_group_hashes: frozenset[str] = frozenset()
    direct_duration_s: float = 0.0
    direct_distance_m: float = 0.0
    solo_fare_paise: int = 0


@dataclass(frozen=True, slots=True)
class ExistingPool:
    id: str
    origin_name: str
    destination_name: str
    origin: LatLng
    destination: LatLng
    departs_at: datetime
    window_start: datetime
    window_end: datetime
    capacity: int
    seats_taken: int
    women_only: bool
    origin_kind: str
    direction: Direction = "other"
    hotspot_id: str | None = None
    members: tuple[RideRequest, ...] = ()


@dataclass(frozen=True, slots=True)
class CandidateGroup:
    group_key: str
    request_ids: tuple[str, ...]
    existing_pool_id: str | None
    departure_ts: datetime
    route_order: tuple[tuple[str, int], ...]
    total_duration_s: float
    total_distance_m: float
    total_fare_paise: int
    member_detour_minutes: dict[str, float] = field(default_factory=dict)
    member_shift_minutes: dict[str, float] = field(default_factory=dict)
    member_share_paise: dict[str, int] = field(default_factory=dict)
    member_saving_paise: dict[str, int] = field(default_factory=dict)
    women_only: bool = False
    value: float = 0.0
    routing_source: RoutingSource = "osrm"


def compute_group_hash(request_ids: list[str] | tuple[str, ...]) -> str:
    """Deterministic hash for cooldown tracking of declined/expired groups."""
    joined = ",".join(sorted(request_ids))
    return hashlib.md5(joined.encode("utf-8")).hexdigest()


def check_capacity(requests: list[RideRequest], capacity: int) -> bool:
    """Ensure total seats fit inside vehicle capacity."""
    return sum(r.seats for r in requests) <= capacity


def intersect_time_windows(
    requests: list[RideRequest],
    pool_window: tuple[datetime, datetime] | None = None,
) -> tuple[datetime, datetime] | None:
    """Return intersection of all member time windows, or None if empty."""
    if not requests:
        return None
    earliest = max(r.earliest_departure for r in requests)
    latest = min(r.latest_departure for r in requests)
    if pool_window is not None:
        earliest = max(earliest, pool_window[0])
        latest = min(latest, pool_window[1])
    if earliest > latest:
        return None
    return earliest, latest


def choose_group_departure(
    requests: list[RideRequest],
    window_start: datetime,
    window_end: datetime,
) -> datetime:
    """Choose departure T in [window_start, window_end] minimizing sum |T - preferred_i|."""
    preferred_epochs = [r.preferred_departure.timestamp() for r in requests]
    med_epoch = float(median(preferred_epochs))
    clamped = min(max(med_epoch, window_start.timestamp()), window_end.timestamp())
    return datetime.fromtimestamp(clamped, tz=window_start.tzinfo)


def check_women_only(
    requests: list[RideRequest],
    existing_pool: ExistingPool | None = None,
) -> tuple[bool, bool]:
    """Validate women-only eligibility across all members and pool flag.

    Returns (is_feasible, resulting_women_only_flag).
    """
    requires_women_only = any(r.women_only_required for r in requests)
    if existing_pool is not None and existing_pool.women_only:
        requires_women_only = True

    if requires_women_only:
        for r in requests:
            if not r.women_only_eligible:
                return False, True
        if existing_pool is not None:
            for m in existing_pool.members:
                if not m.women_only_eligible:
                    return False, True
    return True, requires_women_only


def check_blocklists(requests: list[RideRequest]) -> bool:
    """Return True iff no member has blocked another member."""
    user_ids = {r.user_id for r in requests}
    # Disallow duplicate user in the same group
    if len(user_ids) != len(requests):
        return False
    for r in requests:
        if r.blocked_user_ids & user_ids:
            return False
    return True


def check_cooldown(requests: list[RideRequest]) -> bool:
    """Return True iff this exact group is not on any member's cooldown list."""
    gh = compute_group_hash([r.id for r in requests])
    return all(gh not in r.cooldown_group_hashes for r in requests)


def detour_limit_minutes(direct_duration_s: float, cfg: MatchingConfig) -> float:
    """Rider's maximum allowed detour in minutes: min(max_detour_minutes, pct * direct)."""
    direct_min = max(0.0, direct_duration_s) / 60.0
    return min(cfg.max_detour_minutes, cfg.max_detour_pct * direct_min)


def shifted_request(req: RideRequest, shift_minutes: int) -> RideRequest:
    """Return a copy of req with preferred/earliest/latest shifted by shift_minutes."""
    delta = timedelta(minutes=shift_minutes)
    new_pref = req.preferred_departure + delta
    return RideRequest(
        id=req.id,
        user_id=req.user_id,
        origin=req.origin,
        destination=req.destination,
        origin_name=req.origin_name,
        destination_name=req.destination_name,
        preferred_departure=new_pref,
        earliest_departure=min(req.earliest_departure, new_pref),
        latest_departure=max(req.latest_departure, new_pref),
        seats=req.seats,
        women_only_required=req.women_only_required,
        women_only_eligible=req.women_only_eligible,
        direction=req.direction,
        hotspot_id=req.hotspot_id,
        blocked_user_ids=req.blocked_user_ids,
        cooldown_group_hashes=req.cooldown_group_hashes,
        direct_duration_s=req.direct_duration_s,
        direct_distance_m=req.direct_distance_m,
        solo_fare_paise=req.solo_fare_paise,
    )
