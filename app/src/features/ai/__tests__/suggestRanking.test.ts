import { SuggestionCandidate, rankSuggestions } from '../suggestRanking';

function pool(
  overrides: Partial<SuggestionCandidate> &
    Pick<SuggestionCandidate, 'id' | 'destinationName' | 'departsAt'>
): SuggestionCandidate {
  return {
    originName: 'BML Munjal University Main Gate',
    originLatitude: 28.24765,
    originLongitude: 76.81395,
    destinationLatitude: 28.5,
    destinationLongitude: 77.05,
    windowStart: null,
    windowEnd: null,
    totalSeats: 4,
    seatsTaken: 0,
    estimatedFareMin: 40000,
    estimatedTotalFarePaise: 45000,
    status: 'suggested',
    originKind: 'system_suggested',
    womenOnly: false,
    hotspotId: overrides.id,
    direction: 'from_campus',
    ...overrides,
  };
}

const now = new Date(2026, 11, 6, 19, 16, 0);

describe('rankSuggestions', () => {
  it('fills an empty history with the popular campus trips, not the soonest obscure pool', () => {
    const ranked = rankSuggestions(
      [
        pool({
          id: 'iffco',
          destinationName: 'IFFCO Chowk Metro Station, Gurugram',
          departsAt: new Date(2026, 11, 6, 19, 40, 0).toISOString(),
          destinationLatitude: 28.47214,
          destinationLongitude: 77.07255,
        }),
        pool({
          id: 'igi',
          destinationName: 'IGI Airport Terminal 3 (T3)',
          departsAt: new Date(2026, 11, 6, 21, 0, 0).toISOString(),
          destinationLatitude: 28.55616,
          destinationLongitude: 77.08638,
        }),
        pool({
          id: 'igi-later',
          destinationName: 'IGI Airport Terminal 3 (T3)',
          departsAt: new Date(2026, 11, 6, 22, 30, 0).toISOString(),
          destinationLatitude: 28.55616,
          destinationLongitude: 77.08638,
        }),
        pool({
          id: 'huda',
          destinationName: 'Millennium City Centre Gurugram Metro (HUDA City Centre)',
          departsAt: new Date(2026, 11, 6, 21, 40, 0).toISOString(),
          destinationLatitude: 28.45927,
          destinationLongitude: 77.07268,
        }),
        pool({
          id: 'cyber',
          destinationName: 'DLF Cyber Hub / Cyber City, Gurugram',
          departsAt: new Date(2026, 11, 7, 8, 30, 0).toISOString(),
          destinationLatitude: 28.495,
          destinationLongitude: 77.089,
        }),
        pool({
          id: 'back',
          originName: 'Khan Market, New Delhi',
          destinationName: 'BML Munjal University Main Gate',
          direction: 'to_campus',
          departsAt: new Date(2026, 11, 6, 19, 30, 0).toISOString(),
          originLatitude: 28.5996,
          originLongitude: 77.227,
        }),
      ],
      [],
      now,
      3
    );

    expect(ranked.map((row) => row.pool.id)).toEqual(['igi', 'huda', 'cyber']);
    expect(ranked[0].matchReason).toBe('Popular route from campus');
    expect(ranked[0].headline).toBe('IGI Airport Terminal 3 (T3)');
  });

  it('puts the rider’s own place first and still fills the rest with popular routes', () => {
    const ranked = rankSuggestions(
      [
        pool({
          id: 'iffco',
          destinationName: 'IFFCO Chowk Metro Station, Gurugram',
          departsAt: new Date(2026, 11, 6, 20, 30, 0).toISOString(),
          destinationLatitude: 28.47214,
          destinationLongitude: 77.07255,
          hotspotId: 'hot-iffco',
        }),
        pool({
          id: 'igi',
          destinationName: 'IGI Airport Terminal 3 (T3)',
          departsAt: new Date(2026, 11, 6, 21, 0, 0).toISOString(),
          destinationLatitude: 28.55616,
          destinationLongitude: 77.08638,
        }),
        pool({
          id: 'cyber',
          destinationName: 'DLF Cyber Hub / Cyber City, Gurugram',
          departsAt: new Date(2026, 11, 6, 21, 40, 0).toISOString(),
          destinationLatitude: 28.495,
          destinationLongitude: 77.089,
        }),
      ],
      [
        {
          hotspotId: 'hot-iffco',
          direction: 'from_campus',
          destinationName: 'IFFCO Chowk',
          destinationLatitude: 28.47214,
          destinationLongitude: 77.07255,
          preferredDeparture: new Date(2026, 11, 6, 20, 15, 0).toISOString(),
          status: 'open',
        },
      ],
      now,
      3
    );

    expect(ranked.map((row) => row.pool.id)).toEqual(['iffco', 'igi', 'cyber']);
    expect(ranked[0].matchReason).toBe('Matches your open ride request');
  });

  it('keeps one card when two pools are the same place under different names', () => {
    const ranked = rankSuggestions(
      [
        pool({
          id: 'cyber-evening',
          destinationName: 'Cyber Hub',
          departsAt: new Date(2026, 11, 7, 19, 8, 0).toISOString(),
          destinationLatitude: 28.495,
          destinationLongitude: 77.089,
        }),
        pool({
          id: 'cyber-morning',
          destinationName: 'DLF Cyber Hub / Cyber City, Gurugram',
          departsAt: new Date(2026, 11, 7, 9, 10, 0).toISOString(),
          destinationLatitude: 28.495,
          destinationLongitude: 77.089,
        }),
        pool({
          id: 'igi',
          destinationName: 'IGI Airport Terminal 3 (T3)',
          departsAt: new Date(2026, 11, 7, 8, 30, 0).toISOString(),
          destinationLatitude: 28.55616,
          destinationLongitude: 77.08638,
        }),
        pool({
          id: 'huda',
          destinationName: 'Millennium City Centre Gurugram Metro (HUDA City Centre)',
          departsAt: new Date(2026, 11, 7, 9, 50, 0).toISOString(),
          destinationLatitude: 28.45927,
          destinationLongitude: 77.07268,
        }),
      ],
      [
        {
          hotspotId: null,
          direction: 'from_campus',
          destinationName: 'Cyber Hub',
          destinationLatitude: 28.495,
          destinationLongitude: 77.089,
          preferredDeparture: new Date(2026, 11, 7, 19, 9, 0).toISOString(),
          status: 'open',
        },
      ],
      now,
      3
    );

    expect(ranked.map((row) => row.pool.id)).toEqual(['cyber-evening', 'igi', 'huda']);
    expect(ranked[0].matchReason).toBe('Matches your open ride request');
  });

  it('falls back to the soonest pools when nothing personal or popular exists', () => {
    const soon = new Date(2026, 11, 6, 20, 0, 0).toISOString();
    const later = new Date(2026, 11, 6, 23, 0, 0).toISOString();
    const ranked = rankSuggestions(
      [
        pool({ id: 'later', destinationName: 'South Point Mall', departsAt: later }),
        pool({ id: 'soon', destinationName: 'Ambience Mall', departsAt: soon }),
      ],
      [],
      now,
      3
    );

    expect(ranked.map((row) => row.pool.id)).toEqual(['soon', 'later']);
  });

  it('shows a to-campus trip by the place the rider is leaving from', () => {
    const ranked = rankSuggestions(
      [
        pool({
          id: 'return',
          originName: 'IGI Airport Terminal 3 (T3)',
          destinationName: 'BML Munjal University Main Gate',
          direction: 'to_campus',
          departsAt: new Date(2026, 11, 7, 9, 0, 0).toISOString(),
          originLatitude: 28.55616,
          originLongitude: 77.08638,
          destinationLatitude: 28.24765,
          destinationLongitude: 76.81395,
          hotspotId: 'hot-igi',
        }),
      ],
      [
        {
          hotspotId: 'hot-igi',
          direction: 'to_campus',
          destinationName: 'BML Munjal University Main Gate',
          destinationLatitude: 28.24765,
          destinationLongitude: 76.81395,
          preferredDeparture: new Date(2026, 11, 7, 9, 0, 0).toISOString(),
          status: 'open',
        },
      ],
      now,
      3
    );

    expect(ranked).toHaveLength(1);
    expect(ranked[0].headline).toBe('IGI Airport Terminal 3 (T3)');
    expect(ranked[0].matchReason).toBe('Matches your open ride request');
  });
});
