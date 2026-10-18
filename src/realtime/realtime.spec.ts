import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MessageEvent } from '@nestjs/common';
import { MAX_STREAMS_PER_USER, RealtimeService } from './realtime.module.js';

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

  it('caps open streams per account, and frees a slot when a stream closes', () => {
    const realtime = new RealtimeService();
    const subs = Array.from({ length: MAX_STREAMS_PER_USER }, () => realtime.streamFor('a').subscribe());
    expect(realtime.canOpen('a')).toBe(false);
    expect(realtime.canOpen('b')).toBe(true);
    subs[0].unsubscribe();
    expect(realtime.canOpen('a')).toBe(true);
    subs.slice(1).forEach((s) => s.unsubscribe());
    expect(realtime.openStreams('a')).toBe(0);
  });

  it("ends one session's streams on sign-out, or all of an account's on sign-out-everywhere", () => {
    const realtime = new RealtimeService();
    const done: string[] = [];
    const open = (user: string, session: string) => realtime.streamFor(user, session).subscribe({ complete: () => done.push(`${user}/${session}`) });
    open('a', 'phone');
    open('a', 'laptop');
    open('b', 'phone');
    realtime.endStreams('a', 'phone');
    expect(done).toEqual(['a/phone']);
    realtime.endStreams('a');
    expect(done).toEqual(['a/phone', 'a/laptop']);
    expect(realtime.openStreams('a')).toBe(0);
    expect(realtime.openStreams('b')).toBe(1);
  });
});
