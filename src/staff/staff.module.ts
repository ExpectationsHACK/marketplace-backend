import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser, RequireRoles, type AuthUser } from '../common/auth.js';
import { listingInclude, liveListingWhere, toListing, type ListingDto } from '../common/mappers.js';
import type { Role, VerificationStatus } from '../generated/prisma/enums.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ModerationService, type AuditEntry } from '../moderation/moderation.module.js';
import { hammingDistance } from '../uploads/images.js';

const ROLES = ['USER', 'MODERATOR', 'ADMIN'] as const;

export class StaffUsersQueryDto {
  /** Name or phone number (digits are enough). */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @IsOptional()
  @IsIn(ROLES)
  role?: Role;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 30;
}

export class ChangeRoleDto {
  @IsIn(ROLES)
  role: Role;

  /** Why, for the audit log. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export interface StaffUserView {
  id: string;
  name: string;
  phone: string;
  role: Role;
  verified: boolean;
  trustScore: number;
  liveListings: number;
  hasShop: boolean;
  createdAt: string;
}

/** One of a person's listings, as staff see it: with its reports and whether a moderator took it down. */
export interface StaffPersonListing {
  listing: ListingDto;
  openReports: number;
  takenDownAt?: string;
}

/** Everything the trust team needs to decide about one person, on one page. */
export interface StaffPersonView {
  id: string;
  name: string;
  avatarUrl?: string;
  /** Admins only: moderators work from the record, not the number. */
  phone?: string;
  phoneVerified: boolean;
  role: Role;
  verified: boolean;
  trustScore: number;
  responseTime?: string;
  locale: string;
  createdAt: string;
  /** They deleted their account: what's left is the row their chat partners see as "Deleted account". */
  deleted: boolean;
  verification: { status: VerificationStatus; submittedAt?: string; reviewedAt?: string; reviewNote?: string };
  shop?: { id: string; slug: string; name: string; isVerified: boolean };
  /** Newest first, every status, at most PERSON_LISTINGS. */
  listings: StaffPersonListing[];
  listingCounts: { live: number; sold: number; expired: number; takenDown: number; total: number };
  /** Reports on their listings, by outcome. */
  reportsAgainst: { open: number; actioned: number; dismissed: number };
  /** Reports they filed on other people's listings. */
  reportsFiled: number;
  /** How many people blocked them. */
  blockedBy: number;
  reviews: { count: number; average?: number };
  /** Staff decisions about them or their listings, newest first. */
  audit: AuditEntry[];
  /** For staff: decisions they made. */
  decisionsMade?: number;
}

export const PERSON_LISTINGS = 100;
const PERSON_AUDIT = 50;

export interface DuplicateGroup {
  /** SAME_PHOTO: listings share a photo (the same picture, give or take resizing). SAME_TITLE: one seller posted the same title more than once. */
  reason: 'SAME_PHOTO' | 'SAME_TITLE';
  /** All by one seller (reposting, usually spam) or by different sellers (often a copied photo: a common scam). */
  sameSeller: boolean;
  listings: ListingDto[];
}

const staffUserInclude = { storefront: { select: { id: true } }, _count: { select: { listings: { where: liveListingWhere() } } } } as const;

function toStaffUser(u: Prisma.UserGetPayload<{ include: typeof staffUserInclude }>): StaffUserView {
  return {
    id: u.id,
    name: u.name,
    phone: u.phone,
    role: u.role,
    verified: u.verified,
    trustScore: u.trustScore,
    liveListings: u._count.listings,
    hasShop: Boolean(u.storefront),
    createdAt: u.createdAt.toISOString(),
  };
}

/** Bits two photo hashes may differ by and still count as the same picture. */
export const SAME_PHOTO_DISTANCE = 4;
const MAX_GROUPS = 50;

const normalizeTitle = (title: string) => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Groups of listings that are probably the same thing posted twice. Photos are
 * compared by fingerprint (uploads/images.ts, differenceHash): each 64-bit hash
 * is split into four 16-bit bands, and only listings sharing a band are compared
 * bit by bit, so this stays fast on large catalogs.
 */
export function findDuplicates(
  listings: { id: string; sellerId: string; title: string; photos: string[] }[],
  hashOf: Map<string, string>,
): { reason: DuplicateGroup['reason']; ids: string[] }[] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)!)!);
      x = parent.get(x)!;
    }
    return x;
  };
  const reasons = new Map<string, Set<DuplicateGroup['reason']>>();
  const union = (a: string, b: string, reason: DuplicateGroup['reason']) => {
    const [ra, rb] = [find(a), find(b)];
    const r = new Set([...(reasons.get(ra) ?? []), ...(reasons.get(rb) ?? []), reason]);
    if (ra !== rb) parent.set(ra, rb);
    reasons.set(rb, r);
  };
  for (const l of listings) parent.set(l.id, l.id);

  // Same photo: band buckets, then the exact distance.
  const bands = new Map<string, { listingId: string; hash: string }[]>();
  for (const l of listings) {
    for (const photo of l.photos) {
      const hash = hashOf.get(photo);
      if (!hash) continue;
      for (let b = 0; b < 4; b++) {
        const key = `${b}:${hash.slice(b * 4, b * 4 + 4)}`;
        const bucket = bands.get(key) ?? [];
        for (const other of bucket) {
          if (other.listingId !== l.id && hammingDistance(other.hash, hash) <= SAME_PHOTO_DISTANCE) union(other.listingId, l.id, 'SAME_PHOTO');
        }
        bucket.push({ listingId: l.id, hash });
        bands.set(key, bucket);
      }
    }
  }
  // Same seller, same title.
  const byTitle = new Map<string, string>();
  for (const l of listings) {
    const key = `${l.sellerId}\u0000${normalizeTitle(l.title)}`;
    const seen = byTitle.get(key);
    if (seen) union(seen, l.id, 'SAME_TITLE');
    else byTitle.set(key, l.id);
  }

  const groups = new Map<string, string[]>();
  for (const l of listings) {
    const root = find(l.id);
    groups.set(root, [...(groups.get(root) ?? []), l.id]);
  }
  return [...groups.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([root, ids]) => ({ reason: reasons.get(root)?.has('SAME_PHOTO') ? ('SAME_PHOTO' as const) : ('SAME_TITLE' as const), ids }));
}

/** Admin tools: who is staff, and listings that look posted twice. */
@Injectable()
export class StaffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly moderation: ModerationService,
  ) {}

  async users(q: StaffUsersQueryDto): Promise<StaffUserView[]> {
    const text = q.q?.trim() ?? '';
    const digits = text.replace(/\D/g, '');
    const rows = await this.prisma.user.findMany({
      where: {
        deletedAt: null,
        ...(q.role ? { role: q.role } : {}),
        ...(text
          ? { OR: [{ name: { contains: text, mode: 'insensitive' as const } }, ...(digits.length >= 4 ? [{ phone: { contains: digits } }] : [])] }
          : {}),
      },
      // Staff first, then the newest people.
      orderBy: [{ role: 'desc' }, { createdAt: 'desc' }],
      take: q.limit,
      include: staffUserInclude,
    });
    return rows.map(toStaffUser);
  }

  /**
   * One person's record for the trust team: identity, verification, listings
   * and their reports, signals (blocks, reports filed, reviews), and every
   * staff decision about them. The phone number is for admins only.
   */
  async person(viewer: AuthUser, id: string): Promise<StaffPersonView> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: {
        storefront: { select: { id: true, slug: true, name: true, isVerified: true } },
        verification: { select: { status: true, submittedAt: true, reviewedAt: true, reviewNote: true } },
      },
    });
    if (!user) throw new NotFoundException('User not found');

    const now = new Date();
    const [rows, byStatus, live, expired, takenDown, reportRows, reportsFiled, blockedBy, reviews, decisionsMade, listingIds] = await Promise.all([
      this.prisma.listing.findMany({ where: { sellerId: id }, include: listingInclude, orderBy: { createdAt: 'desc' }, take: PERSON_LISTINGS }),
      this.prisma.listing.groupBy({ by: ['status'], where: { sellerId: id }, _count: { _all: true } }),
      this.prisma.listing.count({ where: { sellerId: id, ...liveListingWhere(now) } }),
      this.prisma.listing.count({ where: { sellerId: id, OR: [{ status: 'EXPIRED' }, { status: 'ACTIVE', expiresAt: { lte: now } }] } }),
      this.prisma.listing.count({ where: { sellerId: id, takenDownAt: { not: null } } }),
      this.prisma.report.groupBy({ by: ['status'], where: { listing: { sellerId: id } }, _count: { _all: true } }),
      this.prisma.report.count({ where: { reporterId: id } }),
      this.prisma.block.count({ where: { blockedId: id } }),
      this.prisma.review.aggregate({ where: { toUserId: id }, _count: { _all: true }, _avg: { rating: true } }),
      user.role === 'USER' ? Promise.resolve(undefined) : this.prisma.moderationAction.count({ where: { actorId: id } }),
      this.prisma.listing.findMany({ where: { sellerId: id }, select: { id: true } }),
    ]);
    const [openByListing, audit] = await Promise.all([
      rows.length
        ? this.prisma.report.groupBy({ by: ['listingId'], where: { listingId: { in: rows.map((r) => r.id) }, status: 'OPEN' }, _count: { _all: true } })
        : Promise.resolve([]),
      this.moderation.audit(PERSON_AUDIT, { userId: id, listingIds: listingIds.map((l) => l.id) }),
    ]);
    const open = new Map(openByListing.map((r) => [r.listingId, r._count._all]));
    const reportCount = (status: 'OPEN' | 'ACTIONED' | 'DISMISSED') => reportRows.find((r) => r.status === status)?._count._all ?? 0;
    const v = user.verification;

    return {
      id: user.id,
      name: user.name,
      avatarUrl: user.avatarUrl ?? undefined,
      phone: viewer.role === 'ADMIN' && !user.deletedAt ? user.phone : undefined,
      phoneVerified: user.phoneVerified,
      role: user.role,
      verified: user.verified,
      trustScore: user.trustScore,
      responseTime: user.responseTime ?? undefined,
      locale: user.locale,
      createdAt: user.createdAt.toISOString(),
      deleted: Boolean(user.deletedAt),
      verification: {
        status: v?.status ?? 'NOT_STARTED',
        submittedAt: v?.submittedAt?.toISOString(),
        reviewedAt: v?.reviewedAt?.toISOString(),
        reviewNote: v?.reviewNote ?? undefined,
      },
      shop: user.storefront ?? undefined,
      listings: rows.map((r) => ({ listing: toListing(r), openReports: open.get(r.id) ?? 0, takenDownAt: r.takenDownAt?.toISOString() })),
      listingCounts: {
        live,
        sold: byStatus.find((b) => b.status === 'SOLD')?._count._all ?? 0,
        expired,
        takenDown,
        total: byStatus.reduce((sum, b) => sum + b._count._all, 0),
      },
      reportsAgainst: { open: reportCount('OPEN'), actioned: reportCount('ACTIONED'), dismissed: reportCount('DISMISSED') },
      reportsFiled,
      blockedBy,
      reviews: { count: reviews._count._all, average: reviews._avg.rating === null ? undefined : Math.round(reviews._avg.rating * 10) / 10 },
      audit,
      decisionsMade,
    };
  }

  /**
   * Changes someone's role. Admins only, never their own (so nobody locks
   * themselves out by accident), and never the last admin. The guard re-reads
   * roles on every request, so it applies at once. Logged in the audit log.
   */
  async changeRole(actor: AuthUser, id: string, dto: ChangeRoleDto): Promise<StaffUserView> {
    if (id === actor.id) throw new ForbiddenException("You can't change your own role. Ask another admin.");
    const target = await this.prisma.user.findUnique({ where: { id }, select: { role: true, deletedAt: true } });
    if (!target || target.deletedAt) throw new NotFoundException('User not found');
    if (target.role === dto.role) throw new BadRequestException(`They're already ${dto.role.toLowerCase()}`);
    if (target.role === 'ADMIN' && (await this.prisma.user.count({ where: { role: 'ADMIN', deletedAt: null } })) <= 1) {
      throw new BadRequestException('Sokoni needs at least one admin');
    }
    const note = [`${target.role} → ${dto.role}`, dto.note?.trim()].filter(Boolean).join(': ');
    // Together or not at all: a role never changes without its audit entry.
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id }, data: { role: dto.role } }),
      this.moderation.record(actor, 'CHANGE_ROLE', 'user', id, note),
    ]);
    const row = await this.prisma.user.findUniqueOrThrow({ where: { id }, include: staffUserInclude });
    return toStaffUser(row);
  }

  /** Live listings that look like the same thing posted twice: copied photos first, then reposts. */
  async duplicates(): Promise<DuplicateGroup[]> {
    const rows = await this.prisma.listing.findMany({
      where: liveListingWhere(),
      select: { id: true, sellerId: true, title: true, images: { select: { url: true } } },
    });
    const photos = rows.flatMap((r) => r.images.map((i) => i.url));
    const prints = photos.length ? await this.prisma.photoFingerprint.findMany({ where: { path: { in: photos } } }) : [];
    const groups = findDuplicates(
      rows.map((r) => ({ id: r.id, sellerId: r.sellerId, title: r.title, photos: r.images.map((i) => i.url) })),
      new Map(prints.map((p) => [p.path, p.hash])),
    );
    const ids = groups.flatMap((g) => g.ids);
    const full = await this.prisma.listing.findMany({ where: { id: { in: ids } }, include: listingInclude, orderBy: { createdAt: 'asc' } });
    const byId = new Map(full.map((l) => [l.id, toListing(l)]));
    return groups
      .map((g) => {
        const listings = g.ids.map((id) => byId.get(id)).filter((l): l is ListingDto => Boolean(l));
        return { reason: g.reason, sameSeller: new Set(listings.map((l) => l.sellerId)).size === 1, listings };
      })
      .sort((a, b) => rank(a) - rank(b) || b.listings.length - a.listings.length)
      .slice(0, MAX_GROUPS);
  }
}

/** Copied photos across sellers (likely scams) first, then a seller's own repeated photos, then repeated titles. */
const rank = (g: DuplicateGroup) => (g.reason === 'SAME_PHOTO' ? (g.sameSeller ? 1 : 0) : 2);

@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin')
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  /** Find people by name or phone, or list everyone with a role. Admins only. */
  @Get('users')
  @RequireRoles('ADMIN')
  users(@Query() q: StaffUsersQueryDto) {
    return this.staff.users(q);
  }

  /** One person's record: listings, reports, signals and staff decisions. Moderators and admins; the phone number is for admins. */
  @Get('users/:id')
  @RequireRoles('ADMIN', 'MODERATOR')
  person(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.staff.person(user, id);
  }

  /** Make someone a member, moderator or admin. Admins only; logged. */
  @Patch('users/:id/role')
  @RequireRoles('ADMIN')
  changeRole(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ChangeRoleDto) {
    return this.staff.changeRole(user, id, dto);
  }

  /** Live listings that look posted twice (same photo, or one seller's repeated title). */
  @Get('duplicates')
  @RequireRoles('ADMIN', 'MODERATOR')
  duplicates() {
    return this.staff.duplicates();
  }
}

@Module({
  controllers: [StaffController],
  providers: [StaffService],
})
export class StaffModule {}
