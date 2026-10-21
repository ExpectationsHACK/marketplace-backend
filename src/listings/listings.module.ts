import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Category } from '../generated/prisma/enums.js';
import type { Prisma } from '../generated/prisma/client.js';
import { CurrentUser, RequireAuth, type AuthUser } from '../common/auth.js';
import { CURRENCIES } from '../common/categories.js';
import { IMAGE_URL_PATTERN, PageQueryDto, pageArgs } from '../common/dto.js';
import { isUniqueViolation } from '../common/errors.js';
import { listingInclude, liveListingWhere, toListing, type ListingDto, type Page } from '../common/mappers.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { listingTextWhere, tokenize } from '../common/text-search.js';
import { boundingBox, distanceKm, placeOf } from '../common/places.js';
import { invalidateCategoryCounts } from '../search/category-counts.js';

const NEAR_CAP = 500;
import { ModerationService } from '../moderation/moderation.module.js';
import { AlertsService } from '../alerts/alerts.module.js';

const LISTING_TTL_DAYS = 30;
const toBool = ({ value }: { value: unknown }) => (value === 'true' || value === true ? true : value === 'false' || value === false ? false : value);

// ------------------------------------------------------------------ DTOs

export class ListingQueryDto extends PageQueryDto {
  @IsOptional()
  @IsEnum(Category)
  category?: Category;

  /** Exact city, e.g. "Lagos". */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  city?: string;

  /** Words to match in title, description, location, category or seller name. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  /** Only listings from ID-verified sellers. */
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  verifiedOnly?: boolean;

  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  featured?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  sellerId?: string;

  /** Near me: the searcher's position (round it: a kilometre or so is plenty). Needs both. */
  @IsOptional()
  @Type(() => Number)
  @IsLatitude()
  lat?: number;

  @IsOptional()
  @Type(() => Number)
  @IsLongitude()
  lng?: number;

  /** How far from lat/lng, in km (default 25). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  radiusKm: number = 25;

  /** `distance` needs lat and lng. */
  @IsOptional()
  @IsIn(['newest', 'price-asc', 'price-desc', 'trust', 'distance'])
  sort: 'newest' | 'price-asc' | 'price-desc' | 'trust' | 'distance' = 'newest';
}

export class CreateListingDto {
  @IsEnum(Category)
  category: Category;

  @IsString()
  @Length(3, 80)
  title: string;

  @IsString()
  @Length(10, 4000)
  description: string;

  /** Whole currency units. Omit (or null) for "contact for price". */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2_000_000_000)
  price?: number | null;

  @IsIn(CURRENCIES)
  currency: (typeof CURRENCIES)[number];

  @IsString()
  @Length(2, 60)
  city: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  country?: string;

  @IsOptional()
  @IsLatitude()
  lat?: number;

  @IsOptional()
  @IsLongitude()
  lng?: number;

  /** Image URLs from POST /uploads, in display order (max 8). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @Matches(IMAGE_URL_PATTERN, { each: true, message: 'Each image must be a path returned by POST /uploads' })
  images?: string[];
}

export class UpdateListingDto {
  @IsOptional()
  @IsEnum(Category)
  category?: Category;

  @IsOptional()
  @IsString()
  @Length(3, 80)
  title?: string;

  @IsOptional()
  @IsString()
  @Length(10, 4000)
  description?: string;

  /** Send null to switch to "contact for price". */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2_000_000_000)
  price?: number | null;

  @IsOptional()
  @IsIn(CURRENCIES)
  currency?: (typeof CURRENCIES)[number];

  @IsOptional()
  @IsString()
  @Length(2, 60)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  country?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @Matches(IMAGE_URL_PATTERN, { each: true, message: 'Each image must be a path returned by POST /uploads' })
  images?: string[];

  /** ACTIVE to relist, SOLD to mark sold, REMOVED to take down. */
  @IsOptional()
  @IsIn(['ACTIVE', 'SOLD', 'REMOVED'])
  status?: 'ACTIVE' | 'SOLD' | 'REMOVED';
}

export class MarkSoldDto {
  /** Who bought it: someone who chatted with you about this listing (GET /listings/:id/buyers). Omit if it sold elsewhere. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  buyerId?: string;
}

export interface BuyerCandidate {
  id: string;
  name: string;
  avatarUrl?: string;
  verified: boolean;
  /** When you last exchanged messages about this listing. */
  lastMessageAt: string;
}

export class ReportListingDto {
  @IsIn(['scam', 'prohibited', 'wrong-category', 'duplicate', 'offensive', 'other'])
  reason: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  details?: string;
}

// ------------------------------------------------------------------ service

@Injectable()
export class ListingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly moderation: ModerationService,
    private readonly alerts: AlertsService,
  ) {}

  async list(q: ListingQueryDto): Promise<Page<ListingDto>> {
    const where: Prisma.ListingWhereInput = {
      AND: [
        liveListingWhere(),
        q.category ? { category: q.category } : {},
        q.city ? { city: q.city } : {},
        q.sellerId ? { sellerId: q.sellerId } : {},
        q.featured !== undefined ? { featured: q.featured } : {},
        q.verifiedOnly ? { seller: { verified: true } } : {},
        ...listingTextWhere(tokenize(q.q)),
      ],
    };
    const orderBy: Prisma.ListingOrderByWithRelationInput[] =
      q.sort === 'price-asc'
        ? [{ price: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }]
        : q.sort === 'price-desc'
          ? [{ price: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }]
          : q.sort === 'trust'
            ? [{ seller: { trustScore: 'desc' } }, { createdAt: 'desc' }]
            : [{ createdAt: 'desc' }];

    if ((q.lat === undefined) !== (q.lng === undefined)) throw new BadRequestException('Send both lat and lng');
    if (q.lat !== undefined && q.lng !== undefined) return this.near(q, where, orderBy, { lat: q.lat, lng: q.lng });
    if (q.sort === 'distance') throw new BadRequestException('Sorting by distance needs lat and lng');

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.listing.findMany({ where, orderBy, include: listingInclude, ...pageArgs(q) }),
      this.prisma.listing.count({ where }),
    ]);
    return { items: rows.map(toListing), total, page: q.page, limit: q.limit };
  }

  /**
   * Within radiusKm of a point. SQLite has no geo index, so a lat/lng box
   * narrows the candidates and the exact distance is worked out here; the
   * box also keeps this cheap enough to page in memory (at most NEAR_CAP rows).
   */
  private async near(
    q: ListingQueryDto,
    where: Prisma.ListingWhereInput,
    orderBy: Prisma.ListingOrderByWithRelationInput[],
    at: { lat: number; lng: number },
  ): Promise<Page<ListingDto>> {
    const box = boundingBox(at, q.radiusKm);
    const rows = await this.prisma.listing.findMany({
      where: { AND: [where, { lat: { gte: box.minLat, lte: box.maxLat } }, { lng: { gte: box.minLng, lte: box.maxLng } }] },
      orderBy,
      include: listingInclude,
      take: NEAR_CAP,
    });
    const within = rows
      .map((row) => ({ row, km: distanceKm(at, { lat: row.lat!, lng: row.lng! }) }))
      .filter((r) => r.km <= q.radiusKm);
    if (q.sort === 'distance') within.sort((a, b) => a.km - b.km);
    const { skip, take } = pageArgs(q);
    return {
      items: within.slice(skip, skip + take).map(({ row, km }) => ({ ...toListing(row), distanceKm: Math.round(km * 10) / 10 })),
      total: within.length,
      page: q.page,
      limit: q.limit,
    };
  }

  /** Taken-down listings are visible only to their seller (and moderators). */
  async get(id: string, viewer?: AuthUser): Promise<ListingDto> {
    const row = await this.prisma.listing.findUnique({ where: { id }, include: listingInclude });
    const privileged = viewer && (viewer.id === row?.sellerId || viewer.role !== 'USER');
    if (!row || (row.status === 'REMOVED' && !privileged)) throw new NotFoundException('Listing not found');
    return toListing(row);
  }

  async related(id: string) {
    const listing = await this.prisma.listing.findUnique({ where: { id }, select: { sellerId: true, category: true } });
    if (!listing) throw new NotFoundException('Listing not found');
    const [moreFromSeller, sameCategory] = await Promise.all([
      this.prisma.listing.findMany({
        where: { AND: [liveListingWhere(), { sellerId: listing.sellerId, id: { not: id } }] },
        include: listingInclude,
        orderBy: { createdAt: 'desc' },
        take: 8,
      }),
      this.prisma.listing.findMany({
        where: { AND: [liveListingWhere(), { category: listing.category, sellerId: { not: listing.sellerId } }] },
        include: listingInclude,
        orderBy: { createdAt: 'desc' },
        take: 8,
      }),
    ]);
    return { moreFromSeller: moreFromSeller.map(toListing), sameCategory: sameCategory.map(toListing) };
  }

  async create(user: AuthUser, dto: CreateListingDto): Promise<ListingDto> {
    const row = await this.prisma.listing.create({
      data: {
        sellerId: user.id,
        category: dto.category,
        title: dto.title.trim(),
        description: dto.description.trim(),
        price: dto.price ?? null,
        currency: dto.currency,
        city: dto.city.trim(),
        // A known city fills in coordinates (for "near me") and the country when they weren't sent.
        country: dto.country?.trim() || placeOf(dto.city)?.country || '',
        lat: dto.lat ?? placeOf(dto.city)?.lat,
        lng: dto.lng ?? placeOf(dto.city)?.lng,
        expiresAt: new Date(Date.now() + LISTING_TTL_DAYS * 86_400_000),
        images: { create: (dto.images ?? []).map((url, position) => ({ url, position })) },
      },
      include: listingInclude,
    });
    void this.alerts.listingWentLive(row.id);
    invalidateCategoryCounts();
    return toListing(row);
  }

  /**
   * The seller may change their own listing, unless a moderator took it down.
   * Moderators may only take listings down or put them back (status), never
   * rewrite what a seller said.
   */
  private async access(user: AuthUser, id: string): Promise<'seller' | 'moderator'> {
    const row = await this.prisma.listing.findUnique({ where: { id }, select: { sellerId: true, takenDownAt: true } });
    if (!row) throw new NotFoundException('Listing not found');
    if (row.sellerId === user.id) {
      if (row.takenDownAt) throw new ForbiddenException("Sokoni's trust team took this listing down, so it can't be changed or relisted");
      return 'seller';
    }
    if (user.role === 'USER') throw new ForbiddenException('Only the seller can change this listing');
    return 'moderator';
  }

  async update(user: AuthUser, id: string, dto: UpdateListingDto): Promise<ListingDto> {
    const role = await this.access(user, id);
    const { images, ...fields } = dto;
    if (role === 'moderator') {
      // DTO instances carry every declared field (undefined when not sent), so test values, not keys.
      if (Object.entries(dto).some(([k, v]) => k !== 'status' && v !== undefined) || (dto.status !== 'REMOVED' && dto.status !== 'ACTIVE')) {
        throw new ForbiddenException('Moderators can only take a listing down (REMOVED) or restore it (ACTIVE)');
      }
      // The same audited path as the moderation console.
      return dto.status === 'REMOVED' ? this.moderation.takedown(user, id) : this.moderation.restore(user, id);
    }
    const before = dto.price !== undefined ? (await this.prisma.listing.findUniqueOrThrow({ where: { id }, select: { price: true } })).price : null;
    const row = await this.prisma.listing.update({
      where: { id },
      data: {
        ...fields,
        title: fields.title?.trim(),
        description: fields.description?.trim(),
        city: fields.city?.trim(),
        // A new city moves the listing on the map too (or off it, for a city we don't know).
        ...(fields.city !== undefined ? { lat: placeOf(fields.city)?.lat ?? null, lng: placeOf(fields.city)?.lng ?? null } : {}),
        // undefined = not sent (keep the price); null = switch to contact for price.
        ...(dto.price !== undefined ? { price: dto.price } : {}),
        // Relisting a sold or removed item gives it a fresh 30 days, and the sale it had fell through.
        ...(dto.status === 'ACTIVE' ? { expiresAt: new Date(Date.now() + LISTING_TTL_DAYS * 86_400_000), soldToId: null, soldAt: null } : {}),
        ...(dto.status === 'SOLD' ? { soldAt: new Date() } : {}),
        ...(images ? { images: { deleteMany: {}, create: images.map((url, position) => ({ url, position })) } } : {}),
      },
      include: listingInclude,
    });
    if (dto.price !== undefined) void this.alerts.priceChanged(id, before, row.price);
    invalidateCategoryCounts();
    return toListing(row);
  }

  /** People who chatted with the seller about this listing: who it can be marked sold to. Seller only. */
  async buyers(user: AuthUser, id: string): Promise<BuyerCandidate[]> {
    if ((await this.access(user, id)) !== 'seller') throw new ForbiddenException('Only the seller can see this');
    const chats = await this.prisma.conversation.findMany({
      where: { listingId: id, participants: { some: { userId: user.id } } },
      orderBy: { lastMessageAt: 'desc' },
      select: { lastMessageAt: true, participants: { where: { userId: { not: user.id } }, select: { user: { select: { id: true, name: true, avatarUrl: true, verified: true } } } } },
    });
    const seen = new Set<string>();
    const out: BuyerCandidate[] = [];
    for (const c of chats) {
      for (const { user: u } of c.participants) {
        if (seen.has(u.id)) continue;
        seen.add(u.id);
        out.push({ id: u.id, name: u.name, ...(u.avatarUrl ? { avatarUrl: u.avatarUrl } : {}), verified: u.verified, lastMessageAt: c.lastMessageAt.toISOString() });
      }
    }
    return out;
  }

  /**
   * Mark sold, optionally to someone who chatted about it. That buyer is told,
   * and their review of the seller (now or already written) shows as a
   * verified purchase. Nothing about payment: the deal happened offline.
   */
  async markSold(user: AuthUser, id: string, dto: MarkSoldDto): Promise<ListingDto> {
    if ((await this.access(user, id)) !== 'seller') throw new ForbiddenException('Only the seller can mark this sold');
    if (dto.buyerId !== undefined && !(await this.buyers(user, id)).some((b) => b.id === dto.buyerId)) {
      throw new BadRequestException('Pick someone who chatted with you about this listing');
    }
    const [row] = await this.prisma.$transaction([
      this.prisma.listing.update({
        where: { id },
        data: { status: 'SOLD', soldAt: new Date(), soldToId: dto.buyerId ?? null },
        include: listingInclude,
      }),
      ...(dto.buyerId ? [this.prisma.review.updateMany({ where: { fromUserId: dto.buyerId, toUserId: user.id }, data: { verifiedPurchase: true } })] : []),
    ]);
    invalidateCategoryCounts();
    if (dto.buyerId) void this.alerts.soldTo(id);
    return toListing(row);
  }

  /** Live again for 30 days and back at the top of "Just listed". The seller's call only. */
  async renew(user: AuthUser, id: string): Promise<ListingDto> {
    if ((await this.access(user, id)) !== 'seller') throw new ForbiddenException('Only the seller can renew this listing');
    const now = new Date();
    const row = await this.prisma.listing.update({
      where: { id },
      data: { status: 'ACTIVE', createdAt: now, expiresAt: new Date(now.getTime() + LISTING_TTL_DAYS * 86_400_000) },
      include: listingInclude,
    });
    invalidateCategoryCounts();
    return toListing(row);
  }

  async report(user: AuthUser, id: string, dto: ReportListingDto) {
    const listing = await this.prisma.listing.findUnique({ where: { id }, select: { sellerId: true } });
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.sellerId === user.id) throw new BadRequestException("You can't report your own listing");
    try {
      await this.prisma.report.create({ data: { listingId: id, reporterId: user.id, reason: dto.reason, details: dto.details } });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('You already reported this listing');
      throw error;
    }
    return { reported: true };
  }
}

// ------------------------------------------------------------------ controller

@ApiTags('listings')
@Controller('listings')
export class ListingsController {
  constructor(private readonly listings: ListingsService) {}

  /** Live listings with filters, search words and sorting. */
  @Get()
  list(@Query() q: ListingQueryDto) {
    return this.listings.list(q);
  }

  @Get(':id')
  get(@Param('id') id: string, @CurrentUser() user?: AuthUser) {
    return this.listings.get(id, user);
  }

  /** "More from this seller" and "More in this category" shelves. */
  @Get(':id/related')
  related(@Param('id') id: string) {
    return this.listings.related(id);
  }

  @Post()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @RequireAuth()
  @ApiBearerAuth()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateListingDto) {
    return this.listings.create(user, dto);
  }

  @Patch(':id')
  @RequireAuth()
  @ApiBearerAuth()
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateListingDto) {
    return this.listings.update(user, id, dto);
  }

  /** People who chatted with you about this listing, to mark it sold to one of them. */
  @Get(':id/buyers')
  @RequireAuth()
  @ApiBearerAuth()
  buyers(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.listings.buyers(user, id);
  }

  /** Mark sold, optionally to a buyer you chatted with (their review becomes a verified purchase). */
  @Post(':id/sold')
  @HttpCode(200)
  @RequireAuth()
  @ApiBearerAuth()
  markSold(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: MarkSoldDto) {
    return this.listings.markSold(user, id, dto);
  }

  @Post(':id/renew')
  @HttpCode(200)
  @RequireAuth()
  @ApiBearerAuth()
  renew(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.listings.renew(user, id);
  }

  @Post(':id/reports')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequireAuth()
  @ApiBearerAuth()
  report(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ReportListingDto) {
    return this.listings.report(user, id, dto);
  }
}

@Module({
  controllers: [ListingsController],
  providers: [ListingsService],
  exports: [ListingsService],
})
export class ListingsModule {}
