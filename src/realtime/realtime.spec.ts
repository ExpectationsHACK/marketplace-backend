import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MessageEvent } from '@nestjs/common';
import { RealtimeService } from './realtime.module.js';

describe('RealtimeService', () => {
  afterEach(() => vi.useRealTimers());

  it('delivers an event only to the people it names, once each', () => {
    const realtime = new RealtimeService();
    const got: Record<string, MessageEvent[]> = { a: [], b: [], c: [] };
    const subs = Object.keys(got).map((id) => realtime.streamFor(id).subscribe((e) => got[id].push(e)));

    realtime.notify(['a', 'b', 'a'], { type: 'chat', conversationId: 'c1' });
    realtime.notify(['c'], { type: 'notification' });

    expect(got.a).toEqual([{ type: 'chat', data: { type: 'chat', conversationId: 'c1' } }]);
    expect(got.b).toHaveLength(1);
    expect(got.c).toEqual([{ type: 'notification', data: { type: 'notification' } }]);
    subs.forEach((s) => s.unsubscribe());
  });

  it('sends a heartbeat on a quiet stream', () => {
    vi.useFakeTimers();
    const got: MessageEvent[] = [];
    const sub = new RealtimeService().streamFor('a').subscribe((e) => got.push(e));
    vi.advanceTimersByTime(25_000);
    expect(got).toEqual([{ type: 'ping', data: { type: 'ping' } }]);
    sub.unsubscribe();
  });
});
