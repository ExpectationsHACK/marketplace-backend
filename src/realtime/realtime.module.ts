import { Controller, Global, Injectable, Module, type MessageEvent, Sse } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Observable, Subject, filter, interval, map, merge } from 'rxjs';
import { CurrentUser, RequireAuth, type AuthUser } from '../common/auth.js';

/** What a signed-in client hears about. Only ids: the client refetches what changed, through the usual permission checks. */
export type LiveEvent =
  | { type: 'chat'; conversationId: string }
  | { type: 'notification' }
  | { type: 'ping' };

const HEARTBEAT_MS = 25_000;

/**
 * Pushes "something changed" to the people it concerns, over server-sent
 * events. In-process: with more than one API instance, swap the Subject for
 * a shared bus (Postgres LISTEN/NOTIFY or Redis pub/sub); call sites stay.
 */
@Injectable()
export class RealtimeService {
  private readonly bus = new Subject<{ userId: string; event: LiveEvent }>();

  /** Fire and forget; nobody listening is fine. */
  notify(userIds: Iterable<string>, event: LiveEvent) {
    for (const userId of new Set(userIds)) this.bus.next({ userId, event });
  }

  streamFor(userId: string): Observable<MessageEvent> {
    const mine = this.bus.pipe(
      filter((e) => e.userId === userId),
      map((e) => e.event),
    );
    // The heartbeat keeps proxies from closing a quiet connection.
    const heartbeat = interval(HEARTBEAT_MS).pipe(map((): LiveEvent => ({ type: 'ping' })));
    return merge(mine, heartbeat).pipe(map((event) => ({ type: event.type, data: event })));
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
    return this.realtime.streamFor(user.id);
  }
}

@Global()
@Module({ controllers: [RealtimeController], providers: [RealtimeService], exports: [RealtimeService] })
export class RealtimeModule {}
