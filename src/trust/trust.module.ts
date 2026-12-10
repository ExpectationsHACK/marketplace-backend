import { Global, Injectable, Logger, Module, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { requestLocale } from '../common/request-locale.js';
import { computeTrust, recomputeAllTrust, recomputeTrust } from './trust.js';

const DAILY_MS = 24 * 60 * 60 * 1000;

/**
 * Keeps stored trust (User.trustScore, User.responseTime, Storefront.responseRate)
 * in step with what happened. Services call refresh() after anything that moves
 * it (a message, a review, a verification decision, a takedown); a daily sweep
 * catches the slow factor, account age.
 */
@Injectable()
export class TrustService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Trust');
  private timer?: ReturnType<typeof setInterval>;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.sweep(), DAILY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Best effort: a failed recompute must never fail the action that triggered it. */
  async refresh(...userIds: string[]) {
    try {
      await recomputeTrust(this.prisma, userIds);
    } catch (error) {
      this.logger.error(`Trust recompute failed for ${userIds.join(', ')}`, error as Error);
    }
  }

  /** The breakdown, worded for the person reading it. */
  explain(userId: string) {
    return computeTrust(this.prisma, userId, new Date(), requestLocale());
  }

  async sweep() {
    const n = await recomputeAllTrust(this.prisma);
    this.logger.log(`Recomputed trust for ${n} people`);
  }
}

@Global()
@Module({ providers: [TrustService], exports: [TrustService] })
export class TrustModule {}
