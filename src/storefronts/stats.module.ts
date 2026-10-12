import { Body, Controller, ForbiddenException, Get, HttpCode, Injectable, Module, NotFoundException, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import type { Request } from 'express';
import { CurrentUser, RequireAuth, type AuthUser } from '../common/auth.js';
import { PrismaService } from '../prisma/prisma.service.js';

export class ShopEventDto {
  @IsIn(['VIEW', 'WHATSAPP_TAP'])
  kind: 'VIEW' | 'WHATSAPP_TAP';
}

export class ShopStatsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(7)
  @Max(90)
  days: number = 30;
}

export interface ShopStatsDto {
  /** One entry per day, oldest first, zero-filled. */
  days: { day: string; views: number; whatsappTaps: number }[];
  totals: { views: number; whatsappTaps: number };
  followers: number;
}

const utcDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Remembers who has already been counted today, so a visitor reloading the
 * page doesn't inflate the numbers. In memory and bounded: it forgets on
 * restart, which can only over-count a little, never lose a visit.
 */
class SeenToday {
  private readonly seen = new Set<string>();
  private day = utcDay(new Date());

  constructor(private readonly max = 50_000) {}

  firstTime(key: string): boolean {
    const today = utcDay(new Date());
    if (today !== this.day || this.seen.size >= this.max) {
      this.seen.clear();
      this.day = today;
    }
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    return true;
  }
}

@Injectable()
export class ShopStatsService {
  private readonly seen = new SeenToday();

  constructor(private readonly prisma: PrismaService) {}

  /** Counts a shop-page view or a WhatsApp tap. Never fails the caller for an unknown shop or a repeat. */
  async record(storefrontId: string, kind: ShopEventDto['kind'], visitor: string, user?: AuthUser): Promise<void> {
    const shop = await this.prisma.storefront.findUnique({ where: { id: storefrontId }, select: { ownerId: true } });
    if (!shop) throw new NotFoundException('Shop not found');
    if (user?.id === shop.ownerId) return;
    if (!this.seen.firstTime(`${storefrontId}:${kind}:${user?.id ?? visitor}`)) return;
    const field = kind === 'VIEW' ? 'views' : 'whatsappTaps';
    const day = utcDay(new Date());
    await this.prisma.shopDailyStat.upsert({
      where: { storefrontId_day: { storefrontId, day } },
      create: { storefrontId, day, [field]: 1 },
      update: { [field]: { increment: 1 } },
    });
  }

  async stats(user: AuthUser, storefrontId: string, q: ShopStatsQueryDto): Promise<ShopStatsDto> {
    const shop = await this.prisma.storefront.findUnique({ where: { id: storefrontId }, select: { ownerId: true, followersCount: true } });
    if (!shop) throw new NotFoundException('Shop not found');
    if (shop.ownerId !== user.id) throw new ForbiddenException('Only the shop owner can see its stats');

    const today = new Date();
    const keys = Array.from({ length: q.days }, (_, i) => utcDay(new Date(today.getTime() - (q.days - 1 - i) * 86_400_000)));
    const rows = await this.prisma.shopDailyStat.findMany({ where: { storefrontId, day: { gte: keys[0] } } });
    const byDay = new Map(rows.map((r) => [r.day, r]));
    const days = keys.map((day) => ({ day, views: byDay.get(day)?.views ?? 0, whatsappTaps: byDay.get(day)?.whatsappTaps ?? 0 }));
    return {
      days,
      totals: {
        views: days.reduce((n, d) => n + d.views, 0),
        whatsappTaps: days.reduce((n, d) => n + d.whatsappTaps, 0),
      },
      followers: shop.followersCount,
    };
  }
}

@ApiTags('storefronts')
@Controller('storefronts')
export class ShopStatsController {
  constructor(private readonly stats: ShopStatsService) {}

  /** The shop page counts a view on load and a tap on its WhatsApp buttons. Public; no response body. */
  @Post(':id/events')
  @HttpCode(204)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  record(@CurrentUser() user: AuthUser | undefined, @Param('id') id: string, @Body() dto: ShopEventDto, @Req() req: Request) {
    return this.stats.record(id, dto.kind, req.ip ?? 'unknown', user);
  }

  /** The owner's numbers for the last `days` days (7–90, default 30). */
  @Get(':id/stats')
  @RequireAuth()
  @ApiBearerAuth()
  get(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query() q: ShopStatsQueryDto) {
    return this.stats.stats(user, id, q);
  }
}

@Module({
  controllers: [ShopStatsController],
  providers: [ShopStatsService],
})
export class ShopStatsModule {}
