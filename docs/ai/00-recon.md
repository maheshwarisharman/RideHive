# 00 - Codebase Reconnaissance (`docs/ai/00-recon.md`)

Date: 2026-12-05
Branch: `feature/ai-forecasting-matching`

---

## 1. Repository & Monorepo Layout

RideHive is an existing campus ride-pooling repository for **BML Munjal University (BMU), Sidhrawali, Gurugram** (`28.24765, 76.81395`, marked `-- VERIFY`).

Top-level layout observed:
- `app/` — Expo React Native (Expo SDK 58, React Native `0.88.0`, React `19.3.0`, TypeScript strict) mobile client. Note: brief refers to `apps/mobile/`; we adapt to the existing `app/` directory.
- `supabase/` — PostgreSQL 17 + PostGIS migrations, `seed.sql`, `tests/database.test.sql` (pgTAP), `config.toml`, and 3 Deno Edge Functions (`places-autocomplete`, `place-details`, `route`).
- `docs/` — `ARCHITECTURE.md`, `DECISIONS.md`, `PROGRESS.md`, `AI_fEatures.md`.
- `.github/workflows/ci.yml` — GitHub Actions CI running `mobile-checks` (`npm run typecheck`, `npm run lint`, `npm test -- --ci --coverage` in `app/`).

---

## 2. Mobile App (`app/`)

### Navigation & Screens (Expo Router)
- `app/app/_layout.tsx`: Root layout with `GestureHandlerRootView`, `SafeAreaProvider`, `ErrorBoundary`, TanStack `QueryClientProvider`, `StatusBar` (`dark`), and `Stack` (`(tabs)`, `(auth)`, `modals`, `index`, `pool`, `dev-showcase`).
- `app/app/(tabs)/_layout.tsx`: 4-tab layout (`home`, `rides`, `inbox`, `account`).
- `app/app/(tabs)/home.tsx`: Greeting, `"Where to?"` search entry, `Your next ride` card, `Create a pool` card, `Leaving soon` feed, `Popular destinations`.
- `app/app/(tabs)/rides.tsx`: Ledger (`You owe` / `Owed to you`), pending settlement alert, `Upcoming` / `Hosting` / `Past` segments.
- `app/app/(tabs)/inbox.tsx`: `Updates` (realtime `notifications` subscription), `Chats` (`pool_messages`), `Alerts` (`ride_alerts`).
- `app/app/(tabs)/account.tsx`: Profile card, Privacy & Identity modal, Ride Coordination modal, Notification Preferences modal, Campus Safety & Blocked Users modal, Sign out & Delete account.
- `app/app/modals/search.tsx`: Search modal calling `search_pools` RPC, creating `ride_alerts` on empty results.
- `app/app/modals/create-pool.tsx`: 4-step pool creation wizard (Destination, Departure & Flexibility `[0, 10, 15, 30]`, Seats & Join Mode, Review & Liquidity Guard).
- `app/app/pool/[id]/index.tsx`, `chat.tsx`, `settle.tsx`: Pool details, realtime chat, UPI settlement.

### State Management, Services, and Config
- **Zustand**: `app/src/features/auth/authStore.ts` (`session`, `user`, `profile`, `privateProfile`, `isLoading`, `pendingEmail`).
- **TanStack Query**: `app/src/lib/queryClient.ts`.
- **Supabase client**: `app/src/lib/supabase.ts`, typed against `app/src/types/database.ts`.
- **Config**: `app/src/lib/config.ts` (`campus`, `timeZone: 'Asia/Kolkata'`, `allowedEmailDomain: '@bmu.edu.in'`, `fare`, `matching`).
- **Formatters & Privacy**: `app/src/lib/formatters.ts` (`formatPaise`, `formatRideTime` in `Asia/Kolkata`, `calculateExactSplit`), `app/src/lib/privacy.ts` (`formatCohort`, `getDisplayName`).
- **Services**: `authService`, `poolService`, `poolLifecycleService`, `searchService`, `chatService`, `notificationsService`, `settlementService`, `safetyService`, `mapsService`.

### Design System (`app/src/theme/tokens.ts` & `app/src/components/ui/`)
- **Palette**: Warm paper background (`#F4F3ED`), pure white surfaces (`#FFFFFF`), muted borders (`#E3E3D9`), pine/dark text (`#172B2A`), secondary text (`#647270`), lime primary action (`#D8F36A` with `#183B39` text), pine (`#183B39`), mint (`#E7F0E8`), info (`#2D7772`), success (`#34765C`), warning (`#E4A93D`), error (`#C84E42`).
- **No gradients anywhere**; `Inter` font family with `tabular-nums`; 4pt spacing grid (`xs: 4` to `6xl: 64`).
- **18 Reusable UI primitives**: `Button`, `TextField`, `OtpInput`, `Chip`, `SegmentedControl`, `ListRow`, `Avatar`, `SeatIndicator`, `StatusBadge`, `Card`, `BottomSheetWrapper`, `Skeleton`, `EmptyState`, `ErrorState`, `Toast`, `ScreenHeader`, `Stepper`, `DateTimePickerModal`.

### Baseline Quality Checks Observed
- `npm run typecheck`: passes with 0 errors.
- `npm run lint`: passes with 0 errors (146 pre-existing warnings for `@typescript-eslint/no-explicit-any`). New code must have 0 `any` and 0 lint warnings/errors.
- `npm test`: 12/13 suites pass (81/89 tests). `src/components/ui/__tests__/components.test.tsx` fails due to `react-native/react-private-interface` resolution mismatch in `@react-native/jest-preset` with RN 0.88 `package.json` `exports`. We will resolve this in Jest config / test setup so UI component tests pass cleanly.

---

## 3. Supabase Schema & Migrations (`supabase/`)

Migrations read:
1. `20261020000000_init_ridehive.sql`
2. `20261021000000_relax_db_email_domain.sql`
3. `20261021010000_fix_search_and_pools_relationships.sql`
4. `20261105000000_privacy_features.sql`

### Existing Tables & Reuse Plan

| Existing Table | Reuse / Extension Strategy |
|---|---|
| `public.profiles` | Reuse. Add `women_only_eligible boolean NOT NULL DEFAULT false` and `is_internal boolean NOT NULL DEFAULT false`. |
| `public.profile_private` | Reuse as-is (`phone`, `upi_id`, `share_phone`, `late_cancellations`). Note: existing `account.tsx` & `safetyService.ts` had minor references to `profiles.upi_id` instead of `profile_private.upi_id`; do not duplicate `upi_id`. |
| `public.locations` | Reuse as the `campus_places` equivalent! Already has `id`, `name`, `type` (`campus`, `airport`, `metro`, `railway`, `mall`, `market`, `other`), `point geography(Point,4326)`, `place_id`, `is_campus`, generated `latitude`/`longitude`. Add `radius_m int NOT NULL DEFAULT 1500` and `verified boolean NOT NULL DEFAULT false`. |
| `public.pools` | Extend. Relax `host_id` to nullable and `seats_taken >= 0` for `suggested`/`proposed` pools. Expand `status` CHECK to include `'suggested'`, `'proposed'`, `'confirmed'`, `'departed'`. Add `origin_kind`, `women_only`, `window_start`, `window_end`, `estimated_total_fare_paise`, `forecast_id`, `matching_run_id`, plus generated `origin_latitude`, `origin_longitude`, `destination_latitude`, `destination_longitude` (fixes existing `DetailedPool` expectations). |
| `public.pool_members` | Extend. Expand `status` CHECK to include `'invited'`, `'declined'`. Add `request_id`, `seats`, `detour_minutes`, `shift_minutes`, `solo_fare_estimate_paise`, `share_estimate_paise`, `window_range tstzrange`. Add `btree_gist` exclusion constraint on `(user_id WITH =, window_range WITH &&)` for active statuses (`'invited'`, `'pending'`, `'confirmed'`). |
| `public.pool_messages` | Reuse as-is for system messages on pool confirmation (`kind = 'system'`). |
| `public.settlements` | Reuse as-is (integer paise). |
| `public.ride_alerts` | Reuse as-is; complement with `ride_requests`. |
| `public.notifications` | Reuse for general in-app notifications; add dedicated `public.nudges` table for structured nudge lifecycle & Realtime delivery. |
| `public.device_tokens` | Reuse for Expo push tokens (add `is_active`, `last_receipt_error` or clean up invalid tokens). |
| `public.notification_prefs` | Extend with `nudge_join_suggested`, `nudge_shift_departure`, `nudge_invite_open`, `suppressed_routes jsonb`. |
| `public.blocks`, `reports`, `ratings` | Reuse `blocks` in matching feasibility & RPC checks. |
| `public.app_config` | Keep existing keys (`fare`, `matching`, `limits`); add dedicated `public.ai_config` + `public.ai_config_audit` and `public.fare_config` + `public.fare_observations`. |

### New Tables & Schemas to Add
- `public.academic_calendar_events` (`is_sample boolean`, `kind`, `start_date`, `end_date`, `label`).
- `public.fare_config` (placeholder tariff in paise/INR, `is_placeholder = true`), `public.fare_observations`.
- `public.ride_requests` (PostGIS origin/dest, hotspot snapping `hotspot_id`, `other_cell`, `direction`, `[earliest_departure, latest_departure]`, `preferred_departure`, `seats`, `women_only_required`, `status`, `cooldown_groups`).
- `public.nudges` (type, status, structured `payload`, `pool_id`, `request_id`, `expires_at`, `algo_version`, `model_version_id`, timestamps).
- `public.matching_runs`, `public.forecast_runs`, `public.ai_config`, `public.ai_config_audit`.
- Private `ml` schema (not exposed via PostgREST to `anon`/`authenticated`):
  - `ml.synthetic_runs`
  - `ml.demand_observations`
  - `ml.model_versions`
  - `ml.demand_forecasts`
  - `ml.forecast_accuracy`
- New `SECURITY DEFINER` RPCs with `SET search_path = public, extensions`:
  - `rpc_join_pool(p_pool_id, p_request_id)`
  - `rpc_respond_to_proposal(p_pool_id, p_accept)`
  - `rpc_accept_nudge(p_nudge_id)`
  - `rpc_dismiss_nudge(p_nudge_id, p_suppress_route)`
  - `rpc_leave_pool(p_pool_id)`
  - `rpc_create_ride_request(...)` & `rpc_cancel_ride_request(...)`
  - Plus updates to existing `join_pool` / `leave_pool` / `create_pool` for women-only & overlap safety.

---

## 4. Local Toolchain Observed
- Python: `python3.11` (`/opt/homebrew/bin/python3.11`), `python3.12`, `python3.14`, `uv` (`/Users/sharmanmaheshwari/Library/Python/3.9/bin/uv`).
- Node.js: `v22.14.0`, `npm`, `npx`.
- Postgres client: `psql`, `initdb`, `pg_isready` (`/opt/homebrew/bin/`).
- Docker: CLI present, daemon not running at recon time (`supabase` CLI not installed globally).
