"""Zero-leakage feature engineering in Asia/Kolkata for demand forecasting."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any

import numpy as np
import pandas as pd

from ridehive_ai.forecasting.synthetic import CalendarEvent
from ridehive_ai.geo.utils import to_ist

CATEGORICAL_COLS = ["hotspot_name", "direction", "hotspot_kind"]
NUMERIC_COLS = [
    "ist_hour",
    "ist_minute",
    "bucket_of_day",
    "weekday",
    "is_weekend",
    "is_holiday",
    "is_day_before_holiday",
    "is_long_weekend",
    "in_exam_period",
    "days_since_exam_end",
    "days_to_next_semester_break_start",
    "days_since_semester_break_end",
    "lag_1w",
    "lag_2w",
    "rolling_4w_mean",
]
ALL_FEATURE_COLS = CATEGORICAL_COLS + NUMERIC_COLS


def _build_calendar_day_sets(
    events: list[CalendarEvent],
) -> tuple[set[date], list[tuple[date, date]], list[date], list[date], list[date]]:
    holidays: set[date] = set()
    exam_starts: list[date] = []
    exam_ends: list[date] = []
    break_starts: list[date] = []
    break_ends: list[date] = []

    for ev in events:
        if ev.kind in ("holiday", "class_off"):
            d = ev.start_date
            while d <= ev.end_date:
                holidays.add(d)
                d += timedelta(days=1)
        elif ev.kind == "exam_start":
            exam_starts.append(ev.start_date)
        elif ev.kind == "exam_end":
            exam_ends.append(ev.end_date)
        elif ev.kind == "semester_break_start":
            break_starts.append(ev.start_date)
        elif ev.kind == "semester_break_end":
            break_ends.append(ev.end_date)

    exam_ranges: list[tuple[date, date]] = []
    sorted_starts = sorted(exam_starts)
    sorted_ends = sorted(exam_ends)
    for es in sorted_starts:
        matching_ends = [ee for ee in sorted_ends if 0 <= (ee - es).days <= 35]
        if matching_ends:
            exam_ranges.append((es, matching_ends[0]))
        else:
            exam_ranges.append((es, es + timedelta(days=14)))

    return holidays, exam_ranges, sorted_ends, sorted(break_starts), sorted(break_ends)


def _calendar_features_for_day(
    local_day: date,
    holidays: set[date],
    exam_ranges: list[tuple[date, date]],
    exam_ends: list[date],
    break_starts: list[date],
    break_ends: list[date],
) -> dict[str, int]:
    weekday = local_day.weekday()
    is_weekend = int(weekday >= 5)
    is_holiday = int(local_day in holidays)
    is_day_before_holiday = int((local_day + timedelta(days=1)) in holidays)

    # Long weekend: day is part of a >= 3-day contiguous weekend/holiday stretch
    def _is_off(d: date) -> bool:
        return d.weekday() >= 5 or d in holidays

    streak = 0
    if _is_off(local_day):
        streak = 1
        d = local_day - timedelta(days=1)
        while _is_off(d) and streak < 10:
            streak += 1
            d -= timedelta(days=1)
        d = local_day + timedelta(days=1)
        while _is_off(d) and streak < 10:
            streak += 1
            d += timedelta(days=1)
    is_long_weekend = int(streak >= 3)

    in_exam = int(any(s <= local_day <= e for s, e in exam_ranges))

    past_exam_ends = [(local_day - ee).days for ee in exam_ends if ee <= local_day]
    days_since_exam_end = min(past_exam_ends) if past_exam_ends else 90
    days_since_exam_end = min(days_since_exam_end, 90)

    future_breaks = [(bs - local_day).days for bs in break_starts if bs >= local_day]
    days_to_break = min(future_breaks) if future_breaks else 90
    days_to_break = min(days_to_break, 90)

    past_breaks = [(local_day - be).days for be in break_ends if be <= local_day]
    days_since_break = min(past_breaks) if past_breaks else 90
    days_since_break = min(days_since_break, 90)

    return {
        "weekday": weekday,
        "is_weekend": is_weekend,
        "is_holiday": is_holiday,
        "is_day_before_holiday": is_day_before_holiday,
        "is_long_weekend": is_long_weekend,
        "in_exam_period": in_exam,
        "days_since_exam_end": days_since_exam_end,
        "days_to_next_semester_break_start": days_to_break,
        "days_since_semester_break_end": days_since_break,
    }


def build_feature_dataframe(
    rows: list[dict[str, Any]],
    calendar_events: list[CalendarEvent],
    history_lookup: dict[tuple[str, str, datetime], float] | None = None,
    bucket_minutes: int = 30,
) -> pd.DataFrame:
    """Build deterministic, zero-leakage feature DataFrame from bucket rows.

    Each input dict requires: hotspot_name, hotspot_kind, direction, bucket_start (UTC datetime).
    Optional: count (int/float), sample_weight (float).
    """
    holidays, exam_ranges, exam_ends, break_starts, break_ends = _build_calendar_day_sets(
        calendar_events
    )
    day_cache: dict[date, dict[str, int]] = {}

    lookup: dict[tuple[str, str, datetime], float] = (
        dict(history_lookup) if history_lookup is not None else {}
    )
    if history_lookup is None:
        for r in rows:
            if "count" in r and r["count"] is not None:
                lookup[(str(r["hotspot_name"]), str(r["direction"]), r["bucket_start"])] = float(
                    r["count"]
                )

    records: list[dict[str, Any]] = []
    for r in rows:
        b_utc: datetime = r["bucket_start"]
        b_ist = to_ist(b_utc)
        local_day = b_ist.date()
        if local_day not in day_cache:
            day_cache[local_day] = _calendar_features_for_day(
                local_day, holidays, exam_ranges, exam_ends, break_starts, break_ends
            )
        cal = day_cache[local_day]

        h_name = str(r["hotspot_name"])
        direction = str(r["direction"])
        h_kind = str(r.get("hotspot_kind", "other"))
        bucket_of_day = (b_ist.hour * 60 + b_ist.minute) // bucket_minutes

        # Lags strictly >= 7 days prior (safe for 72h forecast horizon -> zero leakage)
        lag1 = lookup.get((h_name, direction, b_utc - timedelta(days=7)))
        lag2 = lookup.get((h_name, direction, b_utc - timedelta(days=14)))
        lag3 = lookup.get((h_name, direction, b_utc - timedelta(days=21)))
        lag4 = lookup.get((h_name, direction, b_utc - timedelta(days=28)))
        valid_lags = [v for v in (lag1, lag2, lag3, lag4) if v is not None]
        roll_4w = float(np.mean(valid_lags)) if valid_lags else np.nan

        rec: dict[str, Any] = {
            "hotspot_name": h_name,
            "direction": direction,
            "hotspot_kind": h_kind,
            "bucket_start": b_utc,
            "ist_hour": b_ist.hour,
            "ist_minute": b_ist.minute,
            "bucket_of_day": bucket_of_day,
            **cal,
            "lag_1w": float(lag1) if lag1 is not None else np.nan,
            "lag_2w": float(lag2) if lag2 is not None else np.nan,
            "rolling_4w_mean": roll_4w,
        }
        if "count" in r and r["count"] is not None:
            rec["count"] = float(r["count"])
        if "sample_weight" in r and r["sample_weight"] is not None:
            rec["sample_weight"] = float(r["sample_weight"])
        records.append(rec)

    df = pd.DataFrame.from_records(records)
    return df
