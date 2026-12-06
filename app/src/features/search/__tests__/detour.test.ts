import {
  matchDetour,
  parseGeographyPoint,
  rankSearchCandidates,
  readCoordinate,
  type SearchCandidate,
} from '../detour';

const campus = { lat: 28.24765, lng: 76.81395 };
const cyberHub = { lat: 28.495, lng: 77.089 };
const airportT3 = { lat: 28.55616, lng: 77.08638 };
const ndls = { lat: 28.6429, lng: 77.2195 };
const westOfCampus = { lat: 28.2, lng: 76.2 };

describe('matchDetour', () => {
  it('finds a Cyber Hub ride when someone searches for IGI T3', () => {
    const match = matchDetour({
      poolOrigin: campus,
      poolDestination: cyberHub,
      poolDestinationName: 'DLF Cyber Hub',
      searchOrigin: campus,
      searchDestination: airportT3,
    });

    expect(match).not.toBeNull();
    expect(match?.label).toBe('detour');
    expect(match?.yourDetourMinutes).toBeGreaterThanOrEqual(3);
    expect(match?.yourDetourMinutes).toBeLessThanOrEqual(8);
    expect(match?.hostDetourMinutes).toBe(0);
    expect(match?.badge).toBe(`+${match?.shownMinutes} min detour`);
    expect(match?.note).toContain('DLF Cyber Hub');
    expect(match?.note).toContain('extra for you');
  });

  it('still matches when the map pins are a little off the seeded coordinates', () => {
    const match = matchDetour({
      poolOrigin: { lat: 28.2492, lng: 76.8165 },
      poolDestination: { lat: 28.4946, lng: 77.0914 },
      poolDestinationName: 'Cyber Hub',
      searchOrigin: campus,
      searchDestination: { lat: 28.5558, lng: 77.0849 },
    });

    expect(match).not.toBeNull();
    expect(match!.shownMinutes).toBeGreaterThan(0);
    expect(match!.shownMinutes).toBeLessThanOrEqual(15);
  });

  it('finds an airport ride for a Cyber Hub search as a drop on the way', () => {
    const match = matchDetour({
      poolOrigin: campus,
      poolDestination: airportT3,
      poolDestinationName: 'IGI Airport Terminal 3',
      searchOrigin: campus,
      searchDestination: cyberHub,
    });

    expect(match).not.toBeNull();
    expect(match?.yourDetourMinutes).toBe(0);
    expect(match?.hostDetourMinutes).toBeGreaterThanOrEqual(3);
    expect(match?.hostDetourMinutes).toBeLessThanOrEqual(8);
    expect(match?.note).toContain('Drops you on the way');
  });

  it('labels the same destination as the same route', () => {
    const match = matchDetour({
      poolOrigin: campus,
      poolDestination: airportT3,
      poolDestinationName: 'IGI Airport Terminal 3',
      searchOrigin: { lat: campus.lat + 0.002, lng: campus.lng + 0.002 },
      searchDestination: { lat: airportT3.lat + 0.004, lng: airportT3.lng - 0.003 },
    });

    expect(match?.label).toBe('same_route');
    expect(match?.badge).toBe('Same route');
    expect(match?.shownMinutes).toBe(0);
  });

  it('hides a Cyber Hub ride for a New Delhi station search', () => {
    const match = matchDetour({
      poolOrigin: campus,
      poolDestination: cyberHub,
      poolDestinationName: 'DLF Cyber Hub',
      searchOrigin: campus,
      searchDestination: ndls,
    });

    expect(match).toBeNull();
  });

  it('hides a ride headed the other direction', () => {
    const match = matchDetour({
      poolOrigin: campus,
      poolDestination: cyberHub,
      poolDestinationName: 'DLF Cyber Hub',
      searchOrigin: campus,
      searchDestination: westOfCampus,
    });

    expect(match).toBeNull();
  });
});

describe('rankSearchCandidates', () => {
  const now = Date.parse('2026-12-06T13:00:00Z');
  const windowStart = now - 2 * 60 * 60 * 1000;
  const windowEnd = now + 2 * 60 * 60 * 1000;

  const cyberRide: SearchCandidate = {
    id: 'cyber',
    hostId: 'host-a',
    origin: campus,
    destination: cyberHub,
    destinationName: 'DLF Cyber Hub',
    departsAtMs: now + 90 * 60 * 1000,
    flexibilityMinutes: 15,
    seatsLeft: 3,
  };

  function rank(candidates: SearchCandidate[], destination = airportT3) {
    return rankSearchCandidates(candidates, {
      origin: campus,
      destination,
      windowStartMs: windowStart,
      windowEndMs: windowEnd,
      horizonStartMs: now - 30 * 60 * 1000,
      horizonEndMs: now + 48 * 60 * 60 * 1000,
      seatsNeeded: 1,
      userId: 'searcher',
    });
  }

  it('returns the Cyber Hub ride for an airport search inside the time window', () => {
    const ranked = rank([cyberRide]);
    expect(ranked).toHaveLength(1);
    expect(ranked[0].id).toBe('cyber');
    expect(ranked[0].inPreferredWindow).toBe(true);
    expect(ranked[0].match.yourDetourMinutes).toBeGreaterThanOrEqual(3);
  });

  it('keeps a ride later the same day, behind one that leaves near the selected time', () => {
    const later = { ...cyberRide, id: 'later', departsAtMs: now + 10 * 60 * 60 * 1000 };
    const ranked = rank([later, cyberRide]);
    expect(ranked.map((row) => row.id)).toEqual(['cyber', 'later']);
    expect(ranked[1].inPreferredWindow).toBe(false);
  });

  it('skips the searcher\'s own ride, a full cab, and a ride outside the next two days', () => {
    const ranked = rank([
      { ...cyberRide, id: 'mine', hostId: 'searcher' },
      { ...cyberRide, id: 'full', seatsLeft: 0 },
      { ...cyberRide, id: 'next-week', departsAtMs: now + 5 * 24 * 60 * 60 * 1000 },
      cyberRide,
    ]);
    expect(ranked.map((row) => row.id)).toEqual(['cyber']);
  });
});

describe('readCoordinate', () => {
  it('reads stored latitude columns', () => {
    expect(readCoordinate(28.495, 77.089, null)).toEqual({ lat: 28.495, lng: 77.089 });
  });

  it('reads a GeoJSON point and a WKT point', () => {
    expect(parseGeographyPoint({ type: 'Point', coordinates: [77.089, 28.495] })).toEqual({
      lat: 28.495,
      lng: 77.089,
    });
    expect(parseGeographyPoint('SRID=4326;POINT(77.089 28.495)')).toEqual({
      lat: 28.495,
      lng: 77.089,
    });
  });

  it('reads an EWKB point when latitude columns are missing', () => {
    const bytes = new Uint8Array(1 + 4 + 4 + 8 + 8);
    const view = new DataView(bytes.buffer);
    bytes[0] = 1;
    view.setUint32(1, 0x20000001, true);
    view.setUint32(5, 4326, true);
    view.setFloat64(9, 77.089, true);
    view.setFloat64(17, 28.495, true);
    const hex = Array.from(bytes)
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');

    expect(readCoordinate(null, null, hex)).toEqual({ lat: 28.495, lng: 77.089 });
  });
});
