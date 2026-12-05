"""Structured nudge payload schema matching Section 9.2."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

NudgeType = Literal["join_suggested_pool", "shift_departure", "invite_to_open_pool"]


class NudgeStateEndpoint(BaseModel):
    pool_id: str | None = None
    departure_at: datetime
    group_size: int = Field(ge=1)
    share_inr: int = Field(ge=0)


class NudgePayload(BaseModel):
    """Structured nudge data rendered deterministically by mobile client templates."""

    type: NudgeType
    from_state: NudgeStateEndpoint = Field(alias="from")
    to_state: NudgeStateEndpoint = Field(alias="to")
    destination_name: str
    shift_minutes: int = 0
    saving_inr: int = Field(ge=0)
    saving_pct: int = Field(ge=0, le=100)
    detour_minutes: int = Field(ge=0)
    estimate: bool = True
    algo_version: str
    model_version_id: str | None = None

    model_config = {"populate_by_name": True}

    def to_json_dict(self) -> dict[str, object]:
        return self.model_dump(mode="json", by_alias=True)
