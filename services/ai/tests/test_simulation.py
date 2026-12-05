"""Tests for chronological policy simulation and evaluation reporting."""

from __future__ import annotations

from pathlib import Path

from sim.run import nudge_acceptance_prob, run_simulation_suite


def test_nudge_acceptance_prob_monotonicity() -> None:
    p_low = nudge_acceptance_prob(80.0, 15, "low")
    p_med = nudge_acceptance_prob(80.0, 15, "medium")
    p_high = nudge_acceptance_prob(80.0, 15, "high")
    assert 0.0 < p_low < p_med < p_high < 1.0

    # Higher saving -> non-decreasing acceptance; larger shift -> non-increasing acceptance
    assert nudge_acceptance_prob(150.0, 15, "medium") > nudge_acceptance_prob(30.0, 15, "medium")
    assert nudge_acceptance_prob(80.0, 30, "medium") < nudge_acceptance_prob(80.0, 15, "medium")


def test_run_simulation_suite_smoke_and_report(tmp_path: Path) -> None:
    scenario_path = Path("sim/scenarios/campus_default.yaml")
    out_dir = tmp_path / "out"
    charts_dir = tmp_path / "docs" / "charts"
    report_path = tmp_path / "docs" / "evaluation-report.md"

    result = run_simulation_suite(
        scenario_path=scenario_path,
        n_seeds=2,
        days=3,
        out_dir=out_dir,
        charts_dir=charts_dir,
        report_path=report_path,
    )

    summary = result["summary"]
    assert {"fcfs", "optimised", "nudges_low", "nudges_medium", "nudges_high"} <= set(
        summary.keys()
    )
    assert (
        summary["nudges_low"]["match_rate"]["mean"] <= summary["nudges_high"]["match_rate"]["mean"]
    )
    assert (
        summary["optimised"]["match_rate"]["mean"] >= summary["fcfs"]["match_rate"]["mean"] - 0.05
    )

    assert (out_dir / "per_seed_metrics.csv").exists()
    assert (out_dir / "policy_summary_95ci.csv").exists()
    assert (out_dir / "forecast_backtest_metrics.csv").exists()
    assert (charts_dir / "match_rate_comparison.png").exists()
    assert (charts_dir / "savings_and_detour.png").exists()
    assert (charts_dir / "forecast_backtest_comparison.png").exists()

    md = report_path.read_text(encoding="utf-8")
    assert "SYNTHETIC" in md
    assert "Known Limitations" in md
    assert "sensitivity range" in md
