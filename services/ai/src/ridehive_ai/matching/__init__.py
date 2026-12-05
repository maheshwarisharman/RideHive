"""Detour-aware, time-flexible matching package."""

from ridehive_ai.matching.constraints import (
    CandidateGroup,
    ExistingPool,
    RideRequest,
    compute_group_hash,
    detour_limit_minutes,
    shifted_request,
)
from ridehive_ai.matching.packing import (
    PackingResult,
    evaluate_insertion,
    solve_exhaustive_for_test,
    solve_greedy,
    solve_set_packing,
)
from ridehive_ai.matching.route_eval import (
    evaluate_best_route,
    evaluate_group_feasibility,
    generate_precedence_orderings,
)
from ridehive_ai.matching.shareability import build_shareability_edges, enumerate_candidate_groups

__all__ = [
    "CandidateGroup",
    "ExistingPool",
    "PackingResult",
    "RideRequest",
    "build_shareability_edges",
    "compute_group_hash",
    "detour_limit_minutes",
    "enumerate_candidate_groups",
    "evaluate_best_route",
    "evaluate_group_feasibility",
    "evaluate_insertion",
    "generate_precedence_orderings",
    "shifted_request",
    "solve_exhaustive_for_test",
    "solve_greedy",
    "solve_set_packing",
]
