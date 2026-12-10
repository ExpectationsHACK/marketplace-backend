import { type MiddlewareConsumer, Module, type NestModule, RequestMethod } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { SentryModule } from '@sentry/nestjs/setup';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { validateEnv, type Env } from './config/env.js';
import { AuthGuard } from './common/auth.js';
import { LocalizedExceptionFilter } from './common/localized-exception.filter.js';
import { LocaleMiddleware } from './common/request-locale.js';
import { PrismaModule } from './prisma/prisma.service.js';
import { AuthModule } from './auth/auth.module.js';
import { ListingsModule } from './listings/listings.module.js';
import { StorefrontsModule } from './storefronts/storefronts.module.js';
import { UsersModule } from './users/users.module.js';
import { SearchModule } from './search/search.module.js';
import { MeModule } from './me/me.module.js';
import { ConversationsModule } from './conversations/conversations.module.js';
import { VerificationModule } from './verification/verification.module.js';
import { UploadsModule } from './uploads/uploads.module.js';
import { TrustModule } from './trust/trust.module.js';
import { ModerationModule } from './moderation/moderation.module.js';
import { AlertsModule } from './alerts/alerts.module.js';
import { ShopStatsModule } from './storefronts/stats.module.js';
import { RealtimeModule } from './realtime/realtime.module.js';
import { SmsModule } from './sms/sms.module.js';
import { PushModule } from './push/push.module.js';
import { AccountModule } from './account/account.module.js';
import { StaffModule } from './staff/staff.module.js';

@Module({
  imports: [
    // Reports unexpected (5xx) errors to Sentry when SENTRY_DSN is set; a no-op otherwise.
    SentryModule.forRoot(),
    ConfigModule.forRoot({ isGlobal: true, cache: true, validate: validateEnv }),
    JwtModule.registerAsync({
      global: true,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        secret: config.get('JWT_SECRET', { infer: true }),
        signOptions: { expiresIn: config.get('JWT_EXPIRES_IN', { infer: true }) as `${number}m` },
      }),
    }),
    // Generous default; sign-in endpoints tighten it with @Throttle.
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: 60_000, limit: 120 }],
      // The e2e suite signs in several users per minute from one address.
      skipIf: () => process.env.NODE_ENV === 'test',
    }),
    PrismaModule,
    AuthModule,
    ListingsModule,
    StorefrontsModule,
    UsersModule,
    SearchModule,
    MeModule,
    ConversationsModule,
    VerificationModule,
    UploadsModule,
    TrustModule,
    ModerationModule,
    AlertsModule,
    ShopStatsModule,
    RealtimeModule,
    SmsModule,
    PushModule,
    AccountModule,
    StaffModule,
  ],
  providers: [
    // Errors in the reader's language, then Sentry's handling (reports 5xx, writes the response).
    { provide: APP_FILTER, useClass: LocalizedExceptionFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // Module middleware runs after the body parsers, so the locale scope reaches every handler.
    consumer.apply(LocaleMiddleware).forRoutes({ path: '{*path}', method: RequestMethod.ALL });
  }
}
