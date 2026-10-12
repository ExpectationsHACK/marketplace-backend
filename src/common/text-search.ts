import type { Prisma } from '../generated/prisma/client.js';
import type { Category } from '../generated/prisma/enums.js';
import { CATEGORY_META } from './categories.js';

// Word search, shared by listing feeds, search, shops and saved-search alerts,
// so "iphone lagos" means the same thing everywhere.

export function tokenize(q?: string): string[] {
  return (q ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
}

/** Every word must appear somewhere: title, description, place, category label or seller name. */
export function listingTextWhere(tokens: string[]): Prisma.ListingWhereInput[] {
  return tokens.map((t) => {
    const cats = (Object.keys(CATEGORY_META) as Category[]).filter((c) => CATEGORY_META[c].label.toLowerCase().includes(t));
    return {
      OR: [
        { title: { contains: t } },
        { description: { contains: t } },
        { city: { contains: t } },
        { country: { contains: t } },
        { seller: { name: { contains: t } } },
        ...(cats.length ? [{ category: { in: cats } }] : []),
      ],
    };
  });
}
