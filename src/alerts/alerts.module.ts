import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Global,
  HttpCode,
  Injectable,
  Logger,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser, RequireAuth, type AuthUser } from '../common/auth.js';
import { liveListingWhere } from '../common/mappers.js';
import { listingTextWhere, tokenize } from '../common/text-search.js';
import { Category, type NotificationKind } from '../generated/prisma/enums.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.module.js';
import { PushService } from '../push/push.module.js';
import { categoryLabel, t } from '../common/i18n.js';

const MAX_SAVED_SEARCHES = 20;

export class SavedSearchDto {
  /** Words, as typed in search. At least one of q, category or city. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsEnum(Category)
  category?: Category;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  city?: string;
}

export class NotificationsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 30;
}

export class MarkReadDto {
  /** Specific notifications; leave out to mark everything read. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  ids?: string[];
}

export interface SavedSearchView {
  id: string;
  q: string;
  category?: Category;
  city?: string;
  /** "iphone in For Sale, Lagos": what the person will recognise. */
  label: string;
  createdAt: string;
}

export interface NotificationView {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  href: string;
  read: boolean;
  createdAt: string;
}

const money = (amount: number, currency: string) => `${currency} ${amount.toLocaleString('en-US')}`;

/** What the person will recognise: “iphone” in For Sale, Lagos. */
export function savedSearchLabel(s: { q: string; category?: Category | null; city?: string | null }, locale = 'en'): string {
  const what = s.q.trim() ? `“${s.q.trim()}”` : t(locale, 'newListings');
  const where = [s.category ? categoryLabel(locale, s.category) : null, s.city].filter(Boolean).join(', ');
  return where ? t(locale, 'labelIn', { what, where }) : what;
}

/** A notification for one person; title and body are written in their language. */
interface Outgoing {
  userId: string;
  kind: NotificationKind;
  href: string;
  text: (locale: string) => { title: string; body: string };
}

/**
 * Turns marketplace events into notifications: a new listing matching
 * someone's saved search, a price drop on something they saved. Called
 * fire-and-forget from listings, so an alert failure never fails a post.
 */
@Injectable()
export class AlertsService {
  private readonly logger = new Logger('Alerts');

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly push: PushService,
  ) {}

  /** Stores each notification in its reader's language, tells their open tabs, and pushes it to their devices. */
  async notify(items: Outgoing[]) {
    if (!items.length) return { count: 0 };
    const people = await this.prisma.user.findMany({ where: { id: { in: [...new Set(items.map((i) => i.userId))] } }, select: { id: true, locale: true } });
    const localeOf = new Map(people.map((p) => [p.id, p.locale]));
    const data = items
      .filter((i) => localeOf.has(i.userId))
      .map((i) => ({ userId: i.userId, kind: i.kind, href: i.href, ...i.text(localeOf.get(i.userId)!) }));
    const result = await this.prisma.notification.createMany({ data });
    this.realtime.notify(data.map((n) => n.userId), { type: 'notification' });
    const byUser = new Map(data.map((n) => [n.userId, n]));
    void this.push.send(byUser.keys(), (person) => {
      const n = byUser.get(person.id);
      return n ? { title: n.title, body: n.body, href: n.href, tag: `${n.kind}-${n.href}` } : null;
    });
    return result;
  }

  private searchWhere(s: { q: string; category: Category | null; city: string | null }): Prisma.ListingWhereInput[] {
    return [s.category ? { category: s.category } : {}, s.city ? { city: s.city } : {}, ...listingTextWhere(tokenize(s.q))];
  }

  /** A listing just went live: tell everyone whose saved search it matches (never its own seller). */
  async listingWentLive(listingId: string) {
    try {
      const listing = await this.prisma.listing.findUnique({ where: { id: listingId }, select: { sellerId: true, title: true, price: true, currency: true, city: true } });
      if (!listing) return;
      const searches = await this.prisma.savedSearch.findMany({ where: { userId: { not: listing.sellerId } } });
      const matched: typeof searches = [];
      // One indexed lookup per search; fine at today's scale (a queue and a search index would take this over).
      for (const s of searches) {
        const hit = await this.prisma.listing.count({ where: { AND: [{ id: listingId }, liveListingWhere(), ...this.searchWhere(s)] } });
        if (hit) matched.push(s);
      }
      const once = new Map(matched.map((s) => [s.userId, s]));
      await this.notify(
        [...once.values()].map((s) => ({
          userId: s.userId,
          kind: 'NEW_MATCH' as const,
          text: (locale: string) => ({
            title: t(locale, 'newFor', { label: savedSearchLabel(s, locale) }),
            body: `${listing.title}${listing.price !== null ? ` · ${money(listing.price, listing.currency)}` : ''} · ${listing.city}`,
          }),
          href: `/listing/${listingId}`,
        })),
      );
    } catch (error) {
      this.logger.error(`Saved-search alerts failed for ${listingId}`, error as Error);
    }
  }

  /** The seller lowered a price: tell everyone who saved it. */
  async priceChanged(listingId: string, before: number | null, after: number | null) {
    if (before === null || after === null || after >= before) return;
    try {
      const listing = await this.prisma.listing.findUnique({ where: { id: listingId }, select: { sellerId: true, title: true, currency: true } });
      if (!listing) return;
      const savers = await this.prisma.savedListing.findMany({ where: { listingId, userId: { not: listing.sellerId } }, select: { userId: true } });
      await this.notify(
        savers.map(({ userId }) => ({
          userId,
          kind: 'PRICE_DROP' as const,
          text: (locale: string) => ({
            title: t(locale, 'priceDropTitle', { title: listing.title }),
            body: t(locale, 'priceDropBody', { now: money(after, listing.currency), was: money(before, listing.currency) }),
          }),
          href: `/listing/${listingId}`,
        })),
      );
    } catch (error) {
      this.logger.error(`Price-drop alerts failed for ${listingId}`, error as Error);
    }
  }

  /** The seller marked a listing sold to this buyer: invite a (verified-purchase) review. */
  async soldTo(listingId: string) {
    try {
      const listing = await this.prisma.listing.findUnique({ where: { id: listingId }, select: { title: true, sellerId: true, soldToId: true, seller: { select: { name: true } } } });
      if (!listing?.soldToId) return;
      await this.notify([
        {
          userId: listing.soldToId,
          kind: 'SOLD_TO_YOU',
          href: `/profile/${listing.sellerId}?review=1`,
          text: (locale) => ({ title: t(locale, 'soldToYouTitle', { seller: listing.seller.name, title: listing.title }), body: t(locale, 'soldToYouBody') }),
        },
      ]);
    } catch (error) {
      this.logger.error(`Sold-to notification failed for ${listingId}`, error as Error);
    }
  }

  // ---- saved searches

  private view(s: { id: string; q: string; category: Category | null; city: string | null; createdAt: Date }): SavedSearchView {
    return {
      id: s.id,
      q: s.q,
      category: s.category ?? undefined,
      city: s.city ?? undefined,
      label: savedSearchLabel(s),
      createdAt: s.createdAt.toISOString(),
    };
  }

  async searches(user: AuthUser) {
    const rows = await this.prisma.savedSearch.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' } });
    return rows.map((s) => this.view(s));
  }

  async saveSearch(user: AuthUser, dto: SavedSearchDto): Promise<SavedSearchView> {
    const q = (dto.q ?? '').trim();
    const city = dto.city?.trim() || null;
    if (!q && !dto.category && !city) throw new BadRequestException('Add some words, a category or a city to save a search');
    const existing = await this.prisma.savedSearch.findFirst({ where: { userId: user.id, q, category: dto.category ?? null, city } });
    if (existing) return this.view(existing);
    if ((await this.prisma.savedSearch.count({ where: { userId: user.id } })) >= MAX_SAVED_SEARCHES) {
      throw new BadRequestException(`You can save up to ${MAX_SAVED_SEARCHES} searches. Remove one first.`);
    }
    return this.view(await this.prisma.savedSearch.create({ data: { userId: user.id, q, category: dto.category, city } }));
  }

  async removeSearch(user: AuthUser, id: string) {
    const { count } = await this.prisma.savedSearch.deleteMany({ where: { id, userId: user.id } });
    if (!count) throw new NotFoundException('Saved search not found');
  }

  // ---- notifications

  async notifications(user: AuthUser, limit: number): Promise<{ items: NotificationView[]; unread: number }> {
    const [rows, unread] = await Promise.all([
      this.prisma.notification.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' }, take: limit }),
      this.prisma.notification.count({ where: { userId: user.id, readAt: null } }),
    ]);
    return {
      items: rows.map((n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, href: n.href, read: n.readAt !== null, createdAt: n.createdAt.toISOString() })),
      unread,
    };
  }

  async unreadCount(user: AuthUser) {
    return { unread: await this.prisma.notification.count({ where: { userId: user.id, readAt: null } }) };
  }

  async markRead(user: AuthUser, ids?: string[]) {
    await this.prisma.notification.updateMany({
      where: { userId: user.id, readAt: null, ...(ids?.length ? { id: { in: ids } } : {}) },
      data: { readAt: new Date() },
    });
  }
}

@ApiTags('alerts')
@ApiBearerAuth()
@RequireAuth()
@Controller('me')
export class AlertsController {
  constructor(private readonly alerts: AlertsService) {}

  @Get('saved-searches')
  searches(@CurrentUser() user: AuthUser) {
    return this.alerts.searches(user);
  }

  /** Save a search; new listings that match it become notifications. Saving the same one twice returns it. */
  @Post('saved-searches')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  saveSearch(@CurrentUser() user: AuthUser, @Body() dto: SavedSearchDto) {
    return this.alerts.saveSearch(user, dto);
  }

  @Delete('saved-searches/:id')
  @HttpCode(204)
  removeSearch(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.alerts.removeSearch(user, id);
  }

  /** Newest first, with the unread count. */
  @Get('notifications')
  notifications(@CurrentUser() user: AuthUser, @Query() q: NotificationsQueryDto) {
    return this.alerts.notifications(user, q.limit);
  }

  /** Cheap enough to poll for a badge. */
  @Get('notifications/unread-count')
  unreadCount(@CurrentUser() user: AuthUser) {
    return this.alerts.unreadCount(user);
  }

  @Post('notifications/read')
  @HttpCode(204)
  markRead(@CurrentUser() user: AuthUser, @Body() dto: MarkReadDto) {
    return this.alerts.markRead(user, dto.ids);
  }
}

@Global()
@Module({
  controllers: [AlertsController],
  providers: [AlertsService],
  exports: [AlertsService],
})
export class AlertsModule {}
