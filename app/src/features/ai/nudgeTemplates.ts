/**
 * Single deterministic template module for Nudge copy (Section 9.2).
 * All numbers come directly from the structured NudgePayload so copy never disagrees with payload.
 */

import { formatTimeOnly } from '../../lib/formatters';

export type NudgeType = 'join_suggested_pool' | 'shift_departure' | 'invite_to_open_pool';

export interface NudgeStateEndpoint {
  pool_id: string | null;
  departure_at: string;
  group_size: number;
  share_inr: number;
}

export interface NudgePayload {
  type: NudgeType;
  from: NudgeStateEndpoint;
  to: NudgeStateEndpoint;
  destination_name?: string;
  shift_minutes: number;
  saving_inr: number;
  saving_pct: number;
  detour_minutes: number;
  estimate: boolean;
  algo_version: string;
  model_version_id?: string | null;
}

export interface RenderedNudgeCopy {
  headline: string;
  body: string;
  beforeSummary: string;
  afterSummary: string;
  savingBadge: string;
  detourNote: string;
  estimateNote: string;
}

export function renderNudgeCopy(payload: NudgePayload): RenderedNudgeCopy {
  const newTime = formatTimeOnly(payload.to.departure_at);
  const oldTime = formatTimeOnly(payload.from.departure_at);
  const others = Math.max(0, payload.to.group_size - 1);
  const othersText = others === 1 ? '1 other' : `${others} others`;
  const savingBadge = `Save about ₹${payload.saving_inr} (${payload.saving_pct}%)`;
  const detourNote =
    payload.detour_minutes > 0 ? `Estimated detour: ${payload.detour_minutes} min` : 'Direct route';
  const estimateNote = payload.estimate ? 'Estimates.' : '';

  if (payload.type === 'shift_departure') {
    const dirWord = payload.shift_minutes >= 0 ? 'later' : 'earlier';
    const absMins = Math.abs(payload.shift_minutes);
    const headline = `Leave ${absMins} min ${dirWord} (${newTime})`;
    const body = `Leave ${absMins} min ${dirWord} (${newTime}) and join ${othersText}. About ₹${payload.to.share_inr} each instead of ₹${payload.from.share_inr}, saving about ₹${payload.saving_inr}. Estimates.`;
    return {
      headline,
      body,
      beforeSummary: `${oldTime} · ${payload.from.group_size} rider · ~₹${payload.from.share_inr}`,
      afterSummary: `${newTime} · ${payload.to.group_size} riders · ~₹${payload.to.share_inr}`,
      savingBadge,
      detourNote,
      estimateNote,
    };
  }

  if (payload.type === 'join_suggested_pool') {
    const dest = payload.destination_name || 'this destination';
    const joinedText = payload.estimate
      ? `estimated group of ${payload.to.group_size}`
      : payload.to.group_size === 0
        ? 'No riders joined yet'
        : `${payload.to.group_size} joined so far`;
    const headline = `Suggested pool to ${dest}`;
    const body = `Departure around ${newTime} (${joinedText}). Estimated share about ₹${payload.to.share_inr} instead of ₹${payload.from.share_inr} solo. Estimates.`;
    return {
      headline,
      body,
      beforeSummary: `Solo ride · ~₹${payload.from.share_inr}`,
      afterSummary: `${newTime} · ${joinedText} · ~₹${payload.to.share_inr}`,
      savingBadge,
      detourNote,
      estimateNote,
    };
  }

  // invite_to_open_pool
  const dest = payload.destination_name || 'your destination';
  const headline = `Open pool to ${dest}`;
  const body = `Join ${othersText} leaving at ${newTime}. About ₹${payload.to.share_inr} each instead of ₹${payload.from.share_inr}, saving about ₹${payload.saving_inr}. Estimates.`;
  return {
    headline,
    body,
    beforeSummary: `Solo ride · ~₹${payload.from.share_inr}`,
    afterSummary: `${newTime} · ${payload.to.group_size} riders · ~₹${payload.to.share_inr}`,
    savingBadge,
    detourNote,
    estimateNote,
  };
}
