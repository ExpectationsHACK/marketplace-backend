// Error tracking. Imported first by main.ts, before Nest loads. Does nothing
// unless SENTRY_DSN is set. What leaves the server is scrubbed: no cookies,
// no auth headers, no request bodies (sign-in codes, ID uploads), and phone
// numbers in messages are masked. Only the user id is attached.
import * as Sentry from '@sentry/nestjs';
import type { ErrorEvent } from '@sentry/nestjs';

const PHONE = /\+?\d[\d\s()-]{7,}\d/g;
const mask = (text: string) => text.replace(PHONE, (m) => `${m.slice(0, 4)}•••`);

export function scrub(event: ErrorEvent): ErrorEvent {
  if (event.request) {
    delete event.request.cookies;
    delete event.request.data;
    const headers = event.request.headers ?? {};
    for (const name of Object.keys(headers)) {
      if (/^(authorization|cookie|x-forwarded-for)$/i.test(name)) delete headers[name];
    }
    if (event.request.query_string) event.request.query_string = '[filtered]';
  }
  if (event.user) event.user = event.user.id ? { id: event.user.id } : {};
  if (event.message) event.message = mask(event.message);
  for (const ex of event.exception?.values ?? []) if (ex.value) ex.value = mask(ex.value);
  return event;
}

const dsn = process.env.SENTRY_DSN;
if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV,
    release: process.env.SENTRY_RELEASE || undefined,
    // Collect as little as the SDK allows; scrub() below is the second line.
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
    // Errors always; performance traces only if asked for (they cost quota).
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0),
    beforeSend: scrub,
  });
}
