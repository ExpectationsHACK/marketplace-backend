import { boundingBox, distanceKm, placeOf } from './places.js';

describe('places', () => {
  it('knows the cities Sokoni serves, whatever the casing', () => {
    expect(placeOf('  lagos ')).toMatchObject({ country: 'Nigeria' });
    expect(placeOf('Kampala')).toMatchObject({ country: 'Uganda' });
    expect(placeOf('Atlantis')).toBeUndefined();
  });

  it('measures great-circle distance', () => {
    const lagos = placeOf('Lagos')!;
    const abuja = placeOf('Abuja')!;
    expect(distanceKm(lagos, abuja)).toBeGreaterThan(510);
    expect(distanceKm(lagos, abuja)).toBeLessThan(540);
    expect(distanceKm(lagos, lagos)).toBe(0);
  });

  it('draws a box that holds every point within the radius', () => {
    const accra = placeOf('Accra')!;
    const box = boundingBox(accra, 25);
    for (const [dLat, dLng] of [[0.22, 0], [-0.22, 0], [0, 0.22], [0, -0.22]]) {
      const p = { lat: accra.lat + dLat, lng: accra.lng + dLng };
      if (distanceKm(accra, p) <= 25) {
        expect(p.lat >= box.minLat && p.lat <= box.maxLat && p.lng >= box.minLng && p.lng <= box.maxLng).toBe(true);
      }
    }
  });
});
