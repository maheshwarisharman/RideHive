/**
 * Centralized i18n-ready copy strings for RideHive AI features.
 * Rules: No emojis, honest estimates, no fake urgency.
 */

export const aiStrings = {
  suggestedSectionTitle: 'Suggested for you',
  suggestedTag: 'Suggested',
  womenOnlyBadge: 'Women-only',
  estimateSuffix: 'estimate',
  seatsLeftLabel: (left: number) => (left === 1 ? '1 seat left' : `${left} seats left`),
  memberCountLabel: (taken: number, total: number) => `${taken} of ${total} joined`,
  suggestedEmptyTitle: 'No suggested pools right now',
  suggestedEmptyBody: 'Create a ride request and we will match you or notify you as riders join.',
  suggestedErrorTitle: 'Could not load suggestions',
  retry: 'Retry',
  flexibilityLabel: 'Departure flexibility',
  flexibilityExact: 'Exact',
  flexibilityWindowHint: (earliest: string, latest: string) =>
    `Search window: ${earliest} to ${latest}`,
  requestCreateTitle: 'Request a Ride',
  requestLookingTitle: "We're looking for a pool",
  requestLookingSubtitle:
    'We are checking existing pools and compatible riders along your route. You can wait here or leave this screen; we will notify you as soon as a match is ready.',
  requestCancelButton: 'Cancel request',
  womenOnlyToggleLabel: 'Women-only pool required',
  womenOnlyToggleHint: 'Match only into pools marked women-only.',
  womenOnlyHostToggleLabel: 'Women-only pool',
  womenOnlyHostToggleHint: 'Only riders who opted in on their profile can join.',
  womenOnlySearchFilter: 'Women-only',
  womenOnlySearchEmptyTitle: 'No women-only pools',
  womenOnlySearchEmptyBody:
    'Other pools match this route. Turn off Women-only to see them.',
  proposalTitle: 'We found a pool',
  proposalExpiredTitle: 'This proposal has expired',
  proposalAccept: 'Accept',
  proposalDecline: 'Decline',
  nudgeNotNow: 'Not now',
  nudgeSuppressRoute: "Don't suggest this route",
  nudgeAccept: 'Accept shift',
  nudgeAcceptJoin: 'Join pool',
  nudgeStaleTitle: 'Pool details changed',
  nudgeEstimatesNote: 'All fares and savings shown are estimates based on current pool members.',
  quietHoursNote:
    'Quiet hours: push nudges are paused from 10:00 PM to 7:00 AM IST. In-app cards remain available.',
  suppressedRoutesTitle: 'Suppressed routes',
  suppressedRoutesEmpty: 'No routes suppressed.',
  restoreRoute: 'Restore',
  aiInsightsTitle: 'AI Insights (Developer)',
  syntheticBanner: 'Forecasts are based on SYNTHETIC data',
} as const;
