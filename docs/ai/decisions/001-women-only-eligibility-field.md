# ADR-AI-001: Women-Only Eligibility Field on Profiles

- **Date**: 2026-12-05
- **Status**: Accepted

## Context
Section 8.3 of `docs/AI_fEatures.md` requires a hard constraint for `women_only` pools enforced in matching, `rpc_join_pool`, and a database trigger/constraint:
> "`pools.women_only = true` admits only members whose profile marks them eligible. Use the field the existing profile already stores for gender, do not infer gender from anything else, and do not add new sensitive fields beyond what the product has decided."

Upon inspecting `supabase/migrations/20261020000000_init_ridehive.sql` and `20261105000000_privacy_features.sql`, `public.profiles` currently has no gender or women-only eligibility column.

## Options
1. Add a multi-value `gender` text column to `public.profiles`.
2. Add a single boolean `women_only_eligible boolean NOT NULL DEFAULT false` column to `public.profiles`.

## Decision
Add `women_only_eligible boolean NOT NULL DEFAULT false` to `public.profiles`, editable by the user in Account/Onboarding, and never inferred from names or other fields.

## Consequences
- Minimizes sensitive personal data stored in `public.profiles` (which is readable by authenticated users for co-rider display).
- Directly supports the 3-layer enforcement (matching feasibility, `rpc_join_pool`, and database trigger on `pool_members`).
- Does not break any existing profile queries or privacy masking modes.
