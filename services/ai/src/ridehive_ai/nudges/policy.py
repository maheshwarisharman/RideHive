"""Nudge frequency caps, quiet hours (IST), route cooldowns, suppression, and expiry."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta

from ridehive_ai.config.settings import NudgeConfig
from ridehive_ai.geo.utils import Direction, to_ist
from ridehive_ai.nudges.params import NudgeType


@dataclass(frozen=True, slots=True)
class UserNudgePolicyState:
    pushes_sent_today_ist: int = 0
    last_route_nudge_at: dict[tuple[str | None, Direction], datetime] = field(default_factory=dict)
    dismissed_dedupe_keys: frozenset[str] = frozenset()
    active_dedupe_keys: frozenset[str] = frozenset()
    suppressed_routes: frozenset[tuple[str | None, str]] = frozenset()
    enabled_types: frozenset[NudgeType] = frozenset(
        {"join_suggested_pool", "shift_departure", "invite_to_open_pool"}
    )


@dataclass(frozen=True, slots=True)
class PolicyDecision:
    allow_in_app: bool
    allow_push: bool
    reason: str


def is_quiet_hours_ist(now_utc: datetime, cfg: NudgeConfig) -> bool:
    """Return True during quiet hours (default 22:00 to 07:00 IST)."""
    hour = to_ist(now_utc).hour
    start = cfg.quiet_hours_start_ist
    end = cfg.quiet_hours_end_ist
    if start > end:
        return hour >= start or hour < end
    return start <= hour < end


def compute_nudge_expiry(now_utc: datetime, departure_at: datetime, cfg: NudgeConfig) -> datetime:
    """Nudge expires at min(now + 2h, departure - 45m)."""
    cap_expiry = now_utc + timedelta(minutes=cfg.max_expiry_minutes)
    dep_expiry = departure_at - timedelta(minutes=cfg.departure_cutoff_minutes)
    return min(cap_expiry, dep_expiry)


def evaluate_nudge_policy(
    nudge_type: NudgeType,
    hotspot_id: str | None,
    direction: Direction,
    dedupe_key: str,
    departure_at: datetime,
    now_utc: datetime,
    state: UserNudgePolicyState,
    cfg: NudgeConfig,
) -> PolicyDecision:
    """Evaluate all Section 9.4 rules for a candidate nudge."""
    if nudge_type not in state.enabled_types:
        return PolicyDecision(False, False, "nudge_type_disabled")

    if (hotspot_id, direction) in state.suppressed_routes or (
        None,
        direction,
    ) in state.suppressed_routes:
        return PolicyDecision(False, False, "route_suppressed")

    if dedupe_key in state.dismissed_dedupe_keys:
        return PolicyDecision(False, False, "previously_dismissed")

    if dedupe_key in state.active_dedupe_keys:
        return PolicyDecision(False, False, "already_active")

    expiry = compute_nudge_expiry(now_utc, departure_at, cfg)
    if expiry <= now_utc:
        return PolicyDecision(False, False, "too_close_to_departure")

    last_route = state.last_route_nudge_at.get((hotspot_id, direction))
    if last_route is not None:
        if (now_utc - last_route) < timedelta(hours=cfg.cooldown_hours):
            return PolicyDecision(False, False, "route_cooldown_active")

    if is_quiet_hours_ist(now_utc, cfg):
        return PolicyDecision(True, False, "quiet_hours_in_app_only")

    if state.pushes_sent_today_ist >= cfg.daily_push_cap:
        return PolicyDecision(True, False, "daily_push_cap_reached")

    return PolicyDecision(True, True, "allowed")
