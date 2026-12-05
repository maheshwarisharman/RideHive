"""Unit and Hypothesis property tests for the fare model and splitting."""

from __future__ import annotations

from hypothesis import given, settings
from hypothesis import strategies as st

from ridehive_ai.config.settings import FareConfig
from ridehive_ai.fare.model import (
    FareObservation,
    check_savings_threshold,
    estimate_fare_paise,
    fit_fare_config_from_observations,
    split_fare_paise,
)


def test_estimate_fare_respects_minimum_and_formula() -> None:
    cfg = FareConfig(base_paise=5000, per_km_paise=1400, per_minute_paise=150, minimum_paise=8000)
    # Very short trip hits minimum
    assert estimate_fare_paise(distance_m=500, duration_s=120, cfg=cfg) == 8000
    # 10 km, 20 min => 5000 + 14000 + 3000 = 22000 paise (₹220)
    assert estimate_fare_paise(distance_m=10_000, duration_s=1200, cfg=cfg) == 22000
    assert cfg.is_placeholder is True


@given(
    solo_fares=st.lists(st.integers(min_value=100, max_value=500_000), min_size=1, max_size=10),
    total_paise=st.integers(min_value=0, max_value=2_000_000),
    strategy=st.sampled_from(["proportional", "equal"]),
)
@settings(max_examples=2000)
def test_property_split_always_sums_to_total(
    solo_fares: list[int], total_paise: int, strategy: str
) -> None:
    shares = split_fare_paise(total_paise, solo_fares, strategy=strategy)  # type: ignore[arg-type]
    assert len(shares) == len(solo_fares)
    assert sum(shares) == total_paise
    assert all(s >= 0 for s in shares)


@given(
    solo_fares=st.lists(st.integers(min_value=100, max_value=300_000), min_size=1, max_size=10),
    ratio=st.floats(min_value=0.0, max_value=1.0),
)
@settings(max_examples=5000)
def test_property_proportional_never_exceeds_solo_when_total_le_sum_solo(
    solo_fares: list[int], ratio: float
) -> None:
    total_solo = sum(solo_fares)
    total_paise = int(round(total_solo * ratio))
    shares = split_fare_paise(total_paise, solo_fares, strategy="proportional")
    assert sum(shares) == total_paise
    for share, solo in zip(shares, solo_fares, strict=True):
        assert share <= solo


def test_savings_threshold_check() -> None:
    solo = [30000, 30000]  # ₹300 each
    # Saving ₹200 each (>= max(₹20, 10%))
    assert check_savings_threshold(solo, [10000, 10000], min_saving_inr=20.0, min_saving_pct=0.10)
    # Saving ₹15 each (< ₹20)
    assert not check_savings_threshold(
        [10000, 10000], [8500, 8500], min_saving_inr=20.0, min_saving_pct=0.10
    )
    # Saving ₹30 on ₹500 (6% < 10%)
    assert not check_savings_threshold(
        [50000, 50000], [47000, 47000], min_saving_inr=20.0, min_saving_pct=0.10
    )


def test_fit_fare_config_from_observations() -> None:
    obs = [
        FareObservation(route_distance_m=10_000, route_duration_s=1200, actual_fare_paise=23000),
        FareObservation(route_distance_m=20_000, route_duration_s=2400, actual_fare_paise=41000),
        FareObservation(route_distance_m=30_000, route_duration_s=3000, actual_fare_paise=57500),
        FareObservation(route_distance_m=15_000, route_duration_s=1800, actual_fare_paise=32000),
    ]
    fitted = fit_fare_config_from_observations(obs)
    assert fitted.is_placeholder is False
    assert fitted.base_paise > 0
    assert fitted.per_km_paise > 0
    pred = estimate_fare_paise(20_000, 2400, fitted)
    assert abs(pred - 41000) < 1000
