# Sokoni API — working guide

The backend for Sokoni, a marketplace for African sellers. One seller identity runs both one-off classified ads and an always-on WhatsApp shop, and carries a trust score and ID verification. Buyers and sellers deal on WhatsApp or in the in-app chat; there is **no escrow and no in-app payment**.

- `PROJECT.md`: the whole project: what's built, decisions, open items (identical in both repos).
- `SYSTEM.md`: how the system fits together: modules, data model, security model, configuration, production checklist.
- `DESIGN.md`: the API's design rules: resource shapes, errors, auth, privacy.
- `API.md`: every endpoint with real examples (88 operations).
- This file: how to work in the code without breaking any of them.

The web app lives in `../Monorepo frontend` (Next.js). It's the only intended client, and its `src/lib/types.ts` mirrors this API's response shapes.

## Commands

```bash
npm run start:dev      # watch mode, http://localhost:4000/api (Swagger at /api/docs in development)
npm run build          # compile to dist/
npm test               # unit tests (src/**/*.spec.ts)
npm run test:e2e       # the whole API over HTTP against a fresh, seeded test.db
npm run lint           # oxlint, type-aware; must be clean
npx tsc --noEmit -p tsconfig.json
npm run db:generate    # regenerate the Prisma client (after schema changes and on fresh clones)
npm run db:seed        # wipe and reload the demo data (runs the seed with tsx; the prisma db seed wrapper can hang)
npm run db:reset       # drop, re-migrate, seed
npm run perf:db        # build perf.db: dev.db grown to 20k listings, 2k users, a 300-chat user (never touches dev.db)
npm run perf:bench     # time the busiest reads against an API on perf.db (port 4100; see SYSTEM.md, "Performance")
```

Before calling anything done: `npx tsc --noEmit -p tsconfig.json && npm run lint && npm test && npm run test:e2e && npm run build`. CI (`.github/workflows/ci.yml`) runs the same, plus `npm audit` on production dependencies.

Seeded accounts: Amara (`u1`, a seller with a shop) on `+234 802 314 8890`; the trust team admin (`staff1`) on `+234 800 000 0001`. In development (`SMS_PROVIDER=log`, `OTP_DEV_ECHO=true`) the code comes back as `devCode`.

## Stack

- **NestJS 12, ESM.** Imports need `.js` suffixes; `module`/`moduleResolution` are `nodenext`; TypeScript 6, target ES2023.
- **Prisma 7** with a driver adapter (`PrismaBetterSqlite3`) on SQLite. The client is generated into `src/generated/prisma`, which is gitignored.
- **Vitest 4** for unit and e2e tests (supertest), **oxlint** for lint.
- `class-validator` DTOs with a global `ValidationPipe({ whitelist, forbidNonWhitelisted, transform })`: an unknown field is a 400.
- `@nestjs/throttler` (in memory), `@nestjs/jwt` (HS256), `@nestjs/swagger` (the CLI plugin reads DTOs and doc comments).
- `sharp` (photo processing), `@aws-sdk/client-s3` (S3-compatible storage), `@sentry/nestjs` (error tracking).
- `deepmerge-ts` is pinned to 8 through `overrides` in `package.json` (a high-severity advisory in Prisma's config loader). Keep it until Prisma ships the fix itself.

## Layout

```
prisma/schema.prisma          data model; migrations in prisma/migrations; seed.ts + seed-data.json
src/instrument.ts             Sentry, loaded first by main.ts (does nothing without SENTRY_DSN); scrub()
src/main.ts                   configureApp(): trust proxy, /api prefix (except GET /uploads/:name), CORS, validation;
                              bootstrap(): Swagger (if SWAGGER_ENABLED), listen. The e2e tests call configureApp too.
src/app.module.ts             config, JWT, throttler, the global AuthGuard, SentryGlobalFilter, feature modules
src/config/env.ts             validateEnv(): every variable checked at boot, with every problem listed
src/common/                   auth (guard + decorators), mappers (response shapes, sellerIdsAmong), dto (paging,
                              IMAGE_URL_PATTERN), text-search, places (known cities, distance), categories, phone, errors
src/<feature>/<feature>.module.ts   one file per feature: DTOs, service, controller, module
src/auth/                     auth.module (sign-in, refresh, logout, sessions list), otp.service, sessions.service
src/uploads/                  file-store (FileStore), images (sharp), object-store (DiskStore, S3Store), uploads.module
src/sms/                      senders (log, Africa's Talking, Twilio), sms.module (SmsService, spend watch, /admin/sms)
test/app.e2e-spec.ts          end-to-end suite, including a "security" describe block
```

**Feature modules:**
- `auth`: phone + one-time code, sessions, refresh tokens.
- `listings`: browse, near me, post, edit, renew, report.
- `storefronts`: shops, products, bulk import, WhatsApp number change; `stats.module.ts` for shop stats.
- `users`: profiles and reviews.
- `search`: search and categories.
- `me`: profile, dashboard, library.
- `conversations`: chat, offers, blocks, scam signals.
- `verification`: ID checks and admin review.
- `uploads`: uploads and health.

**Global modules:**
- `trust`: computed trust scores.
- `moderation`: reports, takedowns, audit log.
- `alerts`: saved searches, notifications.
- `realtime`: server-sent events at `GET /me/events`.
- `sms`: texting and the spend watch.

## Rules you must not break

**Access and privacy**
1. **Public by default, private by rule.** Routes are public unless `@RequireAuth()` or `@RequireRoles()`.
   - A bad token is always a 401, even on a public route.
   - The guard re-reads the user on every request, in one query with the token version and whether the token's session is still live, so role changes, deletions, signed-out devices and "sign out everywhere" apply at once.
2. **Phone numbers.** A person's phone is public only if they sell (they run a shop or have a live listing).
   - Build users with `toPublicUser(row, showPhone)` and decide `showPhone` with `sellerIdsAmong()`.
   - Pass `true` only for sellers, for the person themselves (`toMe`), or for moderators. Never return a buyer's number.
3. **Owners change their own things.**
   - Shops and products: owner only, staff included.
   - Listings: the seller edits; moderators go through `ModerationService.takedown`/`restore`, which set or clear `takenDownAt` and write the audit log. While `takenDownAt` is set, the seller can't edit, relist or renew.
   - Check ownership in the service before any write.
   - A shop's WhatsApp number changes only after a one-time code to the new number (the owner's own sign-in number excepted).
4. **Files.**
   - Public uploads are photos only. `FileStore.savePublicImage` re-encodes them with sharp: upright, all metadata stripped, WebP at up to 1600px, plus `<id>-480.webp`. Anything that doesn't decode, or is over 40 megapixels, is a 415.
   - They're served by `PublicFilesController` (`GET /uploads/:name`, outside `/api`) with `nosniff` and `CSP: default-src 'none'; sandbox`, from disk or the bucket (`STORAGE_DRIVER`).
   - ID documents and selfies go through `FileStore.savePrivateDocument` (photos re-encoded, PDFs as sent) to private storage, and are only streamed to moderators.
   - Image fields accept only `IMAGE_URL_PATTERN` (an `/uploads/<uuid>.<jpg|png|webp>` path): never third-party URLs, never PDFs.
   - Always sniff bytes; never trust the client's content type or file name.
5. **Trust signals aren't self-declared.**
   - `trustScore`, `verified`, `isVerified`, `featured`, `plan`, `followers`, `responseRate` and `responseTime` are never writable by their owner. Don't add them to a DTO.
   - Trust is recomputed (`TrustService.refresh`) when its inputs change.
6. **Rate limits.**
   - Every write that costs us something or could be spammed gets a route `@Throttle` (see `API.md` conventions).
   - One-time codes are also capped per phone number (`OtpService`), because IP limits alone can be dodged.
   - Texts are counted daily and can be capped (`SMS_DAILY_CAP`).
7. **Secrets stay secret.**
   - With a real SMS provider, codes never reach the logs (`SmsService.delivers`).
   - Refresh tokens are stored only as SHA-256 hashes.
   - Error reports go through `scrub()`.

**Code**
8. **DTO instances carry every declared field.** At target ES2023, class fields are defined on every instance, set to `undefined` when not sent, so `'price' in dto` and `Object.keys(dto)` lie.
   - Test values instead: `dto.price !== undefined` means sent, and `null` means cleared.
   - This bug once wiped prices on "mark as sold".
9. **Shapes come from `common/mappers.ts`.** Optional fields are omitted, not `null`. Field names follow the web app's `src/lib/types.ts`; change both together, and `API.md`.
10. **Errors.** Throw Nest HTTP exceptions with a person-readable `message`; the web app shows 4xx messages verbatim, so write them for people.
    - Add a `code` only when the UI must branch on it (`NAME_REQUIRED`, `STOREFRONT_EXISTS`, `NO_STOREFRONT`, `WHATSAPP_NEEDS_CONFIRMATION`, `NO_CONFIRMATION_NEEDED`).
    - Catch unique violations with `isUniqueViolation()` and rethrow anything else.
11. **Chats keep `lastMessageId` in step.** Every write that creates a message sets the chat's `lastMessageAt` and `lastMessageId` in the same transaction (ids come from `newMessageId()`, so one batch can do both). Chat lists read `lastMessage`; never go back to `messages: { take: 1 }`, which reads every message.
12. **Category counts are cached** (`search/category-counts.ts`, 30 seconds). Any write that can change which listings are live calls `invalidateCategoryCounts()`.
13. **Tell people when something changed for them.** After a write that affects another person's chats or notifications, call `RealtimeService.notify(userIds, event)`: conversations do it in `announce()`, alerts in `notify()`. Events carry ids only; clients refetch.
14. **Expiry is computed** (`effectiveStatus`, `liveListingWhere`), never stored; public feeds always filter with `liveListingWhere()`.
15. **No invented claims.** Seed data is fictional, and must stay so. No user counts, prices or limits the product hasn't decided.

## Changing the schema

`prisma migrate dev` prompts, and fails in non-interactive shells. Generate the SQL into a temporary file first (an empty migration folder breaks the diff), then create the folder:

```bash
npx prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma --script > /tmp/migration.sql
mkdir prisma/migrations/<timestamp>_<name> && mv /tmp/migration.sql prisma/migrations/<timestamp>_<name>/
npx prisma migrate deploy && npm run db:generate
```

**Indexes:** check a new query's plan on `perf.db` (`EXPLAIN QUERY PLAN`) before and after adding one. An index without fresh statistics can make SQLite pick a much worse plan: end any migration that adds indexes with `ANALYZE;`.

Keep the schema portable to Postgres: no scalar lists, and keep `Int` prices within 32 bits (or move them to `BigInt`) before switching. `README.md`, "Moving to Postgres", has the steps.

## Testing

- **Unit tests** sit beside the code (`*.spec.ts`). They cover pure rules and adapters:
  - phone numbers, slugs, search, places and distance, expiry, env validation and file sniffing;
  - photo processing (GPS stripped, pixel-bomb refusal);
  - the S3 store and SMS senders (against fake clients), the spend watch and the realtime bus;
  - error-report scrubbing.
- **The e2e suite** drives the real HTTP pipeline. It runs in order against one database (`fileParallelism: false`); throttling is skipped when `NODE_ENV=test`.
  - Sign in with `signIn(phone, name?)`. It caches sessions per phone because of the 30-second code cooldown; when a test needs a fresh sign-in for the same number, delete that number's `otpCode` rows first.
  - New security behaviour gets a test in the `security` block, written as the attack it stops.
  - `PNG` is a real image made with sharp: uploads are decoded strictly, so a hand-made one is refused.
- Test files use `test.db`, `test-uploads/` and `test-private-uploads/`, all wiped by `test/global-setup.ts`.
- Testing against the dev database? Undo what you created, or run `npm run db:seed`.
