"""Tests for SYNTHETIC demand & request generator (determinism, labels, injected signals)."""

from __future__ import annotations

from datetime import UTC, date, datetime
from pathlib import Path

from ridehive_ai.forecasting.synthetic import (
    CalendarEvent,
    generate_synthetic_data,
    load_scenario,
    save_synthetic_requests_jsonl,
)


def _scenario_path() -> Path:
    return Path(__file__).resolve().parents[1] / "sim" / "scenarios" / "campus_default.yaml"


def test_synthetic_determinism_by_hash() -> None:
    scenario = load_scenario(_scenario_path())
    scenario_small = {**scenario, "history_weeks": 2}
    end_dt = datetime(2026, 12, 1, 0, 0, tzinfo=UTC)

    res1 = generate_synthetic_data(scenario_small, seed=123, end_dt_utc=end_dt)
    res2 = generate_synthetic_data(scenario_small, seed=123, end_dt_utc=end_dt)
    res_other = generate_synthetic_data(scenario_small, seed=124, end_dt_utc=end_dt)

    assert res1.content_sha256 == res2.content_sha256
    assert res1.content_sha256 != res_other.content_sha256
    assert len(res1.buckets) > 0
    assert all(b.source == "synthetic" for b in res1.buckets)


def test_synthetic_injected_signals_and_labelling(tmp_path: Path) -> None:
    scenario = load_scenario(_scenario_path())
    scenario_4w = {**scenario, "history_weeks": 4}
    end_dt = datetime(2026, 12, 1, 0, 0, tzinfo=UTC)
    events = [
        CalendarEvent(
            kind="exam_end",
            start_date=date(2026, 11, 20),
            end_date=date(2026, 11, 20),
            label="[SAMPLE] Exam End",
        ),
    ]
    res = generate_synthetic_data(
        scenario_4w, seed=42, end_dt_utc=end_dt, calendar_events=events
    )

    mall_weekend = [
        b.count
        for b in res.buckets
        if b.hotspot_kind == "mall" and b.bucket_start.weekday() >= 5
    ]
    mall_weekday = [
        b.count
        for b in res.buckets
        if b.hotspot_kind == "mall" and b.bucket_start.weekday() < 4
    ]
    assert sum(mall_weekend) / len(mall_weekend) > sum(mall_weekday) / len(mall_weekday)

    out_file = tmp_path / "synth_reqs.jsonl"
    save_synthetic_requests_jsonl(res.requests[:10], out_file)
    text = out_file.read_text(encoding="utf-8")
    assert "SYNTHETIC DATA ONLY" in text
    assert '"source": "synthetic"' in text
