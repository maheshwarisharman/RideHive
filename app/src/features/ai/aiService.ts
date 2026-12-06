import { supabase } from '../../lib/supabase';
import { NudgePayload, NudgeType } from './nudgeTemplates';
import { rankSuggestions, RiderIntent, SuggestionCandidate } from './suggestRanking';

export type Direction = 'from_campus' | 'to_campus' | 'other';
export type RequestStatus = 'open' | 'proposed' | 'matched' | 'cancelled' | 'expired';

export interface SuggestedPoolCardItem {
  id: string;
  originName: string;
  destinationName: string;
  departsAt: string;
  windowStart: string | null;
  windowEnd: string | null;
  totalSeats: number;
  seatsTaken: number;
  seatsLeft: number;
  estimatedTotalFarePaise: number;
  estimatedSharePaise: number;
  status: string;
  originKind: 'user_created' | 'system_suggested' | 'system_matched';
  womenOnly: boolean;
  matchReason: string;
  /** Off-campus end of the trip, so a ride back to campus isn't titled with the campus name. */
  headline: string;
}

export interface RideRequestRecord {
  id: string;
  userId: string;
  originName: string;
  destinationName: string;
  preferredDeparture: string;
  earliestDeparture: string;
  latestDeparture: string;
  flexibilityMinutes: number;
  seats: number;
  womenOnlyRequired: boolean;
  status: RequestStatus;
  hotspotId: string | null;
  direction: Direction;
  createdAt: string;
}

export interface ProposalDetail {
  poolId: string;
  originName: string;
  destinationName: string;
  departsAt: string;
  proposalExpiresAt: string | null;
  totalSeats: number;
  seatsTaken: number;
  invitedCount: number;
  womenOnly: boolean;
  myDetourMinutes: number;
  myShiftMinutes: number;
  myShareEstimatePaise: number;
  mySoloFareEstimatePaise: number;
  myStatus: string;
  poolStatus: string;
}

export interface NudgeRecord {
  id: string;
  userId: string;
  type: NudgeType;
  status: 'created' | 'sent' | 'opened' | 'accepted' | 'dismissed' | 'expired' | 'invalidated';
  payload: NudgePayload;
  poolId: string | null;
  requestId: string | null;
  hotspotId: string | null;
  direction: Direction | null;
  expiresAt: string;
  createdAt: string;
}

export interface AcceptNudgeResult {
  status: 'accepted' | 'stale';
  reason?: string;
  poolId?: string;
  refreshed?: {
    pool_id: string;
    seats_taken: number;
    total_seats: number;
    share_inr: number;
    saving_inr: number;
  };
}

export interface AiInsightsData {
  isInternal: boolean;
  activeModel: {
    id: string;
    algorithm: string;
    data_composition?: { data_source?: string; phase?: string; real_weeks?: number };
    metrics?: Record<string, unknown>;
    promoted_at?: string | null;
  } | null;
  forecastsNext48h: {
    hotspot_id: string;
    hotspot_name: string;
    direction: Direction;
    bucket_start: string;
    expected_requests: number;
    data_source: string;
  }[];
  accuracyLast7d: {
    hotspot_id: string;
    hotspot_name: string;
    direction: Direction;
    bucket_start: string;
    predicted: number;
    actual: number;
    baseline_predicted: number | null;
  }[];
}

interface RawPoolRow {
  id: string;
  origin_name: string;
  destination_name: string;
  departs_at: string;
  window_start: string | null;
  window_end: string | null;
  total_seats: number;
  seats_taken: number;
  estimated_fare_min: number;
  estimated_total_fare_paise: number | null;
  status: string;
  origin_kind: 'user_created' | 'system_suggested' | 'system_matched';
  women_only: boolean;
  hotspot_id: string | null;
  direction: Direction | null;
  origin_latitude: number;
  origin_longitude: number;
  destination_latitude: number;
  destination_longitude: number;
}

interface RawNudgeRow {
  id: string;
  user_id: string;
  type: NudgeType;
  status: NudgeRecord['status'];
  payload: NudgePayload;
  pool_id: string | null;
  request_id: string | null;
  hotspot_id: string | null;
  direction: Direction | null;
  expires_at: string;
  created_at: string;
}

interface RawRequestRow {
  id: string;
  user_id: string;
  origin_name: string;
  destination_name: string;
  preferred_departure: string;
  earliest_departure: string;
  latest_departure: string;
  flexibility_minutes: number;
  seats: number;
  women_only_required: boolean;
  status: RequestStatus;
  hotspot_id: string | null;
  direction: Direction;
  created_at: string;
}

type RpcInvoker = (
  fn: string,
  params?: Record<string, unknown>
) => Promise<{ data: unknown; error: { message: string } | null }>;

function callRpc(fn: string, params?: Record<string, unknown>) {
  const rpc = supabase.rpc as unknown as RpcInvoker;
  // Supabase's rpc method reads `this.rest`; keep the client as its receiver.
  return rpc.call(supabase, fn, params ?? {});
}

let realtimeChannelSeq = 0;

const SUGGESTED_POOL_COLUMNS =
  'id, origin_name, destination_name, origin_latitude, origin_longitude, destination_latitude, destination_longitude, departs_at, window_start, window_end, total_seats, seats_taken, estimated_fare_min, estimated_total_fare_paise, status, origin_kind, women_only, hotspot_id, direction';

const GENERIC_PLACE_TOKENS = new Set([
  'metro',
  'station',
  'gurugram',
  'gurgaon',
  'delhi',
  'city',
  'centre',
  'center',
  'terminal',
  'airport',
  'railway',
  'mall',
  'campus',
  'gate',
  'main',
  'bml',
  'munjal',
  'university',
  'international',
  'domestic',
  'new',
  'road',
]);

/** A single safe token for a PostgREST ilike filter. Commas and punctuation would break `.or()`. */
function distinctivePlaceToken(name: string) {
  const token = name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .find((part) => part.length >= 3 && !GENERIC_PLACE_TOKENS.has(part));
  return token || '';
}

function suggestedPoolQuery(nowIso: string, horizonIso: string, womenOnlyEligible: boolean) {
  let query = supabase
    .from('pools')
    .select(SUGGESTED_POOL_COLUMNS)
    .in('status', ['suggested', 'open'])
    .gte('departs_at', nowIso)
    .lte('departs_at', horizonIso);
  if (!womenOnlyEligible) {
    query = query.eq('women_only', false);
  }
  return query;
}

/**
 * `supabase.channel(topic)` hands back the existing channel. Adding a
 * `postgres_changes` listener after that channel has subscribed throws and
 * the home screen's error boundary catches it. That happens when publishing
 * a pool mounts a second Home while the first subscription is still joined.
 */
function channelForPostgresChanges(topic: string) {
  const prefix = `realtime:${topic}`;
  const stale = supabase
    .getChannels()
    .filter((channel) => channel.topic === prefix || channel.topic.startsWith(`${prefix}:`));
  for (const channel of stale) {
    void supabase.removeChannel(channel);
  }

  const open = (name: string) => {
    const channel = supabase.channel(name);
    const busy = channel.state === 'joined' || channel.state === 'joining' || channel.joinedOnce;
    return busy ? null : channel;
  };

  const fresh = stale.length === 0 ? open(topic) : null;
  if (fresh) return fresh;

  realtimeChannelSeq += 1;
  const retry = open(`${topic}:${realtimeChannelSeq}`);
  if (retry) return retry;

  realtimeChannelSeq += 1;
  return supabase.channel(`${topic}:${realtimeChannelSeq}`);
}

export const aiService = {
  async requestDemoRefresh(): Promise<{
    nudgeCreated: boolean;
    nudgeAvailable: boolean;
    message: string | null;
    error: string | null;
  }> {
    try {
      const { data, error } = await callRpc('rpc_refresh_ai_demo');
      if (error) {
        return {
          nudgeCreated: false,
          nudgeAvailable: false,
          message: null,
          error: error.message,
        };
      }
      const raw = (data || {}) as {
        nudge_created?: boolean;
        nudge_available?: boolean;
        message?: string;
      };
      return {
        nudgeCreated: Boolean(raw.nudge_created),
        nudgeAvailable: Boolean(raw.nudge_available),
        message: raw.message || null,
        error: null,
      };
    } catch (err) {
      return {
        nudgeCreated: false,
        nudgeAvailable: false,
        message: null,
        error: err instanceof Error ? err.message : 'Could not start the AI refresh.',
      };
    }
  },

  async fetchSuggestedForYouPools(
    userId: string | null | undefined,
    limit: number = 3
  ): Promise<{ pools: SuggestedPoolCardItem[]; error: string | null }> {
    try {
      const now = new Date();
      const nowIso = new Date(now.getTime() - 15 * 60 * 1000).toISOString();
      const horizonIso = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();

      let womenOnlyEligible = false;
      if (userId) {
        const { data: profile } = await supabase
          .from('profiles')
          .select('women_only_eligible')
          .eq('id', userId)
          .maybeSingle();
        womenOnlyEligible = Boolean(
          (profile as { women_only_eligible?: boolean } | null)?.women_only_eligible
        );
      }

      let intents: RiderIntent[] = [];
      if (userId) {
        const recentIso = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000).toISOString();
        const { data: intentRows } = await supabase
          .from('ride_requests')
          .select(
            'hotspot_id, direction, destination_name, destination_latitude, destination_longitude, preferred_departure, status, created_at'
          )
          .eq('user_id', userId)
          .gte('created_at', recentIso)
          .in('status', ['open', 'proposed', 'matched', 'cancelled'])
          .order('created_at', { ascending: false })
          .limit(8);
        intents = (
          (intentRows || []) as {
            hotspot_id: string | null;
            direction: Direction;
            destination_name: string;
            destination_latitude: number;
            destination_longitude: number;
            preferred_departure: string | null;
            status: string;
          }[]
        ).map((row) => ({
          hotspotId: row.hotspot_id,
          direction: row.direction,
          destinationName: row.destination_name,
          destinationLatitude: row.destination_latitude,
          destinationLongitude: row.destination_longitude,
          preferredDeparture: row.preferred_departure,
          status: row.status,
        }));
      }

      const placeFilters = [
        'destination_name.ilike.%Terminal 3%',
        'destination_name.ilike.%Cyber Hub%',
        'destination_name.ilike.%HUDA City Centre%',
        'destination_name.ilike.%New Delhi Railway%',
        'destination_name.ilike.%Millennium City Centre%',
        'origin_name.ilike.%Terminal 3%',
        'origin_name.ilike.%Cyber Hub%',
        'origin_name.ilike.%New Delhi Railway%',
      ];
      for (const intent of intents) {
        const token = distinctivePlaceToken(intent.destinationName);
        if (!token) continue;
        placeFilters.push(`destination_name.ilike.%${token}%`, `origin_name.ilike.%${token}%`);
      }

      const soonQuery = suggestedPoolQuery(nowIso, horizonIso, womenOnlyEligible)
        .order('departs_at', { ascending: true })
        .limit(60);
      const namedQuery = suggestedPoolQuery(nowIso, horizonIso, womenOnlyEligible)
        .or(placeFilters.join(','))
        .limit(40);
      const [soonRes, namedRes] = await Promise.all([soonQuery, namedQuery]);
      if (soonRes.error) {
        return { pools: [], error: soonRes.error.message };
      }

      const merged = new Map<string, RawPoolRow>();
      for (const row of (soonRes.data || []) as unknown as RawPoolRow[]) {
        merged.set(row.id, row);
      }
      if (!namedRes.error) {
        for (const row of (namedRes.data || []) as unknown as RawPoolRow[]) {
          merged.set(row.id, row);
        }
      }

      const rows = [...merged.values()].filter(
        (p) =>
          p.seats_taken < p.total_seats && (p.origin_kind !== 'user_created' || p.status === 'open')
      );

      if (userId && rows.length > 0) {
        const { data: memberships } = await supabase
          .from('pool_members')
          .select('pool_id')
          .eq('user_id', userId)
          .in('status', ['invited', 'pending', 'confirmed', 'joined']);
        const memberPoolIds = new Set((memberships || []).map((m) => m.pool_id));
        rows.splice(0, rows.length, ...rows.filter((p) => !memberPoolIds.has(p.id)));
      }

      const candidates: SuggestionCandidate[] = rows.map((p) => ({
        id: p.id,
        originName: p.origin_name,
        destinationName: p.destination_name,
        originLatitude: p.origin_latitude,
        originLongitude: p.origin_longitude,
        destinationLatitude: p.destination_latitude,
        destinationLongitude: p.destination_longitude,
        departsAt: p.departs_at,
        windowStart: p.window_start,
        windowEnd: p.window_end,
        totalSeats: p.total_seats,
        seatsTaken: p.seats_taken,
        estimatedFareMin: p.estimated_fare_min,
        estimatedTotalFarePaise: p.estimated_total_fare_paise,
        status: p.status,
        originKind: p.origin_kind,
        womenOnly: p.women_only,
        hotspotId: p.hotspot_id,
        direction: p.direction,
      }));

      const mapped = rankSuggestions(candidates, intents, now, limit).map(
        ({ pool: p, matchReason, headline }) => {
          const totalPaise = p.estimatedTotalFarePaise ?? p.estimatedFareMin;
          const denom = Math.max(2, p.seatsTaken + 1);
          return {
            id: p.id,
            originName: p.originName,
            destinationName: p.destinationName,
            departsAt: p.departsAt,
            windowStart: p.windowStart,
            windowEnd: p.windowEnd,
            totalSeats: p.totalSeats,
            seatsTaken: p.seatsTaken,
            seatsLeft: Math.max(0, p.totalSeats - p.seatsTaken),
            estimatedTotalFarePaise: totalPaise,
            estimatedSharePaise: Math.round(totalPaise / denom),
            status: p.status,
            originKind: p.originKind,
            womenOnly: p.womenOnly,
            matchReason,
            headline,
          };
        }
      );

      return { pools: mapped, error: null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not load suggested pools';
      return { pools: [], error: msg };
    }
  },

  async createRideRequest(params: {
    originName: string;
    originLat: number;
    originLng: number;
    destinationName: string;
    destLat: number;
    destLng: number;
    preferredDeparture: Date;
    flexibilityMinutes: number;
    seats: number;
    womenOnlyRequired: boolean;
  }): Promise<{ requestId: string | null; error: string | null }> {
    const { data, error } = await callRpc('rpc_create_ride_request', {
      p_origin_name: params.originName,
      p_origin_lat: params.originLat,
      p_origin_lng: params.originLng,
      p_destination_name: params.destinationName,
      p_dest_lat: params.destLat,
      p_dest_lng: params.destLng,
      p_preferred_departure: params.preferredDeparture.toISOString(),
      p_flexibility_minutes: params.flexibilityMinutes,
      p_seats: params.seats,
      p_women_only_required: params.womenOnlyRequired,
    });

    if (error) {
      return { requestId: null, error: error.message };
    }
    return { requestId: String(data), error: null };
  },

  async cancelRideRequest(requestId: string): Promise<boolean> {
    const { data, error } = await callRpc('rpc_cancel_ride_request', {
      p_request_id: requestId,
    });
    return !error && Boolean(data);
  },

  async fetchRideRequest(requestId: string): Promise<RideRequestRecord | null> {
    const { data, error } = await supabase
      .from('ride_requests')
      .select('*')
      .eq('id', requestId)
      .single();

    if (error || !data) return null;
    const r = data as unknown as RawRequestRow;
    return {
      id: r.id,
      userId: r.user_id,
      originName: r.origin_name,
      destinationName: r.destination_name,
      preferredDeparture: r.preferred_departure,
      earliestDeparture: r.earliest_departure,
      latestDeparture: r.latest_departure,
      flexibilityMinutes: r.flexibility_minutes,
      seats: r.seats,
      womenOnlyRequired: r.women_only_required,
      status: r.status,
      hotspotId: r.hotspot_id,
      direction: r.direction,
      createdAt: r.created_at,
    };
  },

  subscribeToRideRequest(
    requestId: string,
    onChange: (status: RequestStatus, matchedPoolId: string | null) => void
  ): () => void {
    const channel = channelForPostgresChanges(`ride-request:${requestId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'ride_requests',
          filter: `id=eq.${requestId}`,
        },
        async (payload) => {
          const row = payload.new as { status?: RequestStatus };
          if (!row?.status) return;
          if (row.status === 'proposed' || row.status === 'matched') {
            const { data } = await supabase
              .from('pool_members')
              .select('pool_id')
              .eq('request_id', requestId)
              .limit(1)
              .single();
            const poolId = (data as { pool_id?: string } | null)?.pool_id || null;
            onChange(row.status, poolId);
          } else {
            onChange(row.status, null);
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  },

  async fetchProposalDetail(poolId: string, userId: string): Promise<ProposalDetail | null> {
    const poolPromise = supabase
      .from('pools')
      .select(
        'id, origin_name, destination_name, departs_at, proposal_expires_at, total_seats, seats_taken, women_only, status'
      )
      .eq('id', poolId)
      .single();
    const memberPromise = supabase
      .from('pool_members')
      .select(
        'status, detour_minutes, shift_minutes, share_estimate_paise, solo_fare_estimate_paise'
      )
      .eq('pool_id', poolId)
      .eq('user_id', userId)
      .single();
    const countPromise = supabase
      .from('pool_members')
      .select('id', { count: 'exact', head: true })
      .eq('pool_id', poolId)
      .in('status', ['invited', 'confirmed']);

    const [poolRes, memberRes, countRes] = await Promise.all([
      poolPromise,
      memberPromise,
      countPromise,
    ]);

    if (poolRes.error || !poolRes.data) return null;
    const p = poolRes.data as unknown as {
      id: string;
      origin_name: string;
      destination_name: string;
      departs_at: string;
      proposal_expires_at: string | null;
      total_seats: number;
      seats_taken: number;
      women_only: boolean;
      status: string;
    };
    const m = (memberRes.data || {}) as unknown as {
      status?: string;
      detour_minutes?: number | null;
      shift_minutes?: number | null;
      share_estimate_paise?: number | null;
      solo_fare_estimate_paise?: number | null;
    };

    return {
      poolId: p.id,
      originName: p.origin_name,
      destinationName: p.destination_name,
      departsAt: p.departs_at,
      proposalExpiresAt: p.proposal_expires_at,
      totalSeats: p.total_seats,
      seatsTaken: p.seats_taken,
      invitedCount: countRes.count || p.seats_taken || 1,
      womenOnly: p.women_only,
      myDetourMinutes: Math.round(m.detour_minutes ?? 0),
      myShiftMinutes: m.shift_minutes ?? 0,
      myShareEstimatePaise: m.share_estimate_paise ?? 0,
      mySoloFareEstimatePaise: m.solo_fare_estimate_paise ?? 0,
      myStatus: m.status || 'invited',
      poolStatus: p.status,
    };
  },

  async respondToProposal(
    poolId: string,
    accept: boolean
  ): Promise<{ success: boolean; status?: string; error?: string }> {
    const { data, error } = await callRpc('rpc_respond_to_proposal', {
      p_pool_id: poolId,
      p_accept: accept,
    });
    if (error) return { success: false, error: error.message };
    const res = (data || {}) as { success?: boolean; status?: string; message?: string };
    return { success: Boolean(res.success), status: res.status, error: res.message };
  },

  async fetchActiveNudges(userId: string): Promise<NudgeRecord[]> {
    const nowIso = new Date().toISOString();
    const { data, error } = await supabase
      .from('nudges')
      .select('*')
      .eq('user_id', userId)
      .in('status', ['created', 'sent', 'opened'])
      .gt('expires_at', nowIso)
      .order('created_at', { ascending: false });

    if (error || !data) return [];
    const rows = data as unknown as RawNudgeRow[];
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      type: r.type,
      status: r.status,
      payload: r.payload,
      poolId: r.pool_id,
      requestId: r.request_id,
      hotspotId: r.hotspot_id,
      direction: r.direction,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
    }));
  },

  subscribeToNudges(userId: string, onNewNudge: (nudge: NudgeRecord) => void): () => void {
    const channel = channelForPostgresChanges(`user-nudges:${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'nudges',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const r = payload.new as RawNudgeRow;
          if (!r) return;
          onNewNudge({
            id: r.id,
            userId: r.user_id,
            type: r.type,
            status: r.status,
            payload: r.payload,
            poolId: r.pool_id,
            requestId: r.request_id,
            hotspotId: r.hotspot_id,
            direction: r.direction,
            expiresAt: r.expires_at,
            createdAt: r.created_at,
          });
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  },

  async acceptNudge(nudgeId: string): Promise<AcceptNudgeResult> {
    const { data, error } = await callRpc('rpc_accept_nudge', { p_nudge_id: nudgeId });
    if (error) {
      return { status: 'stale', reason: error.message };
    }
    const res = (data || {}) as {
      status?: 'accepted' | 'stale';
      reason?: string;
      pool_id?: string;
      refreshed?: AcceptNudgeResult['refreshed'];
    };
    return {
      status: res.status === 'accepted' ? 'accepted' : 'stale',
      reason: res.reason,
      poolId: res.pool_id,
      refreshed: res.refreshed,
    };
  },

  async dismissNudge(nudgeId: string, suppressRoute: boolean): Promise<boolean> {
    const { data, error } = await callRpc('rpc_dismiss_nudge', {
      p_nudge_id: nudgeId,
      p_suppress_route: suppressRoute,
    });
    return !error && Boolean(data);
  },

  async joinSuggestedPool(
    poolId: string,
    requestId: string | null = null
  ): Promise<{ success: boolean; error?: string }> {
    const { error } = await callRpc('rpc_join_pool', {
      p_pool_id: poolId,
      p_request_id: requestId,
    });
    if (error) return { success: false, error: error.message };
    return { success: true };
  },

  async fetchAiInsights(hotspotId?: string): Promise<AiInsightsData | null> {
    const { data, error } = await callRpc('rpc_get_ai_insights', {
      p_hotspot_id: hotspotId || null,
    });
    if (error || !data) return null;
    const raw = data as {
      is_internal?: boolean;
      active_model?: AiInsightsData['activeModel'];
      forecasts_next_48h?: AiInsightsData['forecastsNext48h'];
      accuracy_last_7d?: AiInsightsData['accuracyLast7d'];
    };
    return {
      isInternal: Boolean(raw.is_internal),
      activeModel: raw.active_model ?? null,
      forecastsNext48h: raw.forecasts_next_48h ?? [],
      accuracyLast7d: raw.accuracy_last_7d ?? [],
    };
  },
};
