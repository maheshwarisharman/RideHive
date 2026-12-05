"""Typed configuration and runtime overrides for RideHive AI service."""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel, Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class FareConfig(BaseModel):
    """Fare tariff configuration (stored in integer paise; INR helpers provided)."""

    base_paise: int = Field(default=5000, ge=0, description="PLACEHOLDER base fare in paise")
    per_km_paise: int = Field(default=1400, ge=0, description="PLACEHOLDER per-km rate in paise")
    per_minute_paise: int = Field(
        default=150, ge=0, description="PLACEHOLDER per-minute rate in paise"
    )
    minimum_paise: int = Field(default=8000, ge=0, description="PLACEHOLDER minimum fare in paise")
    is_placeholder: bool = Field(
        default=True, description="True until calibrated from fare_observations"
    )
    notes: str = "PLACEHOLDER tariff (not real cab pricing). Calibrate from fare_observations."


class MatchingConfig(BaseModel):
    """Detour-aware matching & solver defaults (Section 12)."""

    capacity_default: int = Field(default=4, ge=2, le=10)
    max_group_size: int = Field(default=4, ge=2, le=5)
    min_riders_to_confirm: int = Field(default=2, ge=2)
    max_detour_minutes: float = Field(default=12.0, gt=0)
    max_detour_pct: float = Field(default=0.30, gt=0, le=2.0)
    min_saving_inr: float = Field(default=20.0, ge=0)
    min_saving_pct: float = Field(default=0.10, ge=0, le=1.0)
    pickup_dwell_seconds: int = Field(default=60, ge=0)
    split_strategy: Literal["proportional", "equal"] = "proportional"
    proposal_ttl_minutes: int = Field(default=20, ge=1)
    batch_interval_minutes: int = Field(default=5, ge=1)
    solver_time_limit_seconds: float = Field(default=5.0, gt=0)
    max_enumerated_groups: int = Field(default=20000, ge=100)
    alpha_saving: float = Field(default=1.0, ge=0)
    beta_detour: float = Field(default=2.0, ge=0)
    gamma_shift: float = Field(default=0.5, ge=0)
    delta_match_bonus: float = Field(default=15.0, ge=0)
    allow_fallback_proposals: bool = False
    pair_proximity_km: float = Field(default=15.0, gt=0)
    matching_horizon_hours: int = Field(default=24, ge=1)
    algo_version: str = "matching-v1.0"


class ForecastingConfig(BaseModel):
    """Demand forecasting and proactive pool formation defaults (Section 12)."""

    time_bucket_minutes: int = Field(default=30, ge=5, le=120)
    forecast_horizon_hours: int = Field(default=72, ge=1)
    forecast_refresh_hours: int = Field(default=3, ge=1)
    proactive_horizon_hours: int = Field(default=48, ge=1)
    proactive_interval_minutes: int = Field(default=30, ge=1)
    suggest_prob_threshold: float = Field(default=0.60, gt=0, lt=1.0)
    max_suggested_pools_per_hotspot_window: int = Field(default=1, ge=1)
    max_visible_suggestions_per_user: int = Field(default=3, ge=1)
    blend_start_weeks: int = Field(default=4, ge=1)
    real_only_weeks: int = Field(default=12, ge=2)
    promotion_margin: float = Field(default=0.10, gt=0, lt=1.0)
    synthetic_history_weeks: int = Field(default=16, ge=1)
    synthetic_student_count: int = Field(default=500, ge=10)
    degradation_mae_ratio: float = Field(default=1.25, gt=1.0)
    degradation_consecutive_days: int = Field(default=3, ge=1)


class NudgeConfig(BaseModel):
    """Time-flexibility nudge policy defaults (Section 9 & 12)."""

    shift_options_minutes: list[int] = Field(default_factory=lambda: [-30, -15, 15, 30])
    max_nudge_shift_minutes: int = Field(default=30, ge=5)
    min_saving_inr: float = Field(default=25.0, ge=0)
    min_saving_pct: float = Field(default=0.15, ge=0, le=1.0)
    daily_push_cap: int = Field(default=2, ge=0)
    cooldown_hours: int = Field(default=6, ge=0)
    quiet_hours_start_ist: int = Field(default=22, ge=0, le=23)
    quiet_hours_end_ist: int = Field(default=7, ge=0, le=23)
    max_expiry_minutes: int = Field(default=120, ge=10)
    departure_cutoff_minutes: int = Field(default=45, ge=5)
    algo_version: str = "nudge-v1.0"


class ServiceRegionConfig(BaseModel):
    """Campus coordinates (marked VERIFY) and Delhi-NCR bounding box."""

    campus_lat: float = 28.24765  # TODO: verify exact campus gate coordinate
    campus_lng: float = 76.81395  # TODO: verify exact campus gate coordinate
    campus_name: str = "BML Munjal University Main Gate"
    min_lat: float = 27.8
    max_lat: float = 29.1
    min_lng: float = 76.4
    max_lng: float = 77.7
    airport_capacity_override_enabled: bool = False
    airport_capacity_override: int = Field(default=3, ge=2, le=6)


class RoutingConfig(BaseModel):
    """Routing cache & fallback defaults (Section 6.1 & 12)."""

    cache_ttl_seconds: int = Field(default=24 * 3600, ge=60)
    fallback_circuity: float = Field(default=1.35, ge=1.0)
    fallback_speed_kmh: float = Field(default=35.0, gt=1.0)
    osrm_timeout_seconds: float = Field(default=5.0, gt=0.1)


class RuntimeConfig(BaseModel):
    """Unified tunable configuration (overridable from public.ai_config)."""

    fare: FareConfig = Field(default_factory=FareConfig)
    matching: MatchingConfig = Field(default_factory=MatchingConfig)
    forecasting: ForecastingConfig = Field(default_factory=ForecastingConfig)
    nudges: NudgeConfig = Field(default_factory=NudgeConfig)
    service_region: ServiceRegionConfig = Field(default_factory=ServiceRegionConfig)
    routing: RoutingConfig = Field(default_factory=RoutingConfig)


class EnvSettings(BaseSettings):
    """Environment-level settings & secrets (never hardcoded)."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    database_url: str = "postgresql://postgres:postgres@localhost:54322/postgres"
    ai_service_token: str = "dev-insecure-token-change-me"
    osrm_base_url: str = "http://localhost:5000"
    allow_fallback_proposals: bool = False
    supabase_url: str = ""
    supabase_service_role_key: str = ""
    model_storage_bucket: str = "ml-models"
    local_model_dir: str = "./artifacts/models"
    expo_push_url: str = "https://exp.host/--/api/v2/push/send"
    expo_receipts_url: str = "https://exp.host/--/api/v2/push/getReceipts"
    expo_access_token: str = ""
    app_env: str = "development"
    log_level: str = "INFO"
    rate_limit_per_minute: int = 120
    config_cache_ttl_seconds: int = 60


@dataclass
class ConfigCache:
    """In-memory TTL cache for runtime ai_config overrides."""

    ttl_seconds: int = 60
    _cached: RuntimeConfig | None = None
    _loaded_at: float = 0.0
    _overrides: dict[str, dict[str, Any]] = field(default_factory=dict)

    def get(self, loader: Any | None = None) -> RuntimeConfig:
        now = time.monotonic()
        if self._cached is not None and (now - self._loaded_at) < self.ttl_seconds:
            return self._cached

        cfg = RuntimeConfig()
        if loader is not None:
            raw = loader()
            if isinstance(raw, dict):
                self._overrides = raw
                cfg = self._apply_overrides(cfg, raw)
        self._cached = cfg
        self._loaded_at = now
        return cfg

    def invalidate(self) -> None:
        self._cached = None
        self._loaded_at = 0.0

    @staticmethod
    def _apply_overrides(
        base: RuntimeConfig, overrides: dict[str, dict[str, Any]]
    ) -> RuntimeConfig:
        data = base.model_dump()
        for key in ("fare", "matching", "forecasting", "nudges", "service_region", "routing"):
            if key in overrides and isinstance(overrides[key], dict):
                data[key].update(overrides[key])
        return RuntimeConfig.model_validate(data)
