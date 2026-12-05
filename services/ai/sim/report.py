"""CSV export, matplotlib chart generation, and evaluation report rendering."""

from __future__ import annotations

import csv
from pathlib import Path
from typing import Any

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

POLICY_LABELS: dict[str, str] = {
    "fcfs": "A. Baseline (FCFS)",
    "optimised": "B. Optimised Matching",
    "nudges_low": "C1. + Nudges (Low)",
    "nudges_medium": "C2. + Nudges (Medium)",
    "nudges_high": "C3. + Nudges (High)",
}


def save_csv_artifacts(
    per_seed_rows: list[dict[str, Any]],
    summary: dict[str, dict[str, Any]],
    forecast_eval: dict[str, Any],
    out_dir: Path,
) -> None:
    """Save raw per-seed metrics, summary CIs, and forecast backtest tables to CSV."""
    out_dir.mkdir(parents=True, exist_ok=True)

    if per_seed_rows:
        per_seed_path = out_dir / "per_seed_metrics.csv"
        fieldnames = list(per_seed_rows[0].keys())
        with per_seed_path.open("w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(fh, fieldnames=fieldnames)
            writer.writeheader()
            writer.writerows(per_seed_rows)

    summary_path = out_dir / "policy_summary_95ci.csv"
    if summary:
        flat_rows: list[dict[str, Any]] = []
        for policy_key, metrics in summary.items():
            row: dict[str, Any] = {"policy": policy_key}
            for metric_name, stats in metrics.items():
                if isinstance(stats, dict):
                    row[f"{metric_name}_mean"] = stats["mean"]
                    row[f"{metric_name}_ci95_low"] = stats["ci95_low"]
                    row[f"{metric_name}_ci95_high"] = stats["ci95_high"]
                else:
                    row[metric_name] = stats
            flat_rows.append(row)
        with summary_path.open("w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(fh, fieldnames=list(flat_rows[0].keys()))
            writer.writeheader()
            writer.writerows(flat_rows)

    forecast_path = out_dir / "forecast_backtest_metrics.csv"
    models = forecast_eval.get("models", {})
    if models:
        f_rows: list[dict[str, Any]] = []
        for model_name, m_dict in models.items():
            f_rows.append(
                {
                    "model": model_name,
                    "mae": m_dict.get("mae"),
                    "rmse": m_dict.get("rmse"),
                    "poisson_deviance": m_dict.get("poisson_deviance"),
                    "precision_at_threshold": m_dict.get("precision_at_threshold"),
                    "recall_at_threshold": m_dict.get("recall_at_threshold"),
                    "calibration_ece": m_dict.get("calibration_ece"),
                }
            )
        with forecast_path.open("w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(fh, fieldnames=list(f_rows[0].keys()))
            writer.writeheader()
            writer.writerows(f_rows)


def generate_charts(
    summary: dict[str, dict[str, Any]],
    forecast_eval: dict[str, Any],
    charts_dir: Path,
) -> dict[str, Path]:
    """Render light-theme evaluation PNG charts and return mapping of name -> path."""
    charts_dir.mkdir(parents=True, exist_ok=True)
    plt.rcParams.update(
        {
            "figure.facecolor": "#FFFFFF",
            "axes.facecolor": "#FAF9F7",
            "axes.edgecolor": "#E0DDD8",
            "axes.labelcolor": "#1E1F21",
            "text.color": "#1E1F21",
            "xtick.color": "#5B5D63",
            "ytick.color": "#5B5D63",
            "font.size": 10,
        }
    )

    policy_order = [
        k
        for k in ("fcfs", "optimised", "nudges_low", "nudges_medium", "nudges_high")
        if k in summary
    ]
    labels = [POLICY_LABELS[k] for k in policy_order]
    bar_colors = ["#8A8D93", "#2E6F5E", "#5A9E89", "#3B8570", "#1F5749"][: len(policy_order)]

    # 1. Match rate with 95% CI error bars
    match_means = [summary[k]["match_rate"]["mean"] * 100.0 for k in policy_order]
    match_errs = [
        (summary[k]["match_rate"]["ci95_high"] - summary[k]["match_rate"]["mean"]) * 100.0
        for k in policy_order
    ]

    fig, ax = plt.subplots(figsize=(8.5, 4.6))
    x = list(range(len(policy_order)))
    bars = ax.bar(
        x,
        match_means,
        yerr=match_errs,
        capsize=5,
        color=bar_colors,
        edgecolor="#1E1F21",
        linewidth=0.6,
    )
    ax.set_xticks(x)
    ax.set_xticklabels(labels, rotation=15, ha="right")
    ax.set_ylabel("Match Rate (%)")
    ax.set_ylim(0, min(105.0, max(match_means, default=50.0) + 18.0))
    ax.set_title("Rider Match Rate by Policy (95% CI across seeds) — SYNTHETIC DEMAND")
    ax.grid(axis="y", linestyle="--", alpha=0.35)
    for bar, val in zip(bars, match_means, strict=True):
        ax.text(
            bar.get_x() + bar.get_width() / 2,
            val + 1.8,
            f"{val:.1f}%",
            ha="center",
            va="bottom",
            fontsize=9,
        )
    fig.tight_layout()
    match_chart = charts_dir / "match_rate_comparison.png"
    fig.savefig(match_chart, dpi=150)
    plt.close(fig)

    # 2. Savings (INR) & Detour (min) side-by-side
    sav_means = [summary[k]["avg_saving_inr"]["mean"] for k in policy_order]
    sav_errs = [
        summary[k]["avg_saving_inr"]["ci95_high"] - summary[k]["avg_saving_inr"]["mean"]
        for k in policy_order
    ]
    det_means = [summary[k]["avg_detour_min"]["mean"] for k in policy_order]
    det_errs = [
        summary[k]["avg_detour_min"]["ci95_high"] - summary[k]["avg_detour_min"]["mean"]
        for k in policy_order
    ]

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11.0, 4.4))
    ax1.bar(
        x, sav_means, yerr=sav_errs, capsize=4, color=bar_colors, edgecolor="#1E1F21", linewidth=0.6
    )
    ax1.set_xticks(x)
    ax1.set_xticklabels(labels, rotation=18, ha="right", fontsize=8.5)
    ax1.set_ylabel("Avg Saving per Rider (INR)")
    ax1.set_title("Mean Fare Saving (INR, Placeholder Tariff)")
    ax1.grid(axis="y", linestyle="--", alpha=0.35)

    ax2.bar(
        x, det_means, yerr=det_errs, capsize=4, color=bar_colors, edgecolor="#1E1F21", linewidth=0.6
    )
    ax2.set_xticks(x)
    ax2.set_xticklabels(labels, rotation=18, ha="right", fontsize=8.5)
    ax2.set_ylabel("Avg Added Detour (min)")
    ax2.set_title("Mean Detour Among Matched Riders (min)")
    ax2.grid(axis="y", linestyle="--", alpha=0.35)
    fig.suptitle("Fare Savings vs. Route Detour (95% CI) — SYNTHETIC DEMAND", fontsize=11, y=1.01)
    fig.tight_layout()
    sav_chart = charts_dir / "savings_and_detour.png"
    fig.savefig(sav_chart, dpi=150, bbox_inches="tight")
    plt.close(fig)

    # 3. Synthetic forecasting rolling-origin backtest & calibration curve
    models = forecast_eval.get("models", {})
    m_keys = [
        m
        for m in ("lightgbm_poisson", "baseline_seasonal_naive", "baseline_historical_mean")
        if m in models
    ]
    m_labels = {
        "lightgbm_poisson": "LightGBM Poisson",
        "baseline_seasonal_naive": "Seasonal Naive (7d)",
        "baseline_historical_mean": "Historical Mean",
    }

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(10.5, 4.3))
    if m_keys:
        maes = [float(models[k]["mae"]) for k in m_keys]
        devs = [float(models[k]["poisson_deviance"]) for k in m_keys]
        mx = list(range(len(m_keys)))
        width = 0.35
        ax1.bar([i - width / 2 for i in mx], maes, width=width, label="MAE", color="#2E6F5E")
        ax1.bar(
            [i + width / 2 for i in mx],
            devs,
            width=width,
            label="Poisson Deviance",
            color="#E07A5F",
        )
        ax1.set_xticks(mx)
        ax1.set_xticklabels([m_labels[k] for k in m_keys], rotation=12, ha="right", fontsize=9)
        ax1.set_ylabel("Error / Deviance (lower is better)")
        ax1.set_title("Synthetic Backtest Error")
        ax1.legend(frameon=False, fontsize=8.5)
        ax1.grid(axis="y", linestyle="--", alpha=0.35)

        lgb_bins = models.get("lightgbm_poisson", {}).get("calibration_bins", [])
        non_empty = [b for b in lgb_bins if b["count"] > 0]
        if non_empty:
            preds = [b["mean_predicted_prob"] for b in non_empty]
            obs = [b["observed_freq"] for b in non_empty]
            ax2.plot([0, 1], [0, 1], linestyle="--", color="#8A8D93", label="Perfect calibration")
            ax2.plot(
                preds, obs, marker="o", color="#2E6F5E", linewidth=2, label="LightGBM (NB probs)"
            )
            ax2.set_xlim(0, 1)
            ax2.set_ylim(0, 1)
            ax2.set_xlabel("Mean Predicted P(count >= 2)")
            ax2.set_ylabel("Observed Frequency")
            ax2.set_title("Reliability Diagram (Synthetic)")
            ax2.legend(frameon=False, fontsize=8.5)
            ax2.grid(True, linestyle="--", alpha=0.35)

    fig.suptitle("Forecasting Rolling-Origin Backtest — SYNTHETIC DATA ONLY", fontsize=11, y=1.01)
    fig.tight_layout()
    fc_chart = charts_dir / "forecast_backtest_comparison.png"
    fig.savefig(fc_chart, dpi=150, bbox_inches="tight")
    plt.close(fig)

    return {
        "match_rate": match_chart,
        "savings_and_detour": sav_chart,
        "forecast_backtest": fc_chart,
    }


def render_evaluation_report(
    summary: dict[str, dict[str, Any]],
    forecast_eval: dict[str, Any],
    scenario_name: str,
    n_seeds: int,
    days: int,
    chart_rel_paths: dict[str, str],
    out_path: Path,
) -> None:
    """Write docs/ai/evaluation-report.md from measured simulation & backtest outputs."""
    out_path.parent.mkdir(parents=True, exist_ok=True)

    def fmt_ci(
        stats: dict[str, float], scale: float = 1.0, decimals: int = 1, suffix: str = ""
    ) -> str:
        mean = stats["mean"] * scale
        low = stats["ci95_low"] * scale
        high = stats["ci95_high"] * scale
        return f"{mean:.{decimals}f}{suffix} [{low:.{decimals}f}, {high:.{decimals}f}]"

    policy_order = [
        k
        for k in ("fcfs", "optimised", "nudges_low", "nudges_medium", "nudges_high")
        if k in summary
    ]

    policy_rows = []
    for key in policy_order:
        s = summary[key]
        nudges_str = (
            f"{s['nudges_accepted']['mean']:.1f} / {s['nudges_sent']['mean']:.1f}"
            if key.startswith("nudges_")
            else "N/A"
        )
        policy_rows.append(
            "| "
            + " | ".join(
                [
                    POLICY_LABELS[key],
                    fmt_ci(s["match_rate"], scale=100.0, decimals=1, suffix="%"),
                    fmt_ci(s["avg_saving_inr"], scale=1.0, decimals=1, suffix=" INR"),
                    fmt_ci(s["avg_saving_pct"], scale=100.0, decimals=1, suffix="%"),
                    fmt_ci(s["avg_detour_min"], scale=1.0, decimals=1, suffix=" min"),
                    fmt_ci(s["avg_shift_min"], scale=1.0, decimals=1, suffix=" min"),
                    fmt_ci(s["pool_fill_rate"], scale=100.0, decimals=1, suffix="%"),
                    nudges_str,
                    fmt_ci(s["runtime_ms"], scale=1.0, decimals=0, suffix=" ms"),
                ]
            )
            + " |"
        )

    models = forecast_eval.get("models", {})
    fc_rows = []
    for model_key in ("lightgbm_poisson", "baseline_seasonal_naive", "baseline_historical_mean"):
        if model_key not in models:
            continue
        m = models[model_key]
        fc_rows.append(
            f"| `{model_key}` | {m['mae']:.4f} | {m['rmse']:.4f} | "
            f"{m['poisson_deviance']:.4f} | {m['precision_at_threshold']:.3f} | "
            f"{m['recall_at_threshold']:.3f} | {m['calibration_ece']:.4f} |"
        )

    low_m = summary.get("nudges_low", {}).get("match_rate", {}).get("mean", 0.0) * 100.0
    high_m = summary.get("nudges_high", {}).get("match_rate", {}).get("mean", 0.0) * 100.0
    opt_m = summary.get("optimised", {}).get("match_rate", {}).get("mean", 0.0) * 100.0
    fcfs_m = summary.get("fcfs", {}).get("match_rate", {}).get("mean", 0.0) * 100.0

    lines = [
        "# RideHive AI Evaluation Report (SYNTHETIC & SIMULATION ONLY)",
        "",
        (
            "> **IMPORTANT DISCLOSURE:** Every demand count, rider trajectory, fare saving, "
            "and nudge acceptance curve in this report comes from **SYNTHETIC** assumptions "
            "configured in `services/ai/sim/scenarios/campus_default.yaml` using "
            "`HaversineRoutingProvider` fallback geometry and placeholder INR tariff constants "
            "(`base=₹50, per_km=₹14, per_min=₹1.5`). None of these numbers are real measurements."
        ),
        "",
        "## 1. Experiment Setup",
        "",
        f"- **Scenario:** `{scenario_name}` (BMU campus + 14 Delhi-NCR hotspots)",
        f"- **Replay Window:** {days} days per seed, replayed chronologically in 5-min ticks",
        (
            f"- **Random Seeds:** {n_seeds} independent seeds (`seed = 0..{n_seeds - 1}`), "
            "reported as mean and 95% confidence interval (`mean ± 1.96 * SD / sqrt(n)`)"
        ),
        "- **Dispatch Policies Evaluated:**",
        (
            "  - **A. Baseline (FCFS):** Immediate first-come-first-served insertion into "
            "first compatible waiting pool (no batch optimisation, no nudges)."
        ),
        (
            "  - **B. Optimised Matching:** Periodic 5-minute shareability clique enumeration "
            "+ OR-Tools CP-SAT set packing (detour <= min(12 min, 30%), savings >= max(₹20, 10%), "
            "women-only strictly enforced)."
        ),
        (
            "  - **C. Optimised Matching + Shift Nudges (Sensitivity Range):** Evaluates "
            "counterfactual `±15 / ±30 min` shifts (savings >= max(₹25, 15%), quiet hours "
            "22:00-07:00 IST, daily cap=2) under **three assumed rider acceptance curves** "
            "(`low`, `medium`, `high`). Because nudge acceptance is unobserved behavior, results "
            "are reported strictly as a sensitivity range (`low` to `high`)."
        ),
        "",
        "## 2. Matching & Nudge Policy Comparison (Mean [95% CI])",
        "",
        (
            "| Policy | Match Rate | Avg Saving (INR) | Avg Saving (%) | Avg Detour | "
            "Avg Abs Shift | Pool Fill Rate | Nudges Accepted / Sent | Runtime / Seed |"
        ),
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        *policy_rows,
        "",
        (
            f"- On this synthetic scenario, Optimised batch matching lifts match rate from "
            f"**{fcfs_m:.1f}%** (FCFS) to **{opt_m:.1f}%**."
        ),
        (
            f"- Adding counterfactual shift nudges yields a **sensitivity range of "
            f"{low_m:.1f}% (low acceptance assumption) to {high_m:.1f}% "
            f"(high acceptance assumption)**."
        ),
        "",
        f"![Match Rate Comparison]({chart_rel_paths['match_rate']})",
        "",
        f"![Savings and Detour]({chart_rel_paths['savings_and_detour']})",
        "",
        "## 3. Demand Forecasting Rolling-Origin Backtest (SYNTHETIC DATA)",
        "",
        (
            f"- Evaluated over {forecast_eval.get('history_weeks', 16)} weeks of synthetic "
            "demand (`14` hotspots x `2` directions x `30-min` IST buckets) with `3` "
            "rolling-origin cutoffs (last 30% of timeline) and zero leakage (`lag >= 7d`)."
        ),
        (
            "- Negative Binomial dispersion estimate (`alpha`): "
            f"`{forecast_eval.get('dispersion_alpha', 0.0):.4f}`. "
            "Promotion gate passed against both baselines: "
            f"`{forecast_eval.get('passes_promotion_gate', False)}`."
        ),
        "",
        (
            "| Model | MAE | RMSE | Poisson Deviance | Precision@P>=0.60 | "
            "Recall@P>=0.60 | Calibration ECE |"
        ),
        "| --- | --- | --- | --- | --- | --- | --- |",
        *fc_rows,
        "",
        f"![Forecast Backtest Comparison]({chart_rel_paths['forecast_backtest']})",
        "",
        "## 4. Known Limitations & Threats to Validity",
        "",
        (
            "1. **Synthetic demand assumptions:** Request arrival rates, time-of-day peaks, "
            "Friday outbound spikes, exam/break calendar multipliers, and women-only ratios are "
            "authored assumptions in `campus_default.yaml`. Real patterns will differ."
        ),
        (
            "2. **Nudge acceptance is uncalibrated:** The `low`, `medium`, and `high` "
            "acceptance probability functions are assumed parametric curves (`P(accept)` rising "
            "with INR saving and falling with shift minutes). Real elasticity needs telemetry."
        ),
        (
            "3. **Routing geometry:** Offline simulation uses `HaversineRoutingProvider` "
            "(`circuity=1.35`, `32 km/h`) rather than live OSRM road travel times."
        ),
        (
            "4. **Placeholder fare tariff:** Monetary savings depend on placeholder rates "
            "(`base=₹50, per_km=₹14, per_min=₹1.5`) until calibrated via `fare_observations`."
        ),
        (
            "5. **Static behavior during wait:** Simulated riders do not cancel mid-wait "
            "or manually accept competing user-created pools."
        ),
        "",
        "## 5. Reproduction Command",
        "",
        "```bash",
        (
            "cd services/ai && .venv/bin/python -m sim.run "
            f"--scenario sim/scenarios/campus_default.yaml --seeds {n_seeds} --days {days}"
        ),
        "```",
        "",
    ]

    out_path.write_text("\n".join(lines), encoding="utf-8")
