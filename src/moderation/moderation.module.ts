import { Body, Controller, Get, Global, HttpCode, Injectable, Module, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser, RequireRoles, type AuthUser } from '../common/auth.js';
import { listingInclude, sellerSelect, toListing, toSeller, type ListingDto, type SellerSummary } from '../common/mappers.js';
import type { ModerationActionType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { invalidateCategoryCounts } from '../search/category-counts.js';
import { TrustService } from '../trust/trust.module.js';

export class ModerationNoteDto {
  /** Why, for the audit log (and, on a takedown, nowhere public). */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  note?: string;
}

export class ReportQueueQueryDto {
  @IsOptional()
  @IsIn(['OPEN', 'ACTIONED', 'DISMISSED'])
  status: 'OPEN' | 'ACTIONED' | 'DISMISSED' = 'OPEN';
}

export class AuditQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit: number = 50;
}

export interface ReportedListing {
  listing: ListingDto;
  reportCount: number;
  /** How many reports gave each reason, most first. */
  reasons: { reason: string; count: number }[];
  reports: { id: string; reason: string; details?: string; createdAt: string; reporter: SellerSummary }[];
  firstReportedAt: string;
}

export interface AuditEntry {
  id: string;
  action: ModerationActionType;
  targetType: string;
  targetId: string;
  /** What the target was, for reading the log without clicking through. */
  targetLabel?: string;
  note?: string;
  createdAt: string;
  actor: SellerSummary;
}

/**
 * Moderators' decisions, and the record of them. Every takedown, restore,
 * dismissal and verification decision goes through record(), so the audit
 * log is complete by construction.
 */
@Injectable()
export class ModerationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly trust: TrustService,
  ) {}

  record(actor: AuthUser, action: ModerationActionType, targetType: 'listing' | 'user', targetId: string, note?: string) {
    return this.prisma.moderationAction.create({ data: { actorId: actor.id, action, targetType, targetId, note } });
  }

  async reportQueue(status: ReportQueueQueryDto['status']): Promise<ReportedListing[]> {
    const reports = await this.prisma.report.findMany({
      where: { status },
      include: { reporter: { select: sellerSelect }, listing: { include: listingInclude } },
      orderBy: { createdAt: 'asc' },
    });
    const byListing = new Map<string, typeof reports>();
    for (const r of reports) byListing.set(r.listingId, [...(byListing.get(r.listingId) ?? []), r]);
    return [...byListing.values()]
      .map((rs) => {
        const counts = new Map<string, number>();
        for (const r of rs) counts.set(r.reason, (counts.get(r.reason) ?? 0) + 1);
        return {
          listing: toListing(rs[0].listing),
          reportCount: rs.length,
          reasons: [...counts].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
          reports: rs.map((r) => ({
            id: r.id,
            reason: r.reason,
            details: r.details ?? undefined,
            createdAt: r.createdAt.toISOString(),
            reporter: toSeller(r.reporter),
          })),
          firstReportedAt: rs[0].createdAt.toISOString(),
        };
      })
      // Most-reported first; among equals, whoever has waited longest.
      .sort((a, b) => b.reportCount - a.reportCount || a.firstReportedAt.localeCompare(b.firstReportedAt));
  }

  private async listingOrThrow(id: string) {
    const row = await this.prisma.listing.findUnique({ where: { id }, select: { id: true, sellerId: true } });
    if (!row) throw new NotFoundException('Listing not found');
    return row;
  }

  /** Takes a listing down; its open reports count as acted on. The seller can't relist it. */
  async takedown(actor: AuthUser, id: string, note?: string): Promise<ListingDto> {
    const { sellerId } = await this.listingOrThrow(id);
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.listing.update({ where: { id }, data: { status: 'REMOVED', takenDownAt: now } }),
      this.prisma.report.updateMany({ where: { listingId: id, status: 'OPEN' }, data: { status: 'ACTIONED', resolvedAt: now } }),
    ]);
    invalidateCategoryCounts();
    await this.record(actor, 'TAKEDOWN', 'listing', id, note);
    await this.trust.refresh(sellerId);
    return toListing(await this.prisma.listing.findUniqueOrThrow({ where: { id }, include: listingInclude }));
  }

  /** Puts a taken-down listing back, and gives the seller back the trust it cost. */
  async restore(actor: AuthUser, id: string, note?: string): Promise<ListingDto> {
    const { sellerId } = await this.listingOrThrow(id);
    await this.prisma.listing.update({ where: { id }, data: { status: 'ACTIVE', takenDownAt: null } });
    invalidateCategoryCounts();
    await this.record(actor, 'RESTORE', 'listing', id, note);
    await this.trust.refresh(sellerId);
    return toListing(await this.prisma.listing.findUniqueOrThrow({ where: { id }, include: listingInclude }));
  }

  async dismissReports(actor: AuthUser, listingId: string, note?: string) {
    await this.listingOrThrow(listingId);
    const { count } = await this.prisma.report.updateMany({
      where: { listingId, status: 'OPEN' },
      data: { status: 'DISMISSED', resolvedAt: new Date() },
    });
    if (!count) throw new NotFoundException('No open reports for this listing');
    await this.record(actor, 'DISMISS_REPORTS', 'listing', listingId, note);
    return { listingId, dismissed: count };
  }

  async takenDown(): Promise<ListingDto[]> {
    const rows = await this.prisma.listing.findMany({
      where: { takenDownAt: { not: null } },
      include: listingInclude,
      orderBy: { takenDownAt: 'desc' },
    });
    return rows.map(toListing);
  }

  /** Newest first. With `about`, only decisions about that person or their listings. */
  async audit(limit: number, about?: { userId: string; listingIds: string[] }): Promise<AuditEntry[]> {
    const rows = await this.prisma.moderationAction.findMany({
      where: about
        ? {
            OR: [
              { targetType: 'user', targetId: about.userId },
              { targetType: 'listing', targetId: { in: about.listingIds } },
            ],
          }
        : undefined,
      include: { actor: { select: sellerSelect } },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    const ids = (type: string) => rows.filter((r) => r.targetType === type).map((r) => r.targetId);
    const [listings, users] = await Promise.all([
      this.prisma.listing.findMany({ where: { id: { in: ids('listing') } }, select: { id: true, title: true } }),
      this.prisma.user.findMany({ where: { id: { in: ids('user') } }, select: { id: true, name: true } }),
    ]);
    const labels = new Map<string, string>([...listings.map((l) => [l.id, l.title] as const), ...users.map((u) => [u.id, u.name] as const)]);
    return rows.map((r) => ({
      id: r.id,
      action: r.action,
      targetType: r.targetType,
      targetId: r.targetId,
      targetLabel: labels.get(r.targetId),
      note: r.note ?? undefined,
      createdAt: r.createdAt.toISOString(),
      actor: toSeller(r.actor),
    }));
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@RequireRoles('ADMIN', 'MODERATOR')
@Controller('admin')
export class AdminModerationController {
  constructor(private readonly moderation: ModerationService) {}

  /** Reported listings, grouped, most-reported first. */
  @Get('reports')
  reports(@Query() q: ReportQueueQueryDto) {
    return this.moderation.reportQueue(q.status);
  }

  @Post('reports/:listingId/dismiss')
  @HttpCode(200)
  dismiss(@CurrentUser() actor: AuthUser, @Param('listingId') listingId: string, @Body() dto: ModerationNoteDto) {
    return this.moderation.dismissReports(actor, listingId, dto.note);
  }

  @Get('listings/taken-down')
  takenDown() {
    return this.moderation.takenDown();
  }

  @Post('listings/:id/takedown')
  @HttpCode(200)
  takedown(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() dto: ModerationNoteDto) {
    return this.moderation.takedown(actor, id, dto.note);
  }

  @Post('listings/:id/restore')
  @HttpCode(200)
  restore(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() dto: ModerationNoteDto) {
    return this.moderation.restore(actor, id, dto.note);
  }

  /** Every moderator decision, newest first. */
  @Get('audit')
  audit(@Query() q: AuditQueryDto) {
    return this.moderation.audit(q.limit);
  }
}

@Global()
@Module({
  controllers: [AdminModerationController],
  providers: [ModerationService],
  exports: [ModerationService],
})
export class ModerationModule {}
