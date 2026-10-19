// Category counts (and the cities in each) appear on home, search and every
// category page, and counting live listings scans them all. They're kept here
// for up to 30 seconds, and dropped the moment any listing changes, so a seller
// never sees a stale count after their own post. Listings that expire on their
// own are picked up when the 30 seconds run out. In-process, like the rate
// limits: each API instance keeps its own.

const TTL_MS = 30_000;
let cached: { at: number; value: unknown } | null = null;

export async function categoryCounts<T>(load: () => Promise<T>): Promise<T> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value as T;
  const value = await load();
  cached = { at: Date.now(), value };
  return value;
}

/** Call after any write that can change which listings are live. */
export function invalidateCategoryCounts() {
  cached = null;
}
