import { describe, expect, it } from 'vitest';
import type { ErrorEvent } from '@sentry/nestjs';
import { scrub } from './instrument.js';

describe('error report scrubbing', () => {
  it('drops cookies, auth headers, bodies and query strings, keeps only the user id, and masks phone numbers', () => {
    const event = scrub({
      type: undefined,
      message: 'Text to +234 802 314 8890 failed',
      request: {
        cookies: { sokoni_session: 'tok' },
        data: '{"code":"123456"}',
        headers: { Authorization: 'Bearer x', Cookie: 'a=b', 'x-forwarded-for': '1.2.3.4', 'user-agent': 'UA' },
        query_string: 'phone=%2B234',
      },
      user: { id: 'u1', ip_address: '1.2.3.4', username: 'Amara' },
      exception: { values: [{ type: 'Error', value: 'No account for +2348023148890' }] },
    } as ErrorEvent);
    expect(event.request).toEqual({ headers: { 'user-agent': 'UA' }, query_string: '[filtered]' });
    expect(event.user).toEqual({ id: 'u1' });
    expect(event.message).toBe('Text to +234••• failed');
    expect(event.exception?.values?.[0].value).toBe('No account for +234•••');
  });
});
