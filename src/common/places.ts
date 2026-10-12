// Where Sokoni's cities are, so a listing posted with just "Lagos" can still be
// found by distance. Coordinates are city centres: good to a few kilometres,
// which is all "near me" needs, and they reveal nothing about anyone's address.

export const KNOWN_CITIES: Record<string, { lat: number; lng: number; country: string }> = {
  lagos: { lat: 6.5244, lng: 3.3792, country: 'Nigeria' },
  abuja: { lat: 9.0765, lng: 7.3986, country: 'Nigeria' },
  ibadan: { lat: 7.3775, lng: 3.947, country: 'Nigeria' },
  'port harcourt': { lat: 4.8156, lng: 7.0498, country: 'Nigeria' },
  kano: { lat: 12.0022, lng: 8.592, country: 'Nigeria' },
  enugu: { lat: 6.4584, lng: 7.5464, country: 'Nigeria' },
  aba: { lat: 5.1066, lng: 7.3667, country: 'Nigeria' },
  'benin city': { lat: 6.335, lng: 5.6037, country: 'Nigeria' },
  accra: { lat: 5.6037, lng: -0.187, country: 'Ghana' },
  kumasi: { lat: 6.6885, lng: -1.6244, country: 'Ghana' },
  tamale: { lat: 9.4008, lng: -0.8393, country: 'Ghana' },
  takoradi: { lat: 4.8845, lng: -1.7554, country: 'Ghana' },
  nairobi: { lat: -1.286, lng: 36.8172, country: 'Kenya' },
  mombasa: { lat: -4.0435, lng: 39.6682, country: 'Kenya' },
  kisumu: { lat: -0.0917, lng: 34.768, country: 'Kenya' },
  nakuru: { lat: -0.3031, lng: 36.08, country: 'Kenya' },
  kampala: { lat: 0.3476, lng: 32.5825, country: 'Uganda' },
  entebbe: { lat: 0.0512, lng: 32.4637, country: 'Uganda' },
  jinja: { lat: 0.4244, lng: 33.2042, country: 'Uganda' },
};

export function placeOf(city: string): { lat: number; lng: number; country: string } | undefined {
  return KNOWN_CITIES[city.trim().toLowerCase()];
}

/** Great-circle distance in kilometres. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A lat/lng box around a point that contains every spot within `km` of it (for a cheap first filter). */
export function boundingBox(p: { lat: number; lng: number }, km: number) {
  const dLat = km / 111.32;
  const dLng = km / (111.32 * Math.max(0.01, Math.cos((p.lat * Math.PI) / 180)));
  return { minLat: p.lat - dLat, maxLat: p.lat + dLat, minLng: p.lng - dLng, maxLng: p.lng + dLng };
}
