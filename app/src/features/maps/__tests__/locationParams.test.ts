import {
  dateFromParam,
  departureForNewPool,
  locationFromParams,
  locationToParams,
} from '../locationParams';

describe('location params', () => {
  it('reads a destination carried from search', () => {
    expect(
      locationFromParams({
        destName: 'IGI Airport Terminal 3 (T3)',
        destLat: '28.55616',
        destLng: '77.08638',
        destPlaceId: 'place-1',
      })
    ).toEqual({
      name: 'IGI Airport Terminal 3 (T3)',
      latitude: 28.55616,
      longitude: 77.08638,
      placeId: 'place-1',
    });
  });

  it('rejects a destination without coordinates', () => {
    expect(locationFromParams({ destName: 'Airport', destLat: 'nope', destLng: '77' })).toBeNull();
  });

  it('keeps a future search time and replaces a time that already passed', () => {
    const future = new Date(Date.now() + 2 * 60 * 60 * 1000);
    expect(departureForNewPool(future.toISOString()).toISOString()).toBe(future.toISOString());

    const past = new Date(Date.now() - 10 * 60 * 1000);
    const adjusted = departureForNewPool(past.toISOString());
    expect(adjusted.getTime()).toBeGreaterThan(Date.now() + 20 * 60 * 1000);
    expect(dateFromParam(past.toISOString())?.toISOString()).toBe(past.toISOString());
  });

  it('round-trips a selected place into route params', () => {
    const when = new Date('2026-12-06T12:30:00.000Z');
    expect(
      locationToParams(
        {
          name: 'DLF Cyber Hub',
          latitude: 28.495,
          longitude: 77.089,
          placeId: null,
        },
        when
      )
    ).toEqual({
      destName: 'DLF Cyber Hub',
      destLat: '28.495',
      destLng: '77.089',
      departsAt: when.toISOString(),
    });
  });
});
