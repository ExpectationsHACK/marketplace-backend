import { Controller, Global, Injectable, Module, type MessageEvent, Sse } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Observable, Subject, defer, filter, finalize, interval, map, merge, takeUntil } from 'rxjs';
import { TooManyRequestsException } from '../common/errors.js';
import { CurrentUser, RequireAuth, type AuthUser } from '../common/auth.js';

/** What a signed-in client hears about. Only ids: the client refetches what changed, through the usual permission checks. */
export type LiveEvent =
  | { type: 'chat'; conversationId: string }
  | { type: 'notification' }
  | { type: 'ping' };

const HEARTBEAT_MS = 25_000;
/**
 * Open streams per account. Each holds a connection and a timer, so without a
 * cap one account could exhaust the server. Browsers allow about six
 * connections per site anyway; this leaves room for several devices. Tabs past
 * the cap fall back to polling.
 */
export const MAX_STREAMS_PER_USER = 10;

/**
 * Pushes "something changed" to the people it concerns, over server-sent
 * events. In-process: with more than one API instance, swap the Subject for
 * a shared bus (Postgres LISTEN/NOTIFY or Redis pub/sub); call sites stay.
 */
@Injectable()
export class RealtimeService {
  private readonly bus = new Subject<{ userId: string; event: LiveEvent }>();
  private readonly open = new Map<string, number>();
  /** Per account: each open stream's session, and the switch that ends it. */
  private readonly streams = new Map<string, Set<{ sessionId?: string; close: Subject<void> }>>();

  /** False once this account already has MAX_STREAMS_PER_USER streams open. */
  canOpen(userId: string): boolean {
    return this.openStreams(userId) < MAX_STREAMS_PER_USER;
  }

  openStreams(userId: string): number {
    return this.open.get(userId) ?? 0;
  }

  /** Fire and forget; nobody listening is fine. */
  notify(userIds: Iterable<string>, event: LiveEvent) {
    for (const userId of new Set(userIds)) this.bus.next({ userId, event });
  }

  /**
   * Ends open streams when sessions end: one session's, or (no sessionId) every
   * stream the account has. Signed-out devices stop hearing anything at once.
   */
  endStreams(userId: string, sessionId?: string) {
    for (const s of this.streams.get(userId) ?? []) if (sessionId === undefined || s.sessionId === sessionId) s.close.next();
  }

  streamFor(userId: string, sessionId?: string): Observable<MessageEvent> {
    const mine = this.bus.pipe(
      filter((e) => e.userId === userId),
      map((e) => e.event),
    );
    // The heartbeat keeps proxies from closing a quiet connection.
    const heartbeat = interval(HEARTBEAT_MS).pipe(map((): LiveEvent => ({ type: 'ping' })));
    // Counted while subscribed: the slot frees itself when the client goes away.
    return defer(() => {
      this.open.set(userId, this.openStreams(userId) + 1);
      const entry = { sessionId, close: new Subject<void>() };
      const mineSet = this.streams.get(userId) ?? new Set();
      mineSet.add(entry);
      this.streams.set(userId, mineSet);
      return merge(mine, heartbeat).pipe(
        map((event) => ({ type: event.type, data: event })),
        takeUntil(entry.close),
        finalize(() => {
          const left = this.openStreams(userId) - 1;
          if (left > 0) this.open.set(userId, left);
          else this.open.delete(userId);
          mineSet.delete(entry);
          if (mineSet.size === 0) this.streams.delete(userId);
        }),
      );
    });
  }
}

@ApiTags('me')
@ApiBearerAuth()
@RequireAuth()
@Controller('me')
export class RealtimeController {
  constructor(private readonly realtime: RealtimeService) {}

  /**
   * Server-sent events for the signed-in user: `chat` when a conversation of
   * theirs has news, `notification` when an alert lands, `ping` every 25s.
   */
  @Sse('events')
  @SkipThrottle()
  events(@CurrentUser() user: AuthUser): Observable<MessageEvent> {
    if (!this.realtime.canOpen(user.id)) throw new TooManyRequestsException('Too many live connections for this account. Close a tab or two.');
    return this.realtime.streamFor(user.id, user.sessionId);
  }
}

@Global()
@Module({ controllers: [RealtimeController], providers: [RealtimeService], exports: [RealtimeService] })
export class RealtimeModule {}
