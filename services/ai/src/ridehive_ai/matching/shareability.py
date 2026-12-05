"""Pairwise shareability graph and clique-based candidate group generation."""

from __future__ import annotations

from collections import defaultdict
from itertools import combinations

from ridehive_ai.config.settings import FareConfig, MatchingConfig
from ridehive_ai.matching.constraints import (
    CandidateGroup,
    ExistingPool,
    RideRequest,
    check_blocklists,
    check_capacity,
    check_women_only,
    intersect_time_windows,
)
from ridehive_ai.matching.route_eval import RouteEvalOutcome, evaluate_group_feasibility
from ridehive_ai.routing.provider import RoutingProvider


def build_shareability_edges(
    requests: list[RideRequest],
    routing: RoutingProvider,
    matching_cfg: MatchingConfig,
    fare_cfg: FareConfig,
    capacity_fn: dict[str, int] | None = None,
    route_cache: dict[tuple[str, ...], RouteEvalOutcome | None] | None = None,
) -> tuple[dict[str, set[str]], list[CandidateGroup]]:
    """Build pairwise shareability graph (Santi et al. 2014) using sweep-line on time windows."""
    sorted_reqs = sorted(requests, key=lambda r: r.earliest_departure)
    adj: dict[str, set[str]] = defaultdict(set)
    pair_groups: list[CandidateGroup] = []
    cache = route_cache if route_cache is not None else {}

    n = len(sorted_reqs)
    for i in range(n):
        r1 = sorted_reqs[i]
        for j in range(i + 1, n):
            r2 = sorted_reqs[j]
            if r2.earliest_departure > r1.latest_departure:
                break
            if r1.direction != r2.direction:
                continue
            cap = matching_cfg.capacity_default
            if capacity_fn:
                cap = min(
                    capacity_fn.get(r1.id, matching_cfg.capacity_default),
                    capacity_fn.get(r2.id, matching_cfg.capacity_default),
                )
            if not check_capacity([r1, r2], cap):
                continue
            wo_ok, _ = check_women_only([r1, r2])
            if not wo_ok:
                continue
            if not check_blocklists([r1, r2]):
                continue
            if intersect_time_windows([r1, r2]) is None:
                continue

            group = evaluate_group_feasibility(
                [r1, r2],
                routing=routing,
                matching_cfg=matching_cfg,
                fare_cfg=fare_cfg,
                capacity=cap,
                route_cache=cache,
            )
            if group is not None:
                adj[r1.id].add(r2.id)
                adj[r2.id].add(r1.id)
                pair_groups.append(group)

    return adj, pair_groups


def enumerate_candidate_groups(
    requests: list[RideRequest],
    routing: RoutingProvider,
    matching_cfg: MatchingConfig,
    fare_cfg: FareConfig,
    existing_pools: list[ExistingPool] | None = None,
    capacity_fn: dict[str, int] | None = None,
) -> list[CandidateGroup]:
    """Enumerate feasible candidate groups up to max_group_size and existing-pool insertions."""
    req_by_id = {r.id: r for r in requests}
    route_cache: dict[tuple[str, ...], RouteEvalOutcome | None] = {}

    adj, all_groups = build_shareability_edges(
        requests,
        routing=routing,
        matching_cfg=matching_cfg,
        fare_cfg=fare_cfg,
        capacity_fn=capacity_fn,
        route_cache=route_cache,
    )

    max_k = min(matching_cfg.max_group_size, matching_cfg.capacity_default)
    # For large graphs (>20 reqs), keep top-12 best-value edges per rider for clique expansion
    # to keep combinatorial growth bounded while preserving high-value candidate pools.
    if len(requests) > 20:
        per_node_edges: dict[str, list[tuple[float, str]]] = defaultdict(list)
        for g in all_groups:
            u, v = g.request_ids
            per_node_edges[u].append((g.value, v))
            per_node_edges[v].append((g.value, u))
        trimmed_adj: dict[str, set[str]] = defaultdict(set)
        for u, edges in per_node_edges.items():
            edges.sort(reverse=True)
            for _, v in edges[:12]:
                trimmed_adj[u].add(v)
        for u in list(trimmed_adj.keys()):
            trimmed_adj[u] = {v for v in trimmed_adj[u] if u in trimmed_adj.get(v, set())}
        adj_grow = trimmed_adj
    else:
        adj_grow = adj

    current_cliques: list[tuple[str, ...]] = [
        tuple(sorted(g.request_ids))
        for g in sorted(all_groups, key=lambda x: x.value, reverse=True)
        if g.request_ids[1] in adj_grow.get(g.request_ids[0], set())
    ]
    seen_cliques: set[tuple[str, ...]] = {tuple(sorted(g.request_ids)) for g in all_groups}

    # Grow cliques layer by layer: size 3, 4, ... up to max_k
    max_candidates_per_layer = 1500 if len(requests) > 20 else 10000
    for _k in range(3, max_k + 1):
        if len(all_groups) >= matching_cfg.max_enumerated_groups:
            break
        next_cliques_scored: list[tuple[float, tuple[str, ...]]] = []
        candidate_tuples: set[tuple[str, ...]] = set()
        for clique in current_cliques:
            # Common neighbors of all nodes in clique whose id > max(clique)
            common = set(adj_grow[clique[0]])
            for node in clique[1:]:
                common &= adj_grow[node]
            for nbr in common:
                if nbr > clique[-1]:
                    cand = tuple(sorted((*clique, nbr)))
                    if cand not in seen_cliques:
                        candidate_tuples.add(cand)
                        if len(candidate_tuples) >= max_candidates_per_layer:
                            break
            if len(candidate_tuples) >= max_candidates_per_layer:
                break

        for cand in sorted(candidate_tuples):
            if len(all_groups) >= matching_cfg.max_enumerated_groups:
                break
            members = [req_by_id[rid] for rid in cand]
            cap = matching_cfg.capacity_default
            if capacity_fn:
                cap = min(capacity_fn.get(rid, matching_cfg.capacity_default) for rid in cand)
            grp = evaluate_group_feasibility(
                members,
                routing=routing,
                matching_cfg=matching_cfg,
                fare_cfg=fare_cfg,
                capacity=cap,
                route_cache=route_cache,
            )
            if grp is not None:
                seen_cliques.add(cand)
                next_cliques_scored.append((grp.value, cand))
                all_groups.append(grp)
        next_cliques_scored.sort(reverse=True)
        current_cliques = [c for _, c in next_cliques_scored[:max_candidates_per_layer]]
        if not current_cliques:
            break

    # Existing open/suggested pools insertion candidates
    if existing_pools:
        for pool in existing_pools:
            free_seats = pool.capacity - pool.seats_taken
            if free_seats <= 0:
                continue
            compatible_reqs: list[RideRequest] = []
            for req in requests:
                if req.seats > free_seats:
                    continue
                grp = evaluate_group_feasibility(
                    [req],
                    routing=routing,
                    matching_cfg=matching_cfg,
                    fare_cfg=fare_cfg,
                    capacity=pool.capacity,
                    existing_pool=pool,
                    route_cache=route_cache,
                )
                if grp is not None:
                    compatible_reqs.append(req)
                    all_groups.append(grp)

            # Also allow inserting pairs of compatible open requests if >= 2 seats free
            if free_seats >= 2 and len(compatible_reqs) >= 2 and len(pool.members) + 2 <= max_k:
                for r1, r2 in combinations(compatible_reqs, 2):
                    if r2.id not in adj.get(r1.id, set()):
                        continue
                    if r1.seats + r2.seats > free_seats:
                        continue
                    grp2 = evaluate_group_feasibility(
                        [r1, r2],
                        routing=routing,
                        matching_cfg=matching_cfg,
                        fare_cfg=fare_cfg,
                        capacity=pool.capacity,
                        existing_pool=pool,
                        route_cache=route_cache,
                    )
                    if grp2 is not None:
                        all_groups.append(grp2)

    effective_cap = matching_cfg.max_enumerated_groups
    if len(requests) > 20:
        effective_cap = min(effective_cap, max(5000, len(requests) * 15))
    if len(all_groups) > effective_cap:
        all_groups = _prune_to_cap(all_groups, effective_cap)

    return all_groups


def _prune_to_cap(groups: list[CandidateGroup], cap: int) -> list[CandidateGroup]:
    """Keep top-scoring groups per rider up to cap."""
    by_rider: dict[str, list[CandidateGroup]] = defaultdict(list)
    for g in sorted(groups, key=lambda x: x.value, reverse=True):
        for rid in g.request_ids:
            by_rider[rid].append(g)

    kept: dict[str, CandidateGroup] = {}
    per_rider_limit = max(5, cap // max(1, len(by_rider)))
    for rider_groups in by_rider.values():
        for g in rider_groups[:per_rider_limit]:
            kept[g.group_key] = g
            if len(kept) >= cap:
                return list(kept.values())
    return list(kept.values())
