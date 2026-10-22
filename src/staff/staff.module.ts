import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser, RequireRoles, type AuthUser } from '../common/auth.js';
import { listingInclude, liveListingWhere, toListing, type ListingDto } from '../common/mappers.js';
import type { Role } from '../generated/prisma/enums.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ModerationService } from '../moderation/moderation.module.js';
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
