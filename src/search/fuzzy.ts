import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * How close a misspelt word must be to a word in a title (pg_trgm word
 * similarity, 0–1). Tuned on real titles: "iphnoe" scores 0.43 against
 * "iPhone 13 Pro", while unrelated short words ("sofa" against "Social")
 * reach 0.40. Close matches are only a fallback, used when nothing matches
 * exactly, and the answer says so.
 */
export const CLOSE_MATCH_THRESHOLD = 0.42;

/**
 * Live listings and products whose titles contain a word close to every typed
 * word, best first. Runs only when the exact search found nothing. The `<%`
 * operator is answered from the trigram indexes on the titles.
 */
export async function closeMatchIds(prisma: PrismaService, tokens: string[], limit: number): Promise<{ listingIds: string[]; productIds: string[] }> {
  if (!tokens.length) return { listingIds: [], productIds: [] };
  const q = tokens.join(' ');
  const listingWords = Prisma.join(tokens.map((t) => Prisma.sql`${t} <% l."title"`), ' AND ');
  const productWords = Prisma.join(tokens.map((t) => Prisma.sql`${t} <% p."title"`), ' AND ');
  return prisma.$transaction(async (tx) => {
    // SET LOCAL can't take a bind parameter; the value is a constant, never input.
    await tx.$executeRawUnsafe(`SET LOCAL pg_trgm.word_similarity_threshold = ${CLOSE_MATCH_THRESHOLD}`);
    const listings = await tx.$queryRaw<{ id: string }[]>`
      SELECT l."id" FROM "Listing" l
      WHERE l."status" = 'ACTIVE' AND (l."expiresAt" IS NULL OR l."expiresAt" > now()) AND ${listingWords}
      ORDER BY word_similarity(${q}, l."title") DESC, l."createdAt" DESC
      LIMIT ${limit}`;
    const products = await tx.$queryRaw<{ id: string }[]>`
      SELECT p."id" FROM "Product" p
      WHERE ${productWords}
      ORDER BY p."inStock" DESC, word_similarity(${q}, p."title") DESC, p."createdAt" DESC
      LIMIT ${limit}`;
    return { listingIds: listings.map((r) => r.id), productIds: products.map((r) => r.id) };
  });
}

/** Rows in the order of `ids` (findMany with `in` doesn't keep it). */
export function inOrder<T extends { id: string }>(rows: T[], ids: string[]): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is T => r !== undefined);
}
