import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { IncomingHttpHeaders } from 'node:http';
import { LOCALES, type Locale } from './i18n.js';

// The language of the person this request is for, so text the API writes
// (error messages, trust factors, reply times) comes back in it. In order:
//   1. X-Sokoni-Locale: the language picked in the web app (its cookie), sent by its server;
//   2. the signed-in account's saved language (AuthGuard fills it in);
//   3. Accept-Language, the browser's own preference;
//   4. English.

export const LOCALE_HEADER = 'x-sokoni-locale';

interface LocaleState {
  locale: Locale;
  /** Set by an explicit X-Sokoni-Locale header: the account's saved language doesn't override it. */
  explicit: boolean;
}

const store = new AsyncLocalStorage<LocaleState>();

function supported(tag: string | undefined): Locale | null {
  const primary = (tag ?? '').trim().toLowerCase().split(/[-_]/)[0];
  return (LOCALES as readonly string[]).includes(primary) ? (primary as Locale) : null;
}

/** The best supported language in an Accept-Language header, honouring q-values. */
export function fromAcceptLanguage(header: string | undefined): Locale | null {
  if (!header) return null;
  const ranked = header
    .split(',')
    .map((part, index) => {
      const [tag, ...params] = part.split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      const weight = q ? Number(q.slice(2)) : 1;
      return { locale: supported(tag), weight: Number.isFinite(weight) ? weight : 0, index };
    })
    .filter((e): e is { locale: Locale; weight: number; index: number } => e.locale !== null && e.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.index - b.index);
  return ranked[0]?.locale ?? null;
}

/** The language a request asks for from its headers alone (before knowing who's signed in). */
export function localeFromHeaders(headers: IncomingHttpHeaders): LocaleState {
  const raw = headers[LOCALE_HEADER];
  const explicit = supported(Array.isArray(raw) ? raw[0] : raw);
  if (explicit) return { locale: explicit, explicit: true };
  return { locale: fromAcceptLanguage(headers['accept-language']) ?? 'en', explicit: false };
}

/** Opens the request's locale scope. Runs after the body parsers, so the scope reaches every handler. */
@Injectable()
export class LocaleMiddleware implements NestMiddleware {
  use(req: { headers: IncomingHttpHeaders }, _res: unknown, next: () => void) {
    store.run(localeFromHeaders(req.headers), next);
  }
}

/** The signed-in account's saved language, unless the request named one explicitly. */
export function useAccountLocale(locale: string | null | undefined) {
  const state = store.getStore();
  const chosen = supported(locale ?? undefined);
  if (state && !state.explicit && chosen) state.locale = chosen;
}

/** The current request's language; English outside a request (jobs, scripts, tests). */
export function requestLocale(fallbackHeaders?: IncomingHttpHeaders): Locale {
  return store.getStore()?.locale ?? (fallbackHeaders ? localeFromHeaders(fallbackHeaders).locale : 'en');
}

/** For tests: run `fn` as if inside a request in `locale`. */
export function withLocale<T>(locale: Locale, fn: () => T): T {
  return store.run({ locale, explicit: true }, fn);
}
