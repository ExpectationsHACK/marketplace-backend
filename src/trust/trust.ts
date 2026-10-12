import type { PrismaClient } from '../generated/prisma/client.js';

// How Sokoni scores trust. Every point comes from something that happened on
// the platform, never from what a person wrote about themselves, and the
// breakdown is public (GET /users/:id → trustFactors) so a buyer can see why.

export interface TrustInputs {
  phoneVerified: boolean;
  idVerified: boolean;
  accountAgeDays: number;
  reviewCount: number;
  averageRating: number;
  /** Share of buyers' messages answered within a day, or null with too few to judge. */
  replyRate: number | null;
  /** Listings Sokoni's trust team took down. */
  takedowns: number;
}

export interface TrustFactor {
  label: string;
  points: number;
}

export const TRUST_BASE = 40;
/** Fewer prompts than this and reply speed isn't judged at all. */
export const MIN_REPLY_SAMPLES = 3;
const REPLY_WINDOW_DAYS = 180;
const DAY_MS = 86_400_000;

export function scoreTrust(i: TrustInputs): { score: number; factors: TrustFactor[] } {
  const factors: TrustFactor[] = [{ label: 'Starting point for every account', points: TRUST_BASE }];
  if (i.phoneVerified) factors.push({ label: 'Phone number confirmed', points: 10 });
  if (i.idVerified) factors.push({ label: 'ID checked by Sokoni', points: 20 });

  const months = Math.floor(i.accountAgeDays / 30);
  const agePoints = Math.min(10, Math.floor(i.accountAgeDays / 36));
  if (agePoints > 0) factors.push({ label: months >= 12 ? 'On Sokoni for over a year' : `On Sokoni for ${months} months`, points: agePoints });

  if (i.reviewCount > 0) {
    // ±10 at the extremes, scaled down until there are 10 reviews to go on.
    const points = Math.round((i.averageRating - 3) * 5 * (Math.min(i.reviewCount, 10) / 10));
    factors.push({ label: `${i.averageRating.toFixed(1)}★ from ${i.reviewCount} ${i.reviewCount === 1 ? 'review' : 'reviews'}`, points });
  }

  if (i.replyRate !== null) {
    const points = Math.round(i.replyRate * 10);
    factors.push({ label: `Answers ${Math.round(i.replyRate * 100)}% of messages within a day`, points });
  }

  if (i.takedowns > 0) {
    factors.push({ label: `${i.takedowns} ${i.takedowns === 1 ? 'listing' : 'listings'} taken down by Sokoni`, points: -Math.min(30, i.takedowns * 10) });
  }

  const score = Math.max(0, Math.min(100, factors.reduce((sum, f) => sum + f.points, 0)));
  return { score, factors };
}

/** "usually replies within an hour", from the median of actual replies. */
export function responseTimeLabel(medianMinutes: number): string {
  if (medianMinutes <= 60) return 'usually replies within an hour';
  if (medianMinutes <= 6 * 60) return 'usually replies within a few hours';
  if (medianMinutes <= 24 * 60) return 'usually replies within a day';
  return 'usually takes more than a day to reply';
}

/**
 * Reply behaviour from real chats: each run of messages from the other person
 * is a prompt; the delay to this person's next message is the reply time.
 */
export function replyStats(
  userId: string,
  threads: { senderId: string; createdAt: Date }[][],
  now = new Date(),
): { replyRate: number | null; medianMinutes: number | null } {
  const since = now.getTime() - REPLY_WINDOW_DAYS * DAY_MS;
  let prompts = 0;
  let answeredInDay = 0;
  const delays: number[] = [];
  for (const messages of threads) {
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      const startsTheirTurn = m.senderId !== userId && (i === 0 || messages[i - 1].senderId === userId);
      if (!startsTheirTurn || m.createdAt.getTime() < since) continue;
      prompts++;
      const reply = messages.slice(i + 1).find((r) => r.senderId === userId);
      if (!reply) continue;
      const minutes = (reply.createdAt.getTime() - m.createdAt.getTime()) / 60_000;
      delays.push(minutes);
      if (minutes <= 24 * 60) answeredInDay++;
    }
  }
  delays.sort((a, b) => a - b);
  return {
    replyRate: prompts >= MIN_REPLY_SAMPLES ? answeredInDay / prompts : null,
    medianMinutes: delays.length >= MIN_REPLY_SAMPLES ? delays[Math.floor(delays.length / 2)] : null,
  };
}

/** Everything trust is made of, for one person, read from the database. */
export async function computeTrust(prisma: PrismaClient, userId: string, now = new Date()) {
  const [user, reviews, takedowns, threads] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { phoneVerified: true, verified: true, createdAt: true } }),
    prisma.review.aggregate({ where: { toUserId: userId }, _avg: { rating: true }, _count: true }),
    prisma.listing.count({ where: { sellerId: userId, takenDownAt: { not: null } } }),
    prisma.conversation.findMany({
      where: { participants: { some: { userId } } },
      select: { messages: { select: { senderId: true, createdAt: true }, orderBy: { createdAt: 'asc' } } },
    }),
  ]);
  const replies = replyStats(userId, threads.map((t) => t.messages), now);
  const { score, factors } = scoreTrust({
    phoneVerified: user.phoneVerified,
    idVerified: user.verified,
    accountAgeDays: Math.max(0, (now.getTime() - user.createdAt.getTime()) / DAY_MS),
    reviewCount: reviews._count,
    averageRating: reviews._avg.rating ?? 0,
    replyRate: replies.replyRate,
    takedowns,
  });
  return {
    score,
    factors,
    responseTime: replies.medianMinutes === null ? null : responseTimeLabel(replies.medianMinutes),
    responseRate: replies.replyRate === null ? null : Math.round(replies.replyRate * 100),
  };
}

/** Recomputes and stores trust for these people (their shop's response rate too). */
export async function recomputeTrust(prisma: PrismaClient, userIds: string[]): Promise<void> {
  for (const id of new Set(userIds)) {
    const t = await computeTrust(prisma, id);
    await prisma.user.update({ where: { id }, data: { trustScore: t.score, responseTime: t.responseTime } });
    await prisma.storefront.updateMany({ where: { ownerId: id }, data: { responseRate: t.responseRate } });
  }
}

export async function recomputeAllTrust(prisma: PrismaClient): Promise<number> {
  const ids = (await prisma.user.findMany({ select: { id: true } })).map((u) => u.id);
  await recomputeTrust(prisma, ids);
  return ids.length;
}
