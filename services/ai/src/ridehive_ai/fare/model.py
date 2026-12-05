"""Fare estimation, proportional/equal splitting, saving checks, and calibration."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

import numpy as np
from scipy.optimize import nnls

from ridehive_ai.config.settings import FareConfig


@dataclass(frozen=True, slots=True)
class FareObservation:
    route_distance_m: float
    route_duration_s: float
    actual_fare_paise: int


def estimate_fare_paise(distance_m: float, duration_s: float, cfg: FareConfig) -> int:
    """Compute estimated fare in integer paise from route distance and duration."""
    km = max(0.0, distance_m) / 1000.0
    minutes = max(0.0, duration_s) / 60.0
    raw = round(cfg.base_paise + cfg.per_km_paise * km + cfg.per_minute_paise * minutes)
    return max(cfg.minimum_paise, raw)


def split_fare_paise(
    total_paise: int,
    solo_fares_paise: list[int],
    strategy: Literal["proportional", "equal"] = "proportional",
) -> list[int]:
    """Split total_paise across riders in integer paise so sum(shares) == total_paise.

    When strategy == 'proportional':
      share_i = floor(total * solo_i / sum(solo)) with largest-remainder allocation.
      Whenever total_paise <= sum(solo_fares_paise), no rider pays more than solo_i.
    """
    n = len(solo_fares_paise)
    if n == 0:
        return []
    if total_paise < 0:
        raise ValueError("total_paise must be non-negative")
    if any(s < 0 for s in solo_fares_paise):
        raise ValueError("solo_fares_paise entries must be non-negative")

    total_solo = sum(solo_fares_paise)
    if strategy == "equal" or total_solo == 0:
        base, rem = divmod(total_paise, n)
        return [base + (1 if i < rem else 0) for i in range(n)]

    # Proportional exact integer allocation (Hamilton / largest remainder)
    exact_quotas = [(total_paise * s) / total_solo for s in solo_fares_paise]
    shares = [(total_paise * s) // total_solo for s in solo_fares_paise]
    remainder = total_paise - sum(shares)

    if remainder > 0:
        # Sort indices by largest fractional remainder (tie-break by larger solo fare, then index)
        order = sorted(
            range(n),
            key=lambda i: (exact_quotas[i] - shares[i], solo_fares_paise[i], -i),
            reverse=True,
        )
        enforce_cap = total_paise <= total_solo
        for idx in order:
            if remainder == 0:
                break
            if enforce_cap and shares[idx] >= solo_fares_paise[idx]:
                continue
            shares[idx] += 1
            remainder -= 1

    return shares


def check_savings_threshold(
    solo_fares_paise: list[int],
    shares_paise: list[int],
    min_saving_inr: float,
    min_saving_pct: float,
) -> bool:
    """Return True iff every member saves at least max(min_saving_inr, min_saving_pct * solo_i)."""
    if len(solo_fares_paise) != len(shares_paise) or not solo_fares_paise:
        return False
    min_saving_paise_abs = min_saving_inr * 100.0
    for solo_p, share_p in zip(solo_fares_paise, shares_paise, strict=True):
        saving = solo_p - share_p
        required = max(min_saving_paise_abs, min_saving_pct * solo_p)
        if saving + 1e-9 < required:
            return False
    return True


def fit_fare_config_from_observations(
    observations: list[FareObservation],
    fallback_minimum_paise: int = 8000,
) -> FareConfig:
    """Fit non-negative linear tariff (base, per_km, per_minute) from actual fare observations."""
    if len(observations) < 3:
        raise ValueError("Need at least 3 fare observations to fit tariff parameters")

    x_mat = np.array(
        [
            [1.0, max(0.0, obs.route_distance_m) / 1000.0, max(0.0, obs.route_duration_s) / 60.0]
            for obs in observations
        ],
        dtype=np.float64,
    )
    y_vec = np.array([float(obs.actual_fare_paise) for obs in observations], dtype=np.float64)
    weights, _ = nnls(x_mat, y_vec)

    min_observed = min(obs.actual_fare_paise for obs in observations)
    min_paise = (
        min(min_observed, fallback_minimum_paise) if min_observed > 0 else fallback_minimum_paise
    )
    return FareConfig(
        base_paise=int(round(float(weights[0]))),
        per_km_paise=int(round(float(weights[1]))),
        per_minute_paise=int(round(float(weights[2]))),
        minimum_paise=min_paise,
        is_placeholder=False,
        notes=f"Calibrated via NNLS from {len(observations)} fare_observations.",
    )
