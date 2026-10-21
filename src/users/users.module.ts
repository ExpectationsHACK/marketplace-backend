import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser, RequireAuth, type AuthUser } from '../common/auth.js';
import { isUniqueViolation } from '../common/errors.js';
import {
  listingInclude,
  liveListingWhere,
  sellerSelect,
  storefrontInclude,
  toListing,
  sellerIdsAmong,
  toPublicUser,
  toSeller,
  toStorefront,
  type PublicUser,
  type SellerSummary,
} from '../common/mappers.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TrustService } from '../trust/trust.module.js';
import type { TrustFactor } from '../trust/trust.js';

export class CreateReviewDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating: number;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  comment?: string;
}

export class ReplyDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  body: string;
}

export interface ReviewDto {
  id: string;
  fromUserId: string;
  toUserId: string;
  rating: number;
  comment?: string;
  createdAt: string;
  from: SellerSummary;
  /** The reviewer bought from this seller: the seller marked a listing sold to them. */
  verifiedPurchase: boolean;
  /** The reviewed person's public answer. */
  reply?: { body: string; at: string };
}

/** Whether the signed-in person may review this one, and if not, why. */
export interface ReviewEligibility {
  canReview: boolean;
  reason?: 'SELF' | 'NO_CONVERSATION' | 'ALREADY_REVIEWED';
}

export interface ProfileDto extends PublicUser {
  rating: number;
  reviewCount: number;
  /** Why the trust score is what it is: every factor, with its points. They add up to trustScore (clamped 0–100). */
  trustFactors: TrustFactor[];
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly trust: TrustService,
  ) {}

  private async exists(id: string) {
    const found = await this.prisma.user.count({ where: { id, deletedAt: null } });
    if (!found) throw new NotFoundException('User not found');
  }

  async profile(id: string): Promise<ProfileDto> {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user || user.deletedAt) throw new NotFoundException('User not found');
    const [agg, sellers, trust] = await Promise.all([
      this.prisma.review.aggregate({ where: { toUserId: id }, _avg: { rating: true }, _count: true }),
      sellerIdsAmong(this.prisma, [id]),
      this.trust.explain(id),
    ]);
    return {
      ...toPublicUser(user, sellers.has(id)),
      rating: Math.round((agg._avg.rating ?? 0) * 10) / 10,
      reviewCount: agg._count,
      trustFactors: trust.factors,
    };
  }

  async listings(id: string) {
    await this.exists(id);
    const rows = await this.prisma.listing.findMany({
      where: { AND: [liveListingWhere(), { sellerId: id }] },
      include: listingInclude,
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toListing);
  }

  async storefront(id: string) {
    const row = await this.prisma.storefront.findUnique({ where: { ownerId: id }, include: storefrontInclude });
    if (!row) throw new NotFoundException('This person has no shop');
    return toStorefront(row);
  }

  async reviews(id: string): Promise<ReviewDto[]> {
    await this.exists(id);
    const rows = await this.prisma.review.findMany({
      where: { toUserId: id },
      include: { from: { select: sellerSelect } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => ({
      id: r.id,
      fromUserId: r.fromUserId,
      toUserId: r.toUserId,
      rating: r.rating,
      comment: r.comment ?? undefined,
      createdAt: r.createdAt.toISOString(),
      from: toSeller(r.from),
      verifiedPurchase: r.verifiedPurchase,
      reply: r.reply && r.repliedAt ? { body: r.reply, at: r.repliedAt.toISOString() } : undefined,
    }));
  }

  /**
   * A review needs a real exchange: a chat where both people wrote. That keeps
   * strangers from rating someone they never dealt with, for better or worse.
   */
  private async dealtWith(a: string, b: string): Promise<boolean> {
    const shared = await this.prisma.conversation.findMany({
      where: { AND: [{ participants: { some: { userId: a } } }, { participants: { some: { userId: b } } }] },
      select: { messages: { select: { senderId: true }, distinct: ['senderId'] } },
    });
    return shared.some((c) => c.messages.some((m) => m.senderId === a) && c.messages.some((m) => m.senderId === b));
  }

  async eligibility(author: AuthUser, toUserId: string): Promise<ReviewEligibility> {
    if (author.id === toUserId) return { canReview: false, reason: 'SELF' };
    await this.exists(toUserId);
    const existing = await this.prisma.review.count({ where: { fromUserId: author.id, toUserId } });
    if (existing) return { canReview: false, reason: 'ALREADY_REVIEWED' };
    if (!(await this.dealtWith(author.id, toUserId))) return { canReview: false, reason: 'NO_CONVERSATION' };
    return { canReview: true };
  }

  /** The reviewed person answers a review on their profile, publicly. Replying again replaces it. */
  async reply(user: AuthUser, reviewId: string, dto: ReplyDto): Promise<ReviewDto> {
    const review = await this.prisma.review.findUnique({ where: { id: reviewId }, select: { toUserId: true } });
    if (!review) throw new NotFoundException('Review not found');
    if (review.toUserId !== user.id) throw new ForbiddenException('Only the person reviewed can reply');
    await this.prisma.review.update({ where: { id: reviewId }, data: { reply: dto.body.trim(), repliedAt: new Date() } });
    return (await this.reviews(user.id)).find((r) => r.id === reviewId)!;
  }

  async review(author: AuthUser, toUserId: string, dto: CreateReviewDto) {
    if (author.id === toUserId) throw new BadRequestException("You can't review yourself");
    await this.exists(toUserId);
    if (!(await this.dealtWith(author.id, toUserId))) {
      throw new ForbiddenException("You can review someone once you've chatted with them about a deal");
    }
    try {
      await this.prisma.review.create({
        data: {
          fromUserId: author.id,
          toUserId,
          rating: dto.rating,
          comment: dto.comment?.trim(),
          // Only the seller can make this true, by marking a listing sold to the reviewer.
          verifiedPurchase: (await this.prisma.listing.count({ where: { sellerId: toUserId, soldToId: author.id } })) > 0,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('You have already reviewed this seller');
      throw error;
    }
    await this.trust.refresh(toUserId);
    return (await this.reviews(toUserId)).find((r) => r.fromUserId === author.id)!;
  }
}

@ApiTags('users')
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  /** Public profile with rating summary. */
  @Get(':id')
  profile(@Param('id') id: string) {
    return this.users.profile(id);
  }

  /** The person's live listings. */
  @Get(':id/listings')
  listings(@Param('id') id: string) {
    return this.users.listings(id);
  }

  @Get(':id/storefront')
  storefront(@Param('id') id: string) {
    return this.users.storefront(id);
  }

  @Get(':id/reviews')
  reviews(@Param('id') id: string) {
    return this.users.reviews(id);
  }

  /** Leave a review. One per reviewer per seller. */
  @Post(':id/reviews')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequireAuth()
  @ApiBearerAuth()
  review(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CreateReviewDto) {
    return this.users.review(user, id, dto);
  }

  /** Can I review this person? (Only after a chat where you both wrote, and only once.) */
  @Get(':id/review-eligibility')
  @RequireAuth()
  @ApiBearerAuth()
  eligibility(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.users.eligibility(user, id);
  }
}

@ApiTags('users')
@Controller('reviews')
export class ReviewsController {
  constructor(private readonly users: UsersService) {}

  /** The reviewed person's public answer to a review. Sending it again replaces it. */
  @Put(':id/reply')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequireAuth()
  @ApiBearerAuth()
  reply(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ReplyDto) {
    return this.users.reply(user, id, dto);
  }
}

@Module({
  controllers: [UsersController, ReviewsController],
  providers: [UsersService],
})
export class UsersModule {}
