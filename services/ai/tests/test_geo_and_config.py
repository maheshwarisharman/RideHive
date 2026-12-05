"""Unit tests for IST time buckets, hotspot snapping, region validation, and config overrides."""

from __future__ import annotations

from datetime import UTC, datetime

from ridehive_ai.config.settings import ConfigCache, ServiceRegionConfig
from ridehive_ai.geo.utils import (
    Hotspot,
    infer_direction,
    is_in_service_region,
    ist_bucket_start,
    iter_ist_buckets,
    snap_to_hotspot,
    to_ist,
)


def test_ist_midnight_crossing_and_bucket_alignment() -> None:
    # 2026-12-05 18:45 UTC == 2026-12-06 00:15 IST (next day in IST!)
    dt_utc = datetime(2026, 12, 5, 18, 45, tzinfo=UTC)
    ist_dt = to_ist(dt_utc)
    assert ist_dt.day == 6
    assert ist_dt.hour == 0
    assert ist_dt.minute == 15

    bucket = ist_bucket_start(dt_utc, 30)
    bucket_ist = to_ist(bucket)
    assert bucket_ist.day == 6
    assert bucket_ist.hour == 0
    assert bucket_ist.minute == 0

    buckets = iter_ist_buckets(
        datetime(2026, 12, 5, 18, 0, tzinfo=UTC),
        datetime(2026, 12, 5, 19, 30, tzinfo=UTC),
        30,
    )
    assert len(buckets) == 3


def test_hotspot_snapping_and_direction() -> None:
    region = ServiceRegionConfig()
    hotspots = [
        Hotspot(
            id="campus", name="BMU Gate", kind="campus", lat=28.24765, lng=76.81395, is_campus=True
        ),
        Hotspot(
            id="igi-t3", name="IGI T3", kind="airport", lat=28.55616, lng=77.08638, radius_m=2500.0
        ),
    ]

    # Point inside IGI T3 radius
    hid, cell = snap_to_hotspot(28.558, 77.088, hotspots)
    assert hid == "igi-t3"
    assert cell is None

    # Point outside any hotspot snaps to grid cell
    hid2, cell2 = snap_to_hotspot(28.400, 77.000, hotspots)
    assert hid2 is None
    assert cell2 == "cell_28.40_77.00"

    assert infer_direction(28.24765, 76.81395, 28.55616, 77.08638, region) == "from_campus"
    assert infer_direction(28.55616, 77.08638, 28.24765, 76.81395, region) == "to_campus"
    assert infer_direction(28.45927, 77.07268, 28.55616, 77.08638, region) == "other"

    assert is_in_service_region(28.24765, 76.81395, region) is True
    assert is_in_service_region(19.0760, 72.8777, region) is False  # Mumbai outside NCR box


def test_config_cache_applies_overrides() -> None:
    cache = ConfigCache(ttl_seconds=60)
    cfg = cache.get(
        lambda: {"matching": {"max_detour_minutes": 9.5}, "nudges": {"daily_push_cap": 1}}
    )
    assert cfg.matching.max_detour_minutes == 9.5
    assert cfg.nudges.daily_push_cap == 1
    assert cfg.matching.capacity_default == 4
