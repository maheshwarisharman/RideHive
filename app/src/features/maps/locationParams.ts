import { LocationItem } from './mapsService';

export function firstParam(value?: string | string[]): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

export function locationFromParams(params: {
  destName?: string | string[];
  destLat?: string | string[];
  destLng?: string | string[];
  destPlaceId?: string | string[];
}): LocationItem | null {
  const name = firstParam(params.destName);
  const latitude = Number(firstParam(params.destLat));
  const longitude = Number(firstParam(params.destLng));
  if (!name || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return {
    name,
    latitude,
    longitude,
    placeId: firstParam(params.destPlaceId) ?? null,
  };
}

export function dateFromParam(value?: string | string[]): Date | null {
  const raw = firstParam(value);
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Keep an explicit future search time. A time that has already passed becomes 30 minutes from now. */
export function departureForNewPool(value?: string | string[]): Date {
  const fallback = new Date(Date.now() + 30 * 60 * 1000);
  const parsed = dateFromParam(value);
  if (!parsed) return fallback;
  if (parsed.getTime() < Date.now() + 5 * 60 * 1000) return fallback;
  return parsed;
}

export function locationToParams(location: LocationItem, departsAt?: Date) {
  return {
    destName: location.name,
    destLat: String(location.latitude),
    destLng: String(location.longitude),
    ...(location.placeId ? { destPlaceId: location.placeId } : {}),
    ...(departsAt ? { departsAt: departsAt.toISOString() } : {}),
  };
}
