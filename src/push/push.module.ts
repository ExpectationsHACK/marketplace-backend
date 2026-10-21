import { BadRequestException, Body, Controller, Delete, Get, Global, HttpCode, Injectable, Logger, Module, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { IsString, Matches, MaxLength, ValidateNested } from 'class-validator';
import webpush from 'web-push';
import { CurrentUser, RequireAuth, type AuthUser } from '../common/auth.js';
import type { Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { t } from '../common/i18n.js';

/**
 * Push services we deliver to. A subscription's endpoint is a URL the browser
 * gives us, and the server POSTs to it: without this list, anyone could make
 * the API send requests to an address of their choosing (SSRF).
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];

export function isPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && !url.username && !url.password && (url.port === '' || url.port === '443') && PUSH_HOSTS.some((h) => h.test(url.hostname));
}

/** Devices one account can receive push on; the oldest goes when a new one subscribes. */
export const MAX_PUSH_DEVICES = 10;

export class PushKeysDto {
  /** Base64url P-256 public key from the browser. */
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{80,100}$/)
  p256dh: string;

  /** Base64url auth secret from the browser. */
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{16,32}$/)
  auth: string;
}

export class PushSubscriptionDto {
  @IsString()
  @MaxLength(1000)
  endpoint: string;

  @ValidateNested()
  @Type(() => PushKeysDto)
  keys: PushKeysDto;
}

export class PushEndpointDto {
  @IsString()
  @MaxLength(1000)
  endpoint: string;
}

/** What the service worker shows. `href` is a path in the web app; `tag` collapses repeats (one per chat). */
export interface PushPayload {
  title: string;
  body: string;
  href: string;
  tag?: string;
}

/**
 * Web push to people's phones and computers while Sokoni is closed. Fire and
 * forget: a push that fails never fails the action that caused it. Push
 * services hold a message for up to a day; a gone subscription (404/410) is
 * deleted. Without VAPID keys, push is off and every call does nothing.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger('Push');
  private readonly enabled: boolean;
  private readonly publicKey: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<Env, true>,
  ) {
    this.publicKey = config.get('VAPID_PUBLIC_KEY', { infer: true });
    this.enabled = Boolean(this.publicKey) && config.get('NODE_ENV', { infer: true }) !== 'test';
    if (this.publicKey) webpush.setVapidDetails(config.get('VAPID_SUBJECT', { infer: true }), this.publicKey, config.get('VAPID_PRIVATE_KEY', { infer: true }));
  }

  config() {
    return { enabled: Boolean(this.publicKey), publicKey: this.publicKey || undefined };
  }

  async subscribe(user: AuthUser, dto: PushSubscriptionDto) {
    if (!this.publicKey) return { subscribed: false };
    if (!isPushEndpoint(dto.endpoint)) throw new BadRequestException('That push address isn’t one we can deliver to');
    // An endpoint belongs to one browser: if someone else signed in on it before, it's this person's now.
    await this.prisma.pushSubscription.upsert({
      where: { endpoint: dto.endpoint },
      create: { userId: user.id, endpoint: dto.endpoint, p256dh: dto.keys.p256dh, auth: dto.keys.auth, sessionId: user.sessionId },
      update: { userId: user.id, p256dh: dto.keys.p256dh, auth: dto.keys.auth, sessionId: user.sessionId, lastUsedAt: new Date() },
    });
    const extra = await this.prisma.pushSubscription.findMany({
      where: { userId: user.id },
      orderBy: { lastUsedAt: 'desc' },
      skip: MAX_PUSH_DEVICES,
      select: { id: true },
    });
    if (extra.length) await this.prisma.pushSubscription.deleteMany({ where: { id: { in: extra.map((e) => e.id) } } });
    return { subscribed: true };
  }

  async unsubscribe(user: AuthUser, endpoint: string) {
    await this.prisma.pushSubscription.deleteMany({ where: { userId: user.id, endpoint } });
  }

  /** Signing a device out (or everywhere) stops its notifications. */
  async forgetSession(userId: string, sessionId?: string) {
    await this.prisma.pushSubscription.deleteMany({ where: sessionId ? { userId, sessionId } : { userId } });
  }

  async test(user: AuthUser) {
    const me = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { locale: true } });
    const sent = await this.deliver([user.id], () => ({ title: t(me.locale, 'pushTestTitle'), body: t(me.locale, 'pushTestBody'), href: '/notifications', tag: 'test' }));
    return { devices: sent };
  }

  /**
   * Sends to every device of these people. `payload` is built per person, in
   * their language. Returns how many devices it reached. Never throws.
   */
  async send(userIds: Iterable<string>, payload: (person: { id: string; locale: string }) => PushPayload | null): Promise<number> {
    if (!this.enabled) return 0;
    try {
      return await this.deliver([...new Set(userIds)], payload);
    } catch (error) {
      this.logger.error('Push failed', error as Error);
      return 0;
    }
  }

  private async deliver(userIds: string[], payload: (person: { id: string; locale: string }) => PushPayload | null): Promise<number> {
    if (!this.publicKey || !userIds.length) return 0;
    const subs = await this.prisma.pushSubscription.findMany({
      where: { userId: { in: userIds } },
      include: { user: { select: { id: true, locale: true } } },
    });
    let delivered = 0;
    await Promise.all(
      subs.map(async (sub) => {
        const message = payload(sub.user);
        if (!message) return;
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            JSON.stringify({ ...message, body: message.body.slice(0, 180) }),
            { TTL: 24 * 60 * 60, urgency: 'high', timeout: 10_000 },
          );
          delivered++;
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) {
            await this.prisma.pushSubscription.deleteMany({ where: { id: sub.id } });
          } else {
            this.logger.warn(`Push to a device failed (${status ?? (error as Error).message})`);
          }
        }
      }),
    );
    return delivered;
  }
}


@ApiTags('push')
@Controller()
export class PushController {
  constructor(private readonly push: PushService) {}

  /** Whether push is on, and the public key browsers subscribe with. */
  @Get('push/config')
  config() {
    return this.push.config();
  }

  /** Receive push on this device (the browser's PushSubscription). */
  @Post('me/push-subscriptions')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequireAuth()
  subscribe(@CurrentUser() user: AuthUser, @Body() dto: PushSubscriptionDto) {
    return this.push.subscribe(user, dto);
  }

  /** Stop push on this device. */
  @Delete('me/push-subscriptions')
  @HttpCode(204)
  @RequireAuth()
  async unsubscribe(@CurrentUser() user: AuthUser, @Body() dto: PushEndpointDto) {
    await this.push.unsubscribe(user, dto.endpoint);
  }

  /** Send a test notification to every device this person receives push on. */
  @Post('me/push-subscriptions/test')
  @HttpCode(200)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @RequireAuth()
  test(@CurrentUser() user: AuthUser) {
    return this.push.test(user);
  }
}

@Global()
@Module({
  controllers: [PushController],
  providers: [PushService],
  exports: [PushService],
})
export class PushModule {}
