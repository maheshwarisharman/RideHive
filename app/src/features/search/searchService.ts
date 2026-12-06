import { supabase } from '../../lib/supabase';
import { getDisplayName } from '../../lib/privacy';
import { config } from '../../lib/config';
import { rankSearchCandidates, readCoordinate, type SearchCandidate } from './detour';

export interface PoolSearchResult {
  id: string;
  host_id: string;
  host_name: string;
  host_avatar_url: string | null;
  host_rating_avg: number;
  origin_name: string;
  destination_name: string;
  departs_at: string;
  flexibility_minutes: number;
  total_seats: number;
  seats_taken: number;
  seats_left: number;
  status: string;
  join_mode: string;
  estimated_fare_per_person: number;
  time_diff_minutes: number;
  dest_distance_m: number;
  detour_minutes: number;
  your_detour_minutes: number;
  host_detour_minutes: number;
  detour_label: 'same_route' | 'detour';
  detour_badge: string;
  detour_note: string;
  women_only: boolean;
}

export interface SearchParams {
  originLat: number;
  originLng: number;
  destLat: number;
  destLng: number;
  windowStart: Date;
  windowEnd: Date;
  seatsNeeded?: number;
  userId?: string | null;
}

const HORIZON_MS = 48 * 60 * 60 * 1000;
const HORIZON_GRACE_MS = 30 * 60 * 1000;
const FLEX_PAD_MS = 45 * 60 * 1000;

const POOL_SELECT_WITH_LAT = `
  id, host_id, origin_name, destination_name,
  origin_latitude, origin_longitude, destination_latitude, destination_longitude,
  departs_at, flexibility_minutes, total_seats, seats_taken, status, join_mode, women_only,
  estimated_fare_min,
  host:profiles!pools_host_id_fkey(full_name, avatar_url, rating_avg, branch, batch, privacy_mode)
`;

const POOL_SELECT_WITH_GEOG = `
  id, host_id, origin_name, destination_name,
  origin_geog, destination_geog,
  departs_at, flexibility_minutes, total_seats, seats_taken, status, join_mode, women_only,
  estimated_fare_min,
  host:profiles!pools_host_id_fkey(full_name, avatar_url, rating_avg, branch, batch, privacy_mode)
`;

const POOL_SELECT_LAT_ONLY = `
  id, host_id, origin_name, destination_name,
  origin_latitude, origin_longitude, destination_latitude, destination_longitude,
  departs_at, flexibility_minutes, total_seats, seats_taken, status, join_mode, women_only,
  estimated_fare_min
`;

const POOL_SELECT_GEOG_ONLY = `
  id, host_id, origin_name, destination_name,
  origin_geog, destination_geog,
  departs_at, flexibility_minutes, total_seats, seats_taken, status, join_mode, women_only,
  estimated_fare_min
`;

export function applyWomenOnlyFilter(
  pools: PoolSearchResult[],
  womenOnlyOnly: boolean
): PoolSearchResult[] {
  if (!womenOnlyOnly) return pools;
  return pools.filter((pool) => pool.women_only);
}

export const searchService = {
  /**
   * Find open rides on the same route, or a short detour off it.
   * The search_pools RPC only keeps destinations within ~1.5 km, so a Cyber Hub
   * ride is invisible to an airport search. Candidates are read from open pools
   * and scored here.
   */
  async searchPools(params: SearchParams): Promise<PoolSearchResult[]> {
    try {
      const rows = await fetchOpenPools(params);
      if (rows != null) {
        return scoreOpenPools(rows, params);
      }
    } catch (err) {
      console.error('detour search failed, falling back to exact search:', err);
    }
    return searchExactPools(params);
  },

  /**
   * Fetch upcoming open pools departing soonest from campus, excluding user's own pools
   */
  async fetchLeavingSoonPools(limit: number = 5, excludeUserId?: string | null): Promise<any[]> {
    try {
      // 30 minute grace buffer into past for rides leaving right around now
      const bufferTime = new Date(Date.now() - 30 * 60 * 1000).toISOString();

      let query = supabase
        .from('pools')
        .select(`
          id,
          host_id,
          origin_name,
          destination_name,
          departs_at,
          flexibility_minutes,
          total_seats,
          seats_taken,
          status,
          join_mode,
          estimated_fare_min,
          host:profiles!pools_host_id_fkey(full_name, avatar_url, rating_avg, branch, batch, privacy_mode)
        `)
        .eq('status', 'open')
        .gte('departs_at', bufferTime);

      if (excludeUserId) {
        query = query.neq('host_id', excludeUserId);
      }

      const { data, error } = await query
        .order('departs_at', { ascending: true })
        .limit(limit);

      if (error) {
        console.error('fetchLeavingSoonPools error:', error);
        return [];
      }

      return (data || []).map((pool: any) => {
        const h = pool.host;
        if (!h) return pool;
        const hostDisplayName = getDisplayName({
          fullName: h.full_name,
          branch: h.branch,
          batch: h.batch,
          privacyMode: h.privacy_mode,
        });
        return {
          ...pool,
          host: {
            ...h,
            full_name: hostDisplayName,
            avatar_url: h.privacy_mode === 'cohort' ? null : h.avatar_url,
          },
        };
      });
    } catch (err) {
      console.error('fetchLeavingSoonPools catch error:', err);
      return [];
    }
  },

  /**
   * Fetch user's next upcoming ride (earliest departure)
   */
  async fetchNextRide(userId: string): Promise<any | null> {
    try {
      const nowBuffer = new Date(Date.now() - 2 * 3600 * 1000).toISOString();

      const { data, error } = await (supabase.from('pool_members') as any)
        .select(`
          role,
          status,
          joined_at,
          pool:pools(
            id,
            origin_name,
            destination_name,
            departs_at,
            total_seats,
            seats_taken,
            status,
            join_mode,
            cab_provider,
            cab_vehicle_number,
            host:profiles!pools_host_id_fkey(full_name, avatar_url, branch, batch, privacy_mode)
          )
        `)
        .eq('user_id', userId)
        .eq('status', 'confirmed');

      if (error || !data) {
        if (error) console.error('fetchNextRide error:', error);
        return null;
      }

      // Filter active pools and find the earliest upcoming one
      const activeRides = (data as any[])
        .filter((row) => {
          const pool = row.pool;
          return pool && ['open', 'closed', 'booked'].includes(pool.status) && pool.departs_at >= nowBuffer;
        })
        .map((row) => {
          const pool = row.pool;
          const h = pool?.host;
          let hostName = h?.full_name || 'Host';
          if (h) {
            hostName = getDisplayName(
              {
                fullName: h.full_name,
                branch: h.branch,
                batch: h.batch,
                privacyMode: h.privacy_mode,
              },
              h.privacy_mode === 'cohort' ? 'masked' : undefined
            );
          }
          return {
            ...pool,
            host: h ? { ...h, full_name: hostName } : h,
            myRole: row.role,
          };
        })
        .sort((a, b) => new Date(a.departs_at).getTime() - new Date(b.departs_at).getTime());

      return activeRides[0] || null;
    } catch (err) {
      console.error('fetchNextRide catch error:', err);
      return null;
    }
  },

  /**
   * Create ride alert when search has no results
   */
  async createRideAlert(
    userId: string,
    originName: string,
    originLat: number,
    originLng: number,
    destName: string,
    destLat: number,
    destLng: number,
    windowStart: Date,
    windowEnd: Date,
    seats: number = 1
  ): Promise<{ success: boolean; error: Error | null }> {
    try {
      const originGeog = `SRID=4326;POINT(${originLng} ${originLat})`;
      const destGeog = `SRID=4326;POINT(${destLng} ${destLat})`;

      const { error } = await (supabase.from('ride_alerts') as any).insert({
        user_id: userId,
        origin_name: originName,
        origin_geog: originGeog as any,
        destination_name: destName,
        destination_geog: destGeog as any,
        window_start: windowStart.toISOString(),
        window_end: windowEnd.toISOString(),
        seats,
        active: true,
      });

      if (error) return { success: false, error };
      return { success: true, error: null };
    } catch (err: any) {
      return { success: false, error: err };
    }
  },
};

async function queryOpenPools(select: string, earliestIso: string) {
  return (supabase.from('pools') as any)
    .select(select)
    .eq('status', 'open')
    .gte('departs_at', earliestIso)
    .order('departs_at', { ascending: true })
    .limit(100);
}

function rowHasCoordinates(row: any): boolean {
  return (
    readCoordinate(row?.origin_latitude, row?.origin_longitude, row?.origin_geog) != null &&
    readCoordinate(row?.destination_latitude, row?.destination_longitude, row?.destination_geog) != null
  );
}

async function fetchOpenPools(params: SearchParams): Promise<any[] | null> {
  const earliestMs =
    Math.min(params.windowStart.getTime(), Date.now() - HORIZON_GRACE_MS) - FLEX_PAD_MS;
  const earliestIso = new Date(earliestMs).toISOString();
  const selects = [
    POOL_SELECT_WITH_LAT,
    POOL_SELECT_WITH_GEOG,
    POOL_SELECT_LAT_ONLY,
    POOL_SELECT_GEOG_ONLY,
  ];

  let sawSuccess = false;
  for (const select of selects) {
    const { data, error } = await queryOpenPools(select, earliestIso);
    if (error) {
      console.error('open pool query failed:', error);
      continue;
    }
    sawSuccess = true;
    const rows = data || [];
    if (rows.length === 0 || rows.some(rowHasCoordinates)) {
      return rows;
    }
  }

  return sawSuccess ? [] : null;
}

function hostFields(host: any) {
  if (!host) {
    return { host_name: 'Student', host_avatar_url: null as string | null, host_rating_avg: 0 };
  }
  const hostName = getDisplayName({
    fullName: host.full_name,
    branch: host.branch,
    batch: host.batch,
    privacyMode: host.privacy_mode,
  });
  return {
    host_name: hostName,
    host_avatar_url: host.privacy_mode === 'cohort' ? null : host.avatar_url ?? null,
    host_rating_avg: Number(host.rating_avg) || 0,
  };
}

function scoreOpenPools(rows: any[], params: SearchParams): PoolSearchResult[] {
  const now = Date.now();
  const seatsNeeded = params.seatsNeeded || 1;
  const horizonStartMs = Math.min(params.windowStart.getTime(), now - HORIZON_GRACE_MS);
  const horizonEndMs = Math.max(params.windowEnd.getTime(), now + HORIZON_MS);
  const byId = new Map<string, any>();
  const candidates: SearchCandidate[] = [];

  for (const row of rows) {
    const origin = readCoordinate(row.origin_latitude, row.origin_longitude, row.origin_geog);
    const destination = readCoordinate(
      row.destination_latitude,
      row.destination_longitude,
      row.destination_geog
    );
    if (!origin || !destination || !row.id) continue;
    const totalSeats = Number(row.total_seats) || 0;
    const seatsTaken = Number(row.seats_taken) || 0;
    candidates.push({
      id: String(row.id),
      hostId: String(row.host_id),
      origin,
      destination,
      destinationName: row.destination_name || 'Destination',
      departsAtMs: new Date(row.departs_at).getTime(),
      flexibilityMinutes: Number(row.flexibility_minutes) || 0,
      seatsLeft: totalSeats - seatsTaken,
    });
    byId.set(String(row.id), row);
  }

  return rankSearchCandidates(candidates, {
    origin: { lat: params.originLat, lng: params.originLng },
    destination: { lat: params.destLat, lng: params.destLng },
    windowStartMs: params.windowStart.getTime(),
    windowEndMs: params.windowEnd.getTime(),
    horizonStartMs,
    horizonEndMs,
    seatsNeeded,
    userId: params.userId,
  }).map((ranked) => {
    const row = byId.get(ranked.id);
    const totalSeats = Number(row.total_seats) || 0;
    const seatsTaken = Number(row.seats_taken) || 0;
      const hostRecord = Array.isArray(row.host) ? row.host[0] : row.host;
      const host = hostFields(hostRecord);
    return {
      id: ranked.id,
      host_id: String(row.host_id),
      ...host,
      origin_name: row.origin_name,
      destination_name: row.destination_name,
      departs_at: row.departs_at,
      flexibility_minutes: Number(row.flexibility_minutes) || 0,
      total_seats: totalSeats,
      seats_taken: seatsTaken,
      seats_left: totalSeats - seatsTaken,
      status: row.status,
      join_mode: row.join_mode,
      estimated_fare_per_person: Math.round(
        Number(row.estimated_fare_min || 0) / Math.max(seatsTaken + seatsNeeded, 1)
      ),
      time_diff_minutes: ranked.timeDiffMinutes,
      dest_distance_m: ranked.destDistanceM,
      detour_minutes: ranked.match.shownMinutes,
      your_detour_minutes: ranked.match.yourDetourMinutes,
      host_detour_minutes: ranked.match.hostDetourMinutes,
      detour_label: ranked.match.label,
      detour_badge: ranked.match.badge,
      detour_note: ranked.match.note,
      women_only: Boolean(row.women_only),
    };
  });
}

async function searchExactPools(params: SearchParams): Promise<PoolSearchResult[]> {
  const { data, error } = await (supabase.rpc as any)('search_pools', {
    p_origin_lat: params.originLat,
    p_origin_lng: params.originLng,
    p_dest_lat: params.destLat,
    p_dest_lng: params.destLng,
    p_window_start: params.windowStart.toISOString(),
    p_window_end: params.windowEnd.toISOString(),
    p_seats_needed: params.seatsNeeded || 1,
    p_user_id: params.userId || null,
  });

  if (error) {
    console.error('search_pools RPC error:', error);
    return [];
  }

  const mapped: PoolSearchResult[] = ((data || []) as PoolSearchResult[]).map((row) => {
    const samePlace = Number(row.dest_distance_m) <= 2000;
    return {
      ...row,
      detour_minutes: 0,
      your_detour_minutes: 0,
      host_detour_minutes: 0,
      detour_label: samePlace ? 'same_route' : 'detour',
      detour_badge: samePlace ? 'Same route' : 'Nearby destination',
      detour_note: samePlace
        ? 'This ride is going to the same place.'
        : 'This ride ends near your destination.',
      women_only: Boolean(row.women_only),
    };
  });

  return hydrateWomenOnly(mapped);
}

async function hydrateWomenOnly(rows: PoolSearchResult[]): Promise<PoolSearchResult[]> {
  if (rows.length === 0) return rows;

  const { data, error } = await (supabase.from('pools') as any)
    .select('id, women_only')
    .in('id', rows.map((row) => row.id));

  if (error || !data) return rows;

  const flags = new Map<string, boolean>(
    (data as { id: string; women_only: boolean }[]).map((row) => [String(row.id), Boolean(row.women_only)])
  );

  return rows.map((row) => ({
    ...row,
    women_only: flags.get(row.id) ?? row.women_only,
  }));
}
