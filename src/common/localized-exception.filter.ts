import { Catch, HttpException, type ArgumentsHost } from '@nestjs/common';
import { SentryGlobalFilter } from '@sentry/nestjs/setup';
import type { IncomingHttpHeaders } from 'node:http';
import { translateError } from './error-messages.js';
import { requestLocale } from './request-locale.js';

/**
 * The app's one exception filter: puts people-facing error messages in the
 * reader's language (see request-locale.ts), then hands over to Sentry's filter,
 * which reports unexpected errors and writes the response as usual. The body's
 * shape doesn't change: `message` (a string, or one string per validation
 * problem), `error`, `statusCode` and any `code` stay where clients expect them.
 * Clients branch on `code`, never on the text.
 */
@Catch()
export class LocalizedExceptionFilter extends SentryGlobalFilter {
  override catch(exception: unknown, host: ArgumentsHost) {
    if (exception instanceof HttpException && host.getType() === 'http') {
      const headers = host.switchToHttp().getRequest<{ headers?: IncomingHttpHeaders }>().headers;
      const locale = requestLocale(headers);
      const body = exception.getResponse();
      if (locale !== 'en' && typeof body === 'string') {
        // A bare string (the rate limiter's): Nest would write { statusCode, message } from it.
        const status = exception.getStatus();
        return super.catch(new HttpException({ statusCode: status, message: translateError(body, locale) }, status), host);
      }
      if (locale !== 'en' && typeof body === 'object' && body !== null && 'message' in body) {
        const target = body as { message: unknown };
        if (typeof target.message === 'string') target.message = translateError(target.message, locale);
        else if (Array.isArray(target.message)) {
          target.message = target.message.map((m: unknown) => (typeof m === 'string' ? translateError(m, locale) : m));
        }
      }
    }
    return super.catch(exception, host);
  }
}
