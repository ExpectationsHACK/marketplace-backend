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
        { title: { contains: t, mode: 'insensitive' } },
        { description: { contains: t, mode: 'insensitive' } },
        { city: { contains: t, mode: 'insensitive' } },
        { country: { contains: t, mode: 'insensitive' } },
        { seller: { name: { contains: t, mode: 'insensitive' } } },
        ...(cats.length ? [{ category: { in: cats } }] : []),
      ],
    };
  });
}

/** Every word must appear in a product's title, description or category, or its shop's name or city. */
export function productTextWhere(tokens: string[]): Prisma.ProductWhereInput[] {
  return tokens.map((t) => ({
    OR: [
      { title: { contains: t, mode: 'insensitive' } },
      { description: { contains: t, mode: 'insensitive' } },
      { category: { contains: t, mode: 'insensitive' } },
      { storefront: { name: { contains: t, mode: 'insensitive' } } },
      { storefront: { city: { contains: t, mode: 'insensitive' } } },
    ],
  }));
}
