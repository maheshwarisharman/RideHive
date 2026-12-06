/**
 * Detour matching for ride search.
 *
 * Search used to keep a pool only when its destination was within about 1.5 km.
 * A campus ride to Cyber Hub (~7 km from IGI T3) never appeared for an airport
 * search. This scores the two drop orders and keeps the ride when both people
 * stay within a short extra in-vehicle time, and the two stops are close enough
 * that one is actually a small detour off the other.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_M = 6_371_000;
const CIRCUITY = 1.35;
const SPEED_KMH = 35;
const PICKUP_DWELL_MINUTES = 1;
const SAME_POINT_M = 2_000;
const SAME_ORIGIN_M = 2_500;
/** Straight-line model: Cyber Hub → T3 is about 16 min. NDLS is about 48. */
export const MAX_DESTINATION_LEG_MINUTES = 25;
export const MAX_DETOUR_MINUTES = 20;

export type DetourLabel = 'same_route' | 'detour';

export interface DetourMatch {
  yourDetourMinutes: number;
  hostDetourMinutes: number;
  shownMinutes: number;
  label: DetourLabel;
  badge: string;
  note: string;
  dropSearcherFirst: boolean;
}

export interface SearchCandidate {
  id: string;
  hostId: string;
  origin: LatLng;
  destination: LatLng;
  destinationName: string;
  departsAtMs: number;
  flexibilityMinutes: number;
  seatsLeft: number;
}

export interface RankedDetour {
  id: string;
  match: DetourMatch;
  timeDiffMinutes: number;
  destDistanceM: number;
  inPreferredWindow: boolean;
}

export function haversineM(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dPhi = toRad(b.lat - a.lat);
  const dLam = toRad(b.lng - a.lng);
  const phi1 = toRad(a.lat);
  const phi2 = toRad(b.lat);
  const h =
    Math.sin(dPhi / 2) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLam / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

export function travelMinutes(a: LatLng, b: LatLng): number {
  const km = (haversineM(a, b) / 1000) * CIRCUITY;
  return (km / SPEED_KMH) * 60;
}

export function detourLimitMinutes(directMinutes: number): number {
  return Math.min(MAX_DETOUR_MINUTES, Math.max(12, 0.35 * Math.max(0, directMinutes)));
}

type Rider = 0 | 1;
type Stop = { kind: 'P' | 'D'; rider: Rider };

function precedenceOrderings(): Stop[][] {
  const results: Stop[][] = [];
  const picked = [false, false];
  const dropped = [false, false];
  const cur: Stop[] = [];

  const walk = () => {
    if (cur.length === 4) {
      results.push([...cur]);
      return;
    }
    for (const rider of [0, 1] as const) {
      if (!picked[rider]) {
        picked[rider] = true;
        cur.push({ kind: 'P', rider });
        walk();
        cur.pop();
        picked[rider] = false;
      } else if (!dropped[rider]) {
        dropped[rider] = true;
        cur.push({ kind: 'D', rider });
        walk();
        cur.pop();
        dropped[rider] = false;
      }
    }
  };

  walk();
  return results;
}

function ridersShareTheCab(order: Stop[]): boolean {
  const pickupAt = (rider: Rider) => order.findIndex((stop) => stop.kind === 'P' && stop.rider === rider);
  const dropAt = (rider: Rider) => order.findIndex((stop) => stop.kind === 'D' && stop.rider === rider);
  const secondPickup = Math.max(pickupAt(0), pickupAt(1));
  const firstDrop = Math.min(dropAt(0), dropAt(1));
  return secondPickup < firstDrop;
}

const ORDERINGS = precedenceOrderings().filter(ridersShareTheCab);

function pointFor(stop: Stop, origins: [LatLng, LatLng], dests: [LatLng, LatLng]): LatLng {
  return stop.kind === 'P' ? origins[stop.rider] : dests[stop.rider];
}

function roundMin(minutes: number): number {
  return Math.max(0, Math.round(minutes));
}

function buildCopy(
  destinationName: string,
  yourMinutes: number,
  hostMinutes: number,
  dropSearcherFirst: boolean,
  label: DetourLabel
): { badge: string; note: string; shownMinutes: number } {
  const shownMinutes = roundMin(Math.max(yourMinutes, hostMinutes));
  if (label === 'same_route') {
    return {
      shownMinutes: 0,
      badge: 'Same route',
      note: 'This ride is going to the same place.',
    };
  }
  if (shownMinutes <= 0) {
    return {
      shownMinutes: 0,
      badge: 'On the way',
      note: `On the way with the ride to ${destinationName}.`,
    };
  }
  if (dropSearcherFirst) {
    return {
      shownMinutes,
      badge: `+${shownMinutes} min detour`,
      note: `Drops you on the way to ${destinationName}. About ${shownMinutes} min extra for that ride.`,
    };
  }
  return {
    shownMinutes,
    badge: `+${shownMinutes} min detour`,
    note: `Stops at ${destinationName}, then continues to your destination. About ${shownMinutes} min extra for you.`,
  };
}

export function matchDetour(input: {
  poolOrigin: LatLng;
  poolDestination: LatLng;
  poolDestinationName: string;
  searchOrigin: LatLng;
  searchDestination: LatLng;
}): DetourMatch | null {
  const { poolOrigin, poolDestination, poolDestinationName, searchOrigin, searchDestination } = input;
  const destDistance = haversineM(poolDestination, searchDestination);
  const originDistance = haversineM(poolOrigin, searchOrigin);

  if (destDistance <= SAME_POINT_M && originDistance <= SAME_ORIGIN_M) {
    const copy = buildCopy(poolDestinationName, 0, 0, true, 'same_route');
    return {
      yourDetourMinutes: 0,
      hostDetourMinutes: 0,
      dropSearcherFirst: true,
      label: 'same_route',
      ...copy,
    };
  }

  if (travelMinutes(poolDestination, searchDestination) > MAX_DESTINATION_LEG_MINUTES) {
    return null;
  }

  const origins: [LatLng, LatLng] = [poolOrigin, searchOrigin];
  const dests: [LatLng, LatLng] = [poolDestination, searchDestination];
  const direct = [travelMinutes(poolOrigin, poolDestination), travelMinutes(searchOrigin, searchDestination)];
  const limits = direct.map((minutes) => detourLimitMinutes(minutes));

  let best: { your: number; host: number; dropSearcherFirst: boolean } | null = null;

  for (const order of ORDERINGS) {
    if (!ridersShareTheCab(order)) continue;
    let elapsed = 0;
    let prev: LatLng | null = null;
    const pickup = [0, 0];
    const drop = [0, 0];

    for (const stop of order) {
      const pt = pointFor(stop, origins, dests);
      if (prev) {
        elapsed += travelMinutes(prev, pt);
        if (stop.kind === 'P' && haversineM(prev, pt) > 10) {
          elapsed += PICKUP_DWELL_MINUTES;
        }
      }
      if (stop.kind === 'P') pickup[stop.rider] = elapsed;
      else drop[stop.rider] = elapsed;
      prev = pt;
    }

    const host = Math.max(0, drop[0] - pickup[0] - direct[0]);
    const your = Math.max(0, drop[1] - pickup[1] - direct[1]);
    if (host > limits[0] + 1e-6 || your > limits[1] + 1e-6) continue;

    const dropYou = order.findIndex((stop) => stop.kind === 'D' && stop.rider === 1);
    const dropHost = order.findIndex((stop) => stop.kind === 'D' && stop.rider === 0);
    const candidate = { your, host, dropSearcherFirst: dropYou < dropHost };
    if (
      !best ||
      candidate.your < best.your - 1e-6 ||
      (Math.abs(candidate.your - best.your) <= 1e-6 && candidate.host < best.host)
    ) {
      best = candidate;
    }
  }

  if (!best) return null;

  const label: DetourLabel = 'detour';
  const copy = buildCopy(
    poolDestinationName,
    best.your,
    best.host,
    best.dropSearcherFirst,
    label
  );
  return {
    yourDetourMinutes: roundMin(best.your),
    hostDetourMinutes: roundMin(best.host),
    dropSearcherFirst: best.dropSearcherFirst,
    label,
    ...copy,
  };
}

function overlaps(departsAtMs: number, flexibilityMinutes: number, startMs: number, endMs: number): boolean {
  const flexMs = Math.max(0, flexibilityMinutes) * 60 * 1000;
  return departsAtMs + flexMs >= startMs && departsAtMs - flexMs <= endMs;
}

export function rankSearchCandidates(
  candidates: SearchCandidate[],
  query: {
    origin: LatLng;
    destination: LatLng;
    windowStartMs: number;
    windowEndMs: number;
    horizonStartMs: number;
    horizonEndMs: number;
    seatsNeeded: number;
    userId?: string | null;
  }
): RankedDetour[] {
  const midpoint = query.windowStartMs + (query.windowEndMs - query.windowStartMs) / 2;
  const ranked: RankedDetour[] = [];

  for (const candidate of candidates) {
    if (query.userId && candidate.hostId === query.userId) continue;
    if (candidate.seatsLeft < query.seatsNeeded) continue;
    if (
      !overlaps(
        candidate.departsAtMs,
        candidate.flexibilityMinutes,
        query.horizonStartMs,
        query.horizonEndMs
      )
    ) {
      continue;
    }

    const match = matchDetour({
      poolOrigin: candidate.origin,
      poolDestination: candidate.destination,
      poolDestinationName: candidate.destinationName,
      searchOrigin: query.origin,
      searchDestination: query.destination,
    });
    if (!match) continue;

    ranked.push({
      id: candidate.id,
      match,
      destDistanceM: Math.round(haversineM(candidate.destination, query.destination)),
      timeDiffMinutes: Math.round(Math.abs(candidate.departsAtMs - midpoint) / 60000),
      inPreferredWindow: overlaps(
        candidate.departsAtMs,
        candidate.flexibilityMinutes,
        query.windowStartMs,
        query.windowEndMs
      ),
    });
  }

  ranked.sort((a, b) => {
    if (a.inPreferredWindow !== b.inPreferredWindow) return a.inPreferredWindow ? -1 : 1;
    if (a.match.label !== b.match.label) return a.match.label === 'same_route' ? -1 : 1;
    if (a.match.shownMinutes !== b.match.shownMinutes) {
      return a.match.shownMinutes - b.match.shownMinutes;
    }
    return a.timeDiffMinutes - b.timeDiffMinutes;
  });

  return ranked;
}

export function parseGeographyPoint(value: unknown): LatLng | null {
  if (value == null) return null;

  if (typeof value === 'object') {
    const record = value as { coordinates?: unknown; type?: string };
    if (Array.isArray(record.coordinates) && record.coordinates.length >= 2) {
      const lng = Number(record.coordinates[0]);
      const lat = Number(record.coordinates[1]);
      if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
    }
  }

  if (typeof value !== 'string') return null;

  const wkt = value.match(/POINT\s*\(\s*([-\d.]+)\s+([-\d.]+)\s*\)/i);
  if (wkt) {
    const lng = Number(wkt[1]);
    const lat = Number(wkt[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
  }

  if (/^[0-9a-fA-F]+$/.test(value) && value.length >= 42) {
    return parseEwkbPoint(value);
  }

  return null;
}

function parseEwkbPoint(hex: string): LatLng | null {
  try {
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    const view = new DataView(bytes.buffer);
    const littleEndian = bytes[0] === 1;
    const type = view.getUint32(1, littleEndian);
    let offset = 5;
    if (type & 0x20000000) offset += 4;
    const lng = view.getFloat64(offset, littleEndian);
    const lat = view.getFloat64(offset + 8, littleEndian);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return { lat, lng };
  } catch {
    return null;
  }
}

export function readCoordinate(
  latValue: unknown,
  lngValue: unknown,
  geogValue: unknown
): LatLng | null {
  const lat = Number(latValue);
  const lng = Number(lngValue);
  if (Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0)) {
    return { lat, lng };
  }
  return parseGeographyPoint(geogValue);
}
