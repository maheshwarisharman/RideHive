# ADR-AI-002: Extend Existing Tables vs Creating Duplicate AI Tables

- **Date**: 2026-12-05
- **Status**: Accepted

## Context
`docs/AI_fEatures.md` Section 5 specifies target shapes for `campus_places`, `ride_requests`, `pools`, `pool_members`, and `notification_preferences`, while Section 0.1 directs us to reuse existing tables and avoid duplicates.

## Options
1. Create separate `campus_places` and `notification_preferences` tables alongside `locations` and `notification_prefs`.
2. Extend `public.locations`, `public.pools`, `public.pool_members`, `public.notification_prefs`, and `public.profiles` in place, and add only genuinely new tables (`ride_requests`, `academic_calendar_events`, `fare_config`, `fare_observations`, `nudges`, `matching_runs`, `forecast_runs`, `ai_config`, and `ml.*`).

## Decision
Extend the existing tables in place while preserving backward compatibility with existing mobile RPCs (`search_pools`, `create_pool`, `join_pool`, `leave_pool`, `complete_pool`) and adding the new `rpc_*` functions specified in Section 5.

## Consequences
- Zero duplicate location or notification preference sources of truth.
- Existing mobile screens continue functioning seamlessly during incremental rollout.
- All monetary columns in Postgres continue using integer paise (`*_paise`) per existing ADR-003.
