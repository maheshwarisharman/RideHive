export type SuggestionDirection = 'from_campus' | 'to_campus' | 'other';

export interface SuggestionCandidate {
  id: string;
  originName: string;
  destinationName: string;
  originLatitude: number;
  originLongitude: number;
  destinationLatitude: number;
  destinationLongitude: number;
  departsAt: string;
  windowStart: string | null;
  windowEnd: string | null;
  totalSeats: number;
  seatsTaken: number;
  estimatedFareMin: number;
  estimatedTotalFarePaise: number | null;
  status: string;
  originKind: 'user_created' | 'system_suggested' | 'system_matched';
  womenOnly: boolean;
  hotspotId: string | null;
  direction: SuggestionDirection | null;
}

export interface RiderIntent {
  hotspotId: string | null;
  direction: SuggestionDirection;
  destinationName: string;
  destinationLatitude: number;
  destinationLongitude: number;
  preferredDeparture: string | null;
  status: string;
}

export interface RankedSuggestion {
  pool: SuggestionCandidate;
  matchReason: string;
  headline: string;
  score: number;
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'from',
  'near',
  'road',
  'station',
  'gate',
  'city',
  'gurugram',
  'gurgaon',
  'delhi',
  'metro',
  'centre',
  'center',
  'terminal',
  'airport',
  'railway',
  'mall',
  'campus',
  'main',
  'university',
  'international',
  'domestic',
  'new',
]);

function normalize(value: string) {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, ' ');
}

function tokens(value: string) {
  return normalize(value)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 2 && !STOP_WORDS.has(token));
}

export function placeNamesMatch(a: string, b: string) {
  const left = tokens(a);
  const right = new Set(tokens(b));
  if (left.length === 0 || right.size === 0) return false;
  const overlap = left.filter((token) => right.has(token)).length;
  return overlap >= 2 || (overlap >= 1 && (left.length === 1 || right.size === 1));
}

export function isCampusPlace(name: string) {
  const normalized = normalize(name);
  return (
    normalized.includes('bml') || normalized.includes('munjal') || normalized.includes('sidhrawali')
  );
}

/** The end of the trip a campus rider recognizes: the off-campus place. */
export function interestingPlaceName(
  pool: Pick<SuggestionCandidate, 'originName' | 'destinationName' | 'direction'>
) {
  if (pool.direction === 'to_campus' || isCampusPlace(pool.destinationName)) {
    return pool.originName;
  }
  return pool.destinationName;
}

function popularScore(name: string) {
  const normalized = normalize(name);
  if (
    normalized.includes('igi') ||
    normalized.includes('terminal 3') ||
    /\bt3\b/.test(normalized)
  ) {
    return 48;
  }
  if (normalized.includes('cyber hub') || normalized.includes('cyber city')) return 44;
  if (normalized.includes('millennium') || normalized.includes('huda')) return 42;
  if (normalized.includes('ndls') || normalized.includes('new delhi railway')) return 40;
  return 0;
}

function distanceKm(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number }
) {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = radians(b.latitude - a.latitude);
  const dLng = radians(b.longitude - a.longitude);
  const lat1 = radians(a.latitude);
  const lat2 = radians(b.latitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function clockDistanceMinutes(a: Date, b: Date) {
  const aMinutes = a.getHours() * 60 + a.getMinutes();
  const bMinutes = b.getHours() * 60 + b.getMinutes();
  const diff = Math.abs(aMinutes - bMinutes);
  return Math.min(diff, 1440 - diff);
}

function tripEnd(pool: SuggestionCandidate) {
  if (pool.direction === 'to_campus' || isCampusPlace(pool.destinationName)) {
    return { latitude: pool.originLatitude, longitude: pool.originLongitude };
  }
  return { latitude: pool.destinationLatitude, longitude: pool.destinationLongitude };
}

/**
 * Pick a short, demo-friendly suggestion list.
 * Personal routes win. Otherwise the well-known campus trips (airport, Cyber Hub,
 * HUDA metro, NDLS) fill the row. Obscure forecast buckets stay hidden when
 * either of those exists. One card per place.
 */
export function rankSuggestions(
  pools: SuggestionCandidate[],
  intents: RiderIntent[],
  now: Date,
  limit: number
): RankedSuggestion[] {
  const wantsToCampus = intents.some((intent) => intent.direction === 'to_campus');

  const scored = pools.map((pool) => {
    const place = interestingPlaceName(pool);
    const end = tripEnd(pool);
    let relevance = 0;
    let reason = '';
    let matchedOpenRequest = false;

    for (const intent of intents) {
      const sameDirection = (pool.direction || 'other') === intent.direction;
      const nameMatch =
        placeNamesMatch(place, intent.destinationName) ||
        placeNamesMatch(pool.destinationName, intent.destinationName);
      const km = distanceKm(end, {
        latitude: intent.destinationLatitude,
        longitude: intent.destinationLongitude,
      });
      const exact = Boolean(pool.hotspotId) && pool.hotspotId === intent.hotspotId && sameDirection;
      const openish = intent.status === 'open' || intent.status === 'proposed';

      let next = 0;
      let nextReason = '';
      if (exact || (nameMatch && km <= 8)) {
        next = 120;
        nextReason = openish ? 'Matches your open ride request' : 'Matches a ride you requested';
      } else if (nameMatch) {
        next = 100;
        nextReason = 'Matches a place you asked for';
      } else if (sameDirection && km <= 1.5) {
        // Gurugram hubs sit a few kilometres apart. Only treat this as the
        // same place when the pin is essentially the venue the rider named.
        next = 90;
        nextReason = 'Near a place you recently requested';
      }

      if (next > relevance) {
        relevance = next;
        reason = nextReason;
        matchedOpenRequest = openish && next >= 100;
      }
    }

    const departs = new Date(pool.departsAt);
    const timeBonus = intents.some((intent) => {
      if (!intent.preferredDeparture || relevance < 90) return false;
      return clockDistanceMinutes(new Date(intent.preferredDeparture), departs) <= 90;
    })
      ? 20
      : 0;

    const pop = popularScore(place);
    if (!reason && pop > 0) {
      reason =
        pool.originKind === 'user_created' && pool.seatsTaken > 0
          ? 'Riders are already joining this popular route'
          : 'Popular route from campus';
    }
    if (!reason) {
      reason =
        pool.originKind === 'system_matched'
          ? 'Matched from active ride requests'
          : 'Upcoming campus pool';
    }
    if (matchedOpenRequest && pool.originKind === 'user_created' && pool.seatsTaken > 0) {
      reason = 'Matches your request, and riders have already joined';
    }

    const minutesAway = Math.max(0, (departs.getTime() - now.getTime()) / 60000);
    const soon = Math.max(0, 18 - minutesAway / 90);
    const campusPenalty =
      !wantsToCampus && (pool.direction === 'to_campus' || isCampusPlace(pool.destinationName))
        ? 50
        : 0;
    const liveBonus = pool.originKind === 'user_created' && pool.seatsTaken > 0 ? 12 : 0;
    const popularity = relevance >= 90 ? pop * 0.15 : pop;

    return {
      pool,
      matchReason: reason,
      headline: place,
      relevance,
      pop,
      score:
        relevance + timeBonus + popularity + soon + liveBonus - campusPenalty - minutesAway / 360,
    };
  });

  scored.sort((a, b) => b.score - a.score || a.pool.departsAt.localeCompare(b.pool.departsAt));

  const hasMeaningful = scored.some((row) => row.relevance >= 90 || row.pop > 0);
  const eligible = hasMeaningful
    ? scored.filter((row) => row.relevance >= 90 || row.pop > 0)
    : scored;

  const seen: string[] = [];
  const picked: RankedSuggestion[] = [];
  for (const row of eligible) {
    const key = normalize(row.headline);
    // "Cyber Hub" and "DLF Cyber Hub / Cyber City" are the same trip for a demo card.
    if (seen.some((existing) => existing === key || placeNamesMatch(existing, row.headline))) {
      continue;
    }
    seen.push(key);
    picked.push({
      pool: row.pool,
      matchReason: row.matchReason,
      headline: row.headline,
      score: row.score,
    });
    if (picked.length >= limit) break;
  }
  return picked;
}
