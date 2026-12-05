"""Set packing solver (OR-Tools CP-SAT with greedy warm-start & fallback) and insertion helper."""

from __future__ import annotations

import time
from dataclasses import dataclass

from ortools.sat.python import cp_model

from ridehive_ai.config.settings import FareConfig, MatchingConfig
from ridehive_ai.matching.constraints import CandidateGroup, ExistingPool, RideRequest
from ridehive_ai.matching.route_eval import evaluate_group_feasibility
from ridehive_ai.routing.provider import RoutingProvider


@dataclass(frozen=True, slots=True)
class PackingResult:
    selected_groups: list[CandidateGroup]
    total_value: float
    solver_status: str
    gap: float | None
    runtime_ms: int


def solve_greedy(groups: list[CandidateGroup]) -> tuple[list[CandidateGroup], float]:
    """Select disjoint high-value groups greedily."""
    sorted_groups = sorted(groups, key=lambda g: g.value, reverse=True)
    used_requests: set[str] = set()
    used_pools: set[str] = set()
    chosen: list[CandidateGroup] = []
    total_val = 0.0

    for g in sorted_groups:
        if any(rid in used_requests for rid in g.request_ids):
            continue
        if g.existing_pool_id is not None and g.existing_pool_id in used_pools:
            continue
        chosen.append(g)
        used_requests.update(g.request_ids)
        if g.existing_pool_id is not None:
            used_pools.add(g.existing_pool_id)
        total_val += g.value

    return chosen, total_val


def solve_set_packing(
    groups: list[CandidateGroup],
    time_limit_seconds: float = 5.0,
) -> PackingResult:
    """Solve set packing via OR-Tools CP-SAT, warm-started from greedy, with safe fallback."""
    t0 = time.perf_counter()
    if not groups:
        return PackingResult(
            selected_groups=[],
            total_value=0.0,
            solver_status="EMPTY",
            gap=0.0,
            runtime_ms=0,
        )

    greedy_groups, greedy_val = solve_greedy(groups)
    greedy_keys = {g.group_key for g in greedy_groups}

    try:
        model = cp_model.CpModel()
        x_vars = [model.NewBoolVar(f"g_{i}") for i in range(len(groups))]

        # Warm-start hint from greedy solution
        for idx, g in enumerate(groups):
            model.AddHint(x_vars[idx], 1 if g.group_key in greedy_keys else 0)

        # Each request appears in at most one selected group
        by_req: dict[str, list[int]] = {}
        by_pool: dict[str, list[int]] = {}
        for idx, g in enumerate(groups):
            for rid in g.request_ids:
                by_req.setdefault(rid, []).append(idx)
            if g.existing_pool_id is not None:
                by_pool.setdefault(g.existing_pool_id, []).append(idx)

        for indices in by_req.values():
            if len(indices) > 1:
                model.AddAtMostOne([x_vars[i] for i in indices])

        for indices in by_pool.values():
            if len(indices) > 1:
                model.AddAtMostOne([x_vars[i] for i in indices])

        # Maximize integer-scaled group values
        scale = 1000
        model.Maximize(
            sum(max(1, int(round(g.value * scale))) * x_vars[i] for i, g in enumerate(groups))
        )

        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = float(time_limit_seconds)
        solver.parameters.num_search_workers = 4

        status_code = solver.Solve(model)
        status_name = solver.StatusName(status_code)
        runtime_ms = int((time.perf_counter() - t0) * 1000)

        if status_code in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            chosen = [groups[i] for i in range(len(groups)) if solver.BooleanValue(x_vars[i])]
            chosen_val = sum(g.value for g in chosen)
            if chosen_val + 1e-6 < greedy_val:
                # Never return worse than greedy
                return PackingResult(
                    selected_groups=greedy_groups,
                    total_value=greedy_val,
                    solver_status=f"{status_name}_GREEDY_DOMINATED",
                    gap=0.0,
                    runtime_ms=runtime_ms,
                )
            obj_val = float(solver.ObjectiveValue())
            best_bound = float(solver.BestObjectiveBound())
            gap = abs(best_bound - obj_val) / max(1.0, abs(obj_val))
            return PackingResult(
                selected_groups=chosen,
                total_value=chosen_val,
                solver_status=status_name,
                gap=round(gap, 6),
                runtime_ms=runtime_ms,
            )

        return PackingResult(
            selected_groups=greedy_groups,
            total_value=greedy_val,
            solver_status=f"GREEDY_FALLBACK_{status_name}",
            gap=None,
            runtime_ms=runtime_ms,
        )
    except Exception:
        runtime_ms = int((time.perf_counter() - t0) * 1000)
        return PackingResult(
            selected_groups=greedy_groups,
            total_value=greedy_val,
            solver_status="GREEDY_FALLBACK_ERROR",
            gap=None,
            runtime_ms=runtime_ms,
        )


def solve_exhaustive_for_test(groups: list[CandidateGroup]) -> tuple[list[CandidateGroup], float]:
    """Exact backtracking search over all disjoint subsets (for small instances <= 8)."""
    best_val = 0.0
    best_subset: list[CandidateGroup] = []
    sorted_groups = sorted(groups, key=lambda g: g.value, reverse=True)

    # Suffix upper bound for speed
    n = len(sorted_groups)

    def _dfs(
        idx: int,
        used_reqs: set[str],
        used_pools: set[str],
        cur: list[CandidateGroup],
        cur_val: float,
    ) -> None:
        nonlocal best_val, best_subset
        if cur_val > best_val:
            best_val = cur_val
            best_subset = list(cur)
        if idx >= n:
            return
        # Simple bound: sum of remaining positive values
        rem_ub = sum(sorted_groups[j].value for j in range(idx, n))
        if cur_val + rem_ub <= best_val + 1e-9:
            return

        g = sorted_groups[idx]
        if not any(r in used_reqs for r in g.request_ids) and (
            g.existing_pool_id is None or g.existing_pool_id not in used_pools
        ):
            used_reqs.update(g.request_ids)
            if g.existing_pool_id is not None:
                used_pools.add(g.existing_pool_id)
            cur.append(g)
            _dfs(idx + 1, used_reqs, used_pools, cur, cur_val + g.value)
            cur.pop()
            if g.existing_pool_id is not None:
                used_pools.remove(g.existing_pool_id)
            used_reqs.difference_update(g.request_ids)

        _dfs(idx + 1, used_reqs, used_pools, cur, cur_val)

    _dfs(0, set(), set(), [], 0.0)
    return best_subset, best_val


def evaluate_insertion(
    request: RideRequest,
    candidate_pools: list[ExistingPool],
    routing: RoutingProvider,
    matching_cfg: MatchingConfig,
    fare_cfg: FareConfig,
) -> list[CandidateGroup]:
    """Evaluate inserting a single request into candidate existing pools."""
    feasible: list[CandidateGroup] = []
    for pool in candidate_pools:
        grp = evaluate_group_feasibility(
            [request],
            routing=routing,
            matching_cfg=matching_cfg,
            fare_cfg=fare_cfg,
            capacity=pool.capacity,
            existing_pool=pool,
        )
        if grp is not None:
            feasible.append(grp)
    feasible.sort(key=lambda g: g.value, reverse=True)
    return feasible
