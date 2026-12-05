"""Chronological replay simulator and evaluation runner for RideHive AI (M9)."""

from __future__ import annotations

import argparse
import hashlib
import math
import time
from dataclasses import asdict, dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

import numpy as np

from ridehive_ai.config.settings import FareConfig, MatchingConfig, NudgeConfig
from ridehive_ai.forecasting.backtest import passes_promotion_gate, run_rolling_origin_backtest
from ridehive_ai.forecasting.features import build_feature_dataframe
from ridehive_ai.forecasting.synthetic import (
    CalendarEvent,
    default_sample_calendar,
    generate_synthetic_data,
    load_scenario,
)
from ridehive_ai.geo.utils import to_ist
from ridehive_ai.matching.constraints import (
    ExistingPool,
    RideRequest,
    intersect_time_windows,
    shifted_request,
)
from ridehive_ai.matching.packing import evaluate_insertion, solve_set_packing
from ridehive_ai.matching.route_eval import (
    enrich_request_direct_metrics,
    evaluate_group_feasibility,
)
from ridehive_ai.matching.shareability import enumerate_candidate_groups
from ridehive_ai.nudges.candidates import evaluate_shift_nudge
from ridehive_ai.routing.provider import HaversineRoutingProvider
from sim.report import generate_charts, render_evaluation_report, save_csv_artifacts

NudgeTier = Literal["low", "medium", "high"]


@dataclass(frozen=True, slots=True)
class SimRequestItem:
    request: RideRequest
    arrival_ts: datetime
    u_nudge: float


@dataclass(frozen=True, slots=True)
class PolicyMetrics:
    seed: int
    policy: str
    total_requests: int
    matched_requests: int
    match_rate: float
    avg_saving_inr: float
    avg_saving_pct: float
    avg_detour_min: float
    avg_shift_min: float
    pool_fill_rate: float
    total_pools: int
    avg_group_size: float
    nudges_sent: int
    nudges_accepted: int
    runtime_ms: int


def nudge_acceptance_prob(saving_inr: float, abs_shift_min: int, tier: NudgeTier) -> float:
    """Assumed acceptance curve: increases with INR saving, decreases with |shift_min|."""
    # Logistic logit centered cleanly per scenario tier (all synthetic assumptions)
    tier_params: dict[NudgeTier, tuple[float, float]] = {
        "low": (-1.65, 0.35),
        "medium": (-0.65, 0.65),
        "high": (0.20, 0.85),
    }
    intercept, scale = tier_params[tier]
    logit = intercept + 0.015 * max(0.0, saving_inr) - 0.045 * max(0, abs_shift_min)
    prob = scale / (1.0 + math.exp(-logit))
    return max(0.02, min(0.92, prob))


def _prepare_stream(
    scenario: dict[str, Any],
    seed: int,
    days: int,
    routing: HaversineRoutingProvider,
    fare_cfg: FareConfig,
) -> tuple[list[SimRequestItem], datetime, datetime]:
    sim_scenario = dict(scenario)
    sim_scenario["history_weeks"] = max(2, math.ceil(days / 7) + 1)
    end_dt = datetime(2026, 12, 1, 0, 0, tzinfo=UTC)
    start_dt = end_dt - timedelta(days=days)

    gen = generate_synthetic_data(
        sim_scenario, seed=seed, end_dt_utc=end_dt, generate_requests=True
    )
    rng = np.random.default_rng(seed * 997 + 13)

    items: list[SimRequestItem] = []
    for req in gen.requests:
        if req.preferred_departure < start_dt or req.preferred_departure >= end_dt:
            continue
        enriched = enrich_request_direct_metrics(req, routing, fare_cfg)
        lead_min = int(rng.integers(35, 165))
        arrival = max(start_dt, enriched.preferred_departure - timedelta(minutes=lead_min))
        # Deterministic uniform draw per request for variance-reduced CRN across nudge tiers
        u_hash = hashlib.sha256(f"{seed}:{enriched.id}".encode()).digest()
        u_val = int.from_bytes(u_hash[:8], "big") / float(2**64)
        items.append(SimRequestItem(request=enriched, arrival_ts=arrival, u_nudge=u_val))

    items.sort(key=lambda it: (it.arrival_ts, it.request.preferred_departure, it.request.id))
    return items, start_dt, end_dt


def _make_pool_from_requests(
    pool_id: str,
    members: list[RideRequest],
    departs_at: datetime,
    window_start: datetime,
    window_end: datetime,
    capacity: int,
    origin_kind: str,
) -> ExistingPool:
    first = members[0]
    women_only = any(m.women_only_required for m in members)
    return ExistingPool(
        id=pool_id,
        origin_name=first.origin_name,
        destination_name=first.destination_name,
        origin=first.origin,
        destination=first.destination,
        departs_at=departs_at,
        window_start=window_start,
        window_end=window_end,
        capacity=capacity,
        seats_taken=sum(m.seats for m in members),
        women_only=women_only,
        origin_kind=origin_kind,
        direction=first.direction,
        hotspot_id=first.hotspot_id,
        members=tuple(members),
    )


def _finalize_pools_metrics(
    seed: int,
    policy: str,
    total_requests: int,
    final_pools: list[ExistingPool],
    routing: HaversineRoutingProvider,
    matching_cfg: MatchingConfig,
    fare_cfg: FareConfig,
    nudges_sent: int,
    nudges_accepted: int,
    runtime_ms: int,
    fallback_stats: dict[str, tuple[float, float, float, float]] | None = None,
) -> PolicyMetrics:
    matched_count = 0
    savings_inr: list[float] = []
    savings_pct: list[float] = []
    detours_min: list[float] = []
    shifts_min: list[float] = []
    multi_pools = [p for p in final_pools if len(p.members) >= 2]
    fill_rates: list[float] = []
    group_sizes: list[int] = []

    for pool in multi_pools:
        members = list(pool.members)
        matched_count += len(members)
        group_sizes.append(len(members))
        fill_rates.append(min(1.0, pool.seats_taken / max(1, pool.capacity)))

        grp = evaluate_group_feasibility(
            members,
            routing=routing,
            matching_cfg=matching_cfg,
            fare_cfg=fare_cfg,
            capacity=pool.capacity,
        )
        for m in members:
            if grp is not None and m.id in grp.member_saving_paise:
                sav_paise = max(0, grp.member_saving_paise[m.id])
                sav_inr = sav_paise / 100.0
                pct = sav_paise / float(m.solo_fare_paise) if m.solo_fare_paise > 0 else 0.0
                det = max(0.0, grp.member_detour_minutes.get(m.id, 0.0))
                sh = abs((grp.departure_ts - m.preferred_departure).total_seconds()) / 60.0
            elif fallback_stats and m.id in fallback_stats:
                sav_inr, pct, det, sh = fallback_stats[m.id]
            else:
                # Approximate equal split fallback if shifted boundary moved slightly
                shares = max(2, len(members))
                sav_inr = max(0.0, (m.solo_fare_paise * (1.0 - 1.0 / shares)) / 100.0)
                pct = max(0.0, 1.0 - 1.0 / shares)
                det = 3.0
                sh = abs((pool.departs_at - m.preferred_departure).total_seconds()) / 60.0

            savings_inr.append(sav_inr)
            savings_pct.append(pct)
            detours_min.append(det)
            shifts_min.append(sh)

    # All-rider average treats unmatched solo riders as 0 saving; detour/shift over matched
    avg_saving_all = sum(savings_inr) / max(1, total_requests)
    avg_saving_pct_all = sum(savings_pct) / max(1, total_requests)
    avg_detour = sum(detours_min) / max(1, len(detours_min))
    avg_shift = sum(shifts_min) / max(1, len(shifts_min))
    pool_fill = sum(fill_rates) / max(1, len(fill_rates))
    avg_grp = sum(group_sizes) / max(1, len(group_sizes))

    return PolicyMetrics(
        seed=seed,
        policy=policy,
        total_requests=total_requests,
        matched_requests=matched_count,
        match_rate=matched_count / max(1, total_requests),
        avg_saving_inr=avg_saving_all,
        avg_saving_pct=avg_saving_pct_all,
        avg_detour_min=avg_detour,
        avg_shift_min=avg_shift,
        pool_fill_rate=pool_fill,
        total_pools=len(multi_pools),
        avg_group_size=avg_grp,
        nudges_sent=nudges_sent,
        nudges_accepted=nudges_accepted,
        runtime_ms=runtime_ms,
    )


def simulate_seed_fcfs(
    seed: int,
    stream: list[SimRequestItem],
    routing: HaversineRoutingProvider,
    matching_cfg: MatchingConfig,
    fare_cfg: FareConfig,
) -> PolicyMetrics:
    """Policy A: chronological first-come-first-served pool creation and greedy join."""
    t0 = time.perf_counter()
    active_pools: list[ExistingPool] = []
    departed_pools: list[ExistingPool] = []
    pool_seq = 0

    for item in stream:
        req = item.request
        still_open: list[ExistingPool] = []
        for p in active_pools:
            if p.departs_at <= item.arrival_ts:
                departed_pools.append(p)
            else:
                still_open.append(p)
        active_pools = still_open

        joined = False
        for idx, pool in enumerate(active_pools):
            options = evaluate_insertion(
                req, [pool], routing=routing, matching_cfg=matching_cfg, fare_cfg=fare_cfg
            )
            if options:
                grp = options[0]
                new_members = list(pool.members) + [req]
                win = intersect_time_windows(
                    new_members, pool_window=(pool.window_start, pool.window_end)
                )
                w_start, w_end = win if win else (pool.window_start, pool.window_end)
                active_pools[idx] = _make_pool_from_requests(
                    pool.id,
                    new_members,
                    departs_at=grp.departure_ts,
                    window_start=w_start,
                    window_end=w_end,
                    capacity=pool.capacity,
                    origin_kind=pool.origin_kind,
                )
                joined = True
                break

        if not joined:
            pool_seq += 1
            active_pools.append(
                _make_pool_from_requests(
                    pool_id=f"fcfs-{seed}-{pool_seq}",
                    members=[req],
                    departs_at=req.preferred_departure,
                    window_start=req.earliest_departure,
                    window_end=req.latest_departure,
                    capacity=matching_cfg.capacity_default,
                    origin_kind="user_created",
                )
            )

    all_pools = departed_pools + active_pools
    rt_ms = int((time.perf_counter() - t0) * 1000)
    return _finalize_pools_metrics(
        seed=seed,
        policy="fcfs",
        total_requests=len(stream),
        final_pools=all_pools,
        routing=routing,
        matching_cfg=matching_cfg,
        fare_cfg=fare_cfg,
        nudges_sent=0,
        nudges_accepted=0,
        runtime_ms=rt_ms,
    )


def simulate_seed_optimised(
    seed: int,
    stream: list[SimRequestItem],
    start_dt: datetime,
    end_dt: datetime,
    routing: HaversineRoutingProvider,
    matching_cfg: MatchingConfig,
    fare_cfg: FareConfig,
    nudge_cfg: NudgeConfig,
    nudge_tier: NudgeTier | None = None,
) -> PolicyMetrics:
    """Policies B & C: 5-minute batch shareability + CP-SAT set packing (+ optional nudges)."""
    t0 = time.perf_counter()
    policy = "optimised" if nudge_tier is None else f"nudges_{nudge_tier}"
    tick_step = timedelta(minutes=matching_cfg.batch_interval_minutes)

    idx_next = 0
    waiting: list[SimRequestItem] = []
    active_pools: list[ExistingPool] = []
    departed_pools: list[ExistingPool] = []
    pool_seq = 0

    nudges_sent = 0
    nudges_accepted = 0
    nudged_requests: set[str] = set()
    user_daily_pushes: dict[tuple[str, str], int] = {}
    user_last_nudge: dict[str, datetime] = {}

    tick = start_dt + tick_step
    final_horizon = end_dt + timedelta(hours=3)
    while tick <= final_horizon:
        # 1. Finalize departed pools
        still_active: list[ExistingPool] = []
        for p in active_pools:
            if p.departs_at <= tick:
                departed_pools.append(p)
            else:
                still_active.append(p)
        active_pools = still_active

        # 2. Expire overdue waiting requests
        waiting = [it for it in waiting if it.request.latest_departure > tick]

        # 3. Admit new arrivals up to current tick
        arrived_new = False
        while idx_next < len(stream) and stream[idx_next].arrival_ts <= tick:
            waiting.append(stream[idx_next])
            idx_next += 1
            arrived_new = True

        # Only run solver/nudger when something changed or waiting requests are near departure
        if (arrived_new or waiting) and (len(waiting) >= 2 or (active_pools and waiting)):
            wait_reqs = [it.request for it in waiting]
            wait_map = {it.request.id: it for it in waiting}
            groups = enumerate_candidate_groups(
                wait_reqs,
                routing=routing,
                matching_cfg=matching_cfg,
                fare_cfg=fare_cfg,
                existing_pools=active_pools,
            )
            if groups:
                packing = solve_set_packing(groups, time_limit_seconds=1.0)
                consumed_ids: set[str] = set()
                pool_index = {p.id: i for i, p in enumerate(active_pools)}
                for grp in packing.selected_groups:
                    added_reqs = [
                        wait_map[rid].request for rid in grp.request_ids if rid in wait_map
                    ]
                    if not added_reqs:
                        continue
                    consumed_ids.update(grp.request_ids)
                    if grp.existing_pool_id and grp.existing_pool_id in pool_index:
                        p_idx = pool_index[grp.existing_pool_id]
                        old_p = active_pools[p_idx]
                        new_members = list(old_p.members) + added_reqs
                        win = intersect_time_windows(
                            new_members, pool_window=(old_p.window_start, old_p.window_end)
                        )
                        w_start, w_end = win if win else (old_p.window_start, old_p.window_end)
                        active_pools[p_idx] = _make_pool_from_requests(
                            old_p.id,
                            new_members,
                            departs_at=grp.departure_ts,
                            window_start=w_start,
                            window_end=w_end,
                            capacity=old_p.capacity,
                            origin_kind=old_p.origin_kind,
                        )
                    elif len(added_reqs) >= 2:
                        pool_seq += 1
                        win = intersect_time_windows(added_reqs)
                        w_start, w_end = (
                            win
                            if win
                            else (added_reqs[0].earliest_departure, added_reqs[0].latest_departure)
                        )
                        active_pools.append(
                            _make_pool_from_requests(
                                pool_id=f"opt-{seed}-{pool_seq}",
                                members=added_reqs,
                                departs_at=grp.departure_ts,
                                window_start=w_start,
                                window_end=w_end,
                                capacity=matching_cfg.capacity_default,
                                origin_kind="system_matched",
                            )
                        )
                if consumed_ids:
                    waiting = [it for it in waiting if it.request.id not in consumed_ids]

        # 4. Counterfactual shift nudges for remaining unmatched riders (Policy C)
        if nudge_tier is not None and waiting and active_pools:
            ist_hour = to_ist(tick).hour
            in_quiet = (
                ist_hour >= nudge_cfg.quiet_hours_start_ist
                or ist_hour < nudge_cfg.quiet_hours_end_ist
            )
            if not in_quiet:
                ist_day_key = to_ist(tick).date().isoformat()
                open_with_space = [p for p in active_pools if p.seats_taken < p.capacity]
                still_waiting: list[SimRequestItem] = []
                for it in waiting:
                    req = it.request
                    mins_to_dep = (req.preferred_departure - tick).total_seconds() / 60.0
                    if (
                        req.id in nudged_requests
                        or mins_to_dep < nudge_cfg.departure_cutoff_minutes
                        or not open_with_space
                    ):
                        still_waiting.append(it)
                        continue

                    pushes_today = user_daily_pushes.get((req.user_id, ist_day_key), 0)
                    last_push = user_last_nudge.get(req.user_id)
                    if pushes_today >= nudge_cfg.daily_push_cap:
                        still_waiting.append(it)
                        continue
                    if (
                        last_push is not None
                        and (tick - last_push).total_seconds() < nudge_cfg.cooldown_hours * 3600
                    ):
                        still_waiting.append(it)
                        continue

                    cand = evaluate_shift_nudge(
                        req,
                        candidate_pools=open_with_space,
                        routing=routing,
                        matching_cfg=matching_cfg,
                        fare_cfg=fare_cfg,
                        nudge_cfg=nudge_cfg,
                    )
                    if cand is None:
                        still_waiting.append(it)
                        continue

                    nudged_requests.add(req.id)
                    nudges_sent += 1
                    user_daily_pushes[(req.user_id, ist_day_key)] = pushes_today + 1
                    user_last_nudge[req.user_id] = tick

                    p_acc = nudge_acceptance_prob(
                        float(cand.payload.saving_inr),
                        abs(cand.payload.shift_minutes),
                        nudge_tier,
                    )
                    if it.u_nudge < p_acc:
                        shifted = shifted_request(req, cand.payload.shift_minutes)
                        # Insert into target pool safely
                        inserted = False
                        for p_idx, pool in enumerate(active_pools):
                            if (
                                pool.id == cand.pool_id
                                and pool.seats_taken + shifted.seats <= pool.capacity
                            ):
                                new_members = list(pool.members) + [shifted]
                                win = intersect_time_windows(
                                    new_members, pool_window=(pool.window_start, pool.window_end)
                                )
                                w_start, w_end = (
                                    win if win else (pool.window_start, pool.window_end)
                                )
                                active_pools[p_idx] = _make_pool_from_requests(
                                    pool.id,
                                    new_members,
                                    departs_at=pool.departs_at,
                                    window_start=w_start,
                                    window_end=w_end,
                                    capacity=pool.capacity,
                                    origin_kind=pool.origin_kind,
                                )
                                open_with_space = [
                                    p for p in active_pools if p.seats_taken < p.capacity
                                ]
                                nudges_accepted += 1
                                inserted = True
                                break
                        if not inserted:
                            still_waiting.append(it)
                    else:
                        still_waiting.append(it)
                waiting = still_waiting

        tick += tick_step
        if idx_next >= len(stream) and not waiting and not active_pools:
            break

    all_pools = departed_pools + active_pools
    rt_ms = int((time.perf_counter() - t0) * 1000)
    return _finalize_pools_metrics(
        seed=seed,
        policy=policy,
        total_requests=len(stream),
        final_pools=all_pools,
        routing=routing,
        matching_cfg=matching_cfg,
        fare_cfg=fare_cfg,
        nudges_sent=nudges_sent,
        nudges_accepted=nudges_accepted,
        runtime_ms=rt_ms,
    )


def summarize_across_seeds(per_seed: list[PolicyMetrics]) -> dict[str, dict[str, Any]]:
    """Aggregate mean and 95% confidence interval across seeds per policy."""
    grouped: dict[str, list[PolicyMetrics]] = {}
    for m in per_seed:
        grouped.setdefault(m.policy, []).append(m)

    metric_fields = (
        "match_rate",
        "avg_saving_inr",
        "avg_saving_pct",
        "avg_detour_min",
        "avg_shift_min",
        "pool_fill_rate",
        "avg_group_size",
        "nudges_sent",
        "nudges_accepted",
        "runtime_ms",
    )

    summary: dict[str, dict[str, Any]] = {}
    for policy, items in grouped.items():
        n = len(items)
        pol_summary: dict[str, Any] = {"n_seeds": n}
        for field_name in metric_fields:
            vals = np.array([float(getattr(it, field_name)) for it in items], dtype=np.float64)
            mean = float(np.mean(vals))
            std = float(np.std(vals, ddof=1)) if n > 1 else 0.0
            half_ci = 1.96 * std / math.sqrt(n) if n > 1 else 0.0
            pol_summary[field_name] = {
                "mean": mean,
                "std": std,
                "ci95_low": mean - half_ci,
                "ci95_high": mean + half_ci,
            }
        summary[policy] = pol_summary
    return summary


def run_forecasting_eval(scenario: dict[str, Any], seed: int = 42) -> dict[str, Any]:
    """Run rolling-origin backtest on full synthetic scenario history."""
    end_dt = datetime(2026, 12, 1, 0, 0, tzinfo=UTC)
    events: list[CalendarEvent] = default_sample_calendar(to_ist(end_dt).date())
    gen = generate_synthetic_data(
        scenario, seed=seed, end_dt_utc=end_dt, calendar_events=events, generate_requests=False
    )
    rows = [
        {
            "hotspot_name": b.hotspot_name,
            "hotspot_kind": b.hotspot_kind,
            "direction": b.direction,
            "bucket_start": b.bucket_start,
            "count": b.count,
        }
        for b in gen.buckets
    ]
    df = build_feature_dataframe(
        rows, events, bucket_minutes=int(scenario.get("time_bucket_minutes", 30))
    )
    bt = run_rolling_origin_backtest(df, n_origins=3, min_riders=2, prob_threshold=0.60)
    passed, gate_reason = passes_promotion_gate(bt, promotion_margin=0.10)
    bt["history_weeks"] = int(scenario.get("history_weeks", 16))
    bt["passes_promotion_gate"] = f"{passed} ({gate_reason})"
    bt["models"] = {
        k: bt[k]
        for k in ("lightgbm_poisson", "baseline_seasonal_naive", "baseline_historical_mean")
        if k in bt
    }
    return bt


def run_simulation_suite(
    scenario_path: Path,
    n_seeds: int = 20,
    days: int = 14,
    out_dir: Path | None = None,
    charts_dir: Path | None = None,
    report_path: Path | None = None,
) -> dict[str, Any]:
    """Execute full multi-seed policy simulation, forecast backtest, and report output."""
    scenario = load_scenario(scenario_path)
    routing = HaversineRoutingProvider()
    matching_cfg = MatchingConfig(allow_fallback_proposals=True)
    fare_cfg = FareConfig()
    nudge_cfg = NudgeConfig()

    per_seed: list[PolicyMetrics] = []
    for seed in range(n_seeds):
        stream, start_dt, end_dt = _prepare_stream(
            scenario, seed=seed, days=days, routing=routing, fare_cfg=fare_cfg
        )
        per_seed.append(simulate_seed_fcfs(seed, stream, routing, matching_cfg, fare_cfg))
        per_seed.append(
            simulate_seed_optimised(
                seed, stream, start_dt, end_dt, routing, matching_cfg, fare_cfg, nudge_cfg, None
            )
        )
        for tier in ("low", "medium", "high"):
            t_lit: NudgeTier = tier
            per_seed.append(
                simulate_seed_optimised(
                    seed,
                    stream,
                    start_dt,
                    end_dt,
                    routing,
                    matching_cfg,
                    fare_cfg,
                    nudge_cfg,
                    t_lit,
                )
            )

    summary = summarize_across_seeds(per_seed)
    forecast_eval = run_forecasting_eval(scenario, seed=42)
    per_seed_dicts = [asdict(m) for m in per_seed]

    if out_dir is not None:
        save_csv_artifacts(per_seed_dicts, summary, forecast_eval, out_dir)

    chart_paths: dict[str, Path] = {}
    if charts_dir is not None:
        chart_paths = generate_charts(summary, forecast_eval, charts_dir)

    if report_path is not None:
        if chart_paths:
            rel_paths = {
                k: f"./charts/{p.name}"
                if report_path.parent == (charts_dir.parent if charts_dir else None)
                else str(p)
                for k, p in chart_paths.items()
            }
        else:
            rel_paths = {
                "match_rate": "./charts/match_rate_comparison.png",
                "savings_and_detour": "./charts/savings_and_detour.png",
                "forecast_backtest": "./charts/forecast_backtest_comparison.png",
            }
        render_evaluation_report(
            summary=summary,
            forecast_eval=forecast_eval,
            scenario_name=str(scenario.get("scenario_name", scenario_path.stem)),
            n_seeds=n_seeds,
            days=days,
            chart_rel_paths=rel_paths,
            out_path=report_path,
        )

    return {
        "scenario": scenario.get("scenario_name"),
        "n_seeds": n_seeds,
        "days": days,
        "summary": summary,
        "forecast_eval": forecast_eval,
        "per_seed": per_seed_dicts,
    }


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run RideHive AI simulation suite")
    parser.add_argument(
        "--scenario",
        type=Path,
        default=Path("sim/scenarios/campus_default.yaml"),
        help="Path to synthetic scenario YAML",
    )
    parser.add_argument("--seeds", type=int, default=20, help="Number of random seeds")
    parser.add_argument("--days", type=int, default=14, help="Days per seed to replay")
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("sim/output"),
        help="Directory for CSV output artifacts",
    )
    parser.add_argument(
        "--charts",
        type=Path,
        default=Path("../../docs/ai/charts"),
        help="Directory for generated evaluation PNG charts",
    )
    parser.add_argument(
        "--report",
        type=Path,
        default=Path("../../docs/ai/evaluation-report.md"),
        help="Path for generated markdown evaluation report",
    )
    return parser.parse_args()


def main() -> None:
    args = _parse_args()
    result = run_simulation_suite(
        scenario_path=args.scenario,
        n_seeds=args.seeds,
        days=args.days,
        out_dir=args.out,
        charts_dir=args.charts,
        report_path=args.report,
    )
    print(
        f"Completed simulation: scenario={result['scenario']} "
        f"seeds={args.seeds} days={args.days}"
    )
    for policy, stats in result["summary"].items():
        mr = stats["match_rate"]
        sv = stats["avg_saving_inr"]
        print(
            f"  {policy:14s} match={mr['mean'] * 100:5.1f}% "
            f"[{mr['ci95_low'] * 100:5.1f}%, {mr['ci95_high'] * 100:5.1f}%] "
            f"saving={sv['mean']:5.1f} INR"
        )


if __name__ == "__main__":
    main()
