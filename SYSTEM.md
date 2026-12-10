# Sokoni — system overview (from the API's side)

Sokoni is three applications on one API. The web app and the staff console each have their own `SYSTEM.md`, written from the browser's side; together, the files describe the whole system. `PROJECT.md` has what's built, the decisions and the open items.

| Part | Repository | Runs | Job |
| --- | --- | --- | --- |
| Web app | `Monorepo frontend` (Next.js 16) | Node, port 3000 | Renders every page on the server, proxies the browser's API calls, holds the session cookie |
| Staff console | `Monorepo Admin` (Next.js 16) | Node, port 3010 | The trust team's queues and tools; staff-only sessions of its own |
| API | `Monorepo Backend` (this repo, NestJS 12) | Node, port 4000 | All data, rules and files. The only thing that touches the database |
| Database | PostgreSQL (`DATABASE_URL`); locally `npm run db:start` on port 5433, hosted on Supabase (`docs/supabase.md`) | — | Users, shops, listings, chats, reviews, verification, codes, push subscriptions, photo fingerprints |
| Push services | The browsers' own (Google, Mozilla, Microsoft, Apple) | — | Deliver web push to people's devices |
| Files | `UPLOAD_DIR` / `PRIVATE_UPLOAD_DIR`, or an S3-compatible bucket (`public/`, `private/`) | `STORAGE_DRIVER` | Uploaded images (re-encoded, with thumbnails) and documents |

```
 Browser ──HTTPS──▶ Web app (Next.js) ──HTTP, private network──▶ API (NestJS) ──▶ Database
   │                  │ pages: server-rendered, call the API         │            ├──▶ Files: disk or S3 bucket
   │                  │ /api/*: proxy, adds Bearer from cookie       │            │    (public photos, private ID docs)
   │                  │ /auth/session: sign-in sets the cookies      │            ├──▶ SMS provider (sign-in codes)
   │                  │ proxy.ts: refreshes the session              │            └──▶ Sentry (errors, if configured)
   │                  │ /uploads/*: serves public photos             │            └──▶ Browser push services (web push)
   │                                                                 │
   │ staff ──HTTPS──▶ Staff console (Next.js) ──────────────────────▶│
   └── never talks to the API directly ──────────────────────────────┘
```

## Inside the API

**A request goes through, in order:**

1. Express, with `trust proxy` (`TRUST_PROXY`). Every route is under `/api` except `GET /uploads/:name` (public photos).
   `LocaleMiddleware` opens a per-request scope holding the reader's language: `X-Sokoni-Locale`, else `Accept-Language` (the auth guard swaps in the signed-in account's `locale`).
2. The throttler guard, which limits per client IP, with tighter limits on some routes.
3. The auth guard. It verifies any bearer token, re-reads the user with its token version, the token's session and their language, and enforces `@RequireAuth` and `@RequireRoles`.
4. The validation pipe, which whitelists fields, rejects unknown ones, and transforms types.
5. The controller and its service, using Prisma.
6. The mappers, which build response shapes and apply the privacy rules. Trust-factor labels and reply times are worded in the reader's language (`requestLocale()`); what's stored stays English.
7. `LocalizedExceptionFilter`, which translates people-facing error messages (`common/error-messages.ts`, keyed by the English text; `code` never changes), then hands over to `SentryGlobalFilter`, which reports unexpected errors (when `SENTRY_DSN` is set) and writes a consistent body.

**Modules:**

| Module | Owns |
| --- | --- |
| `auth` | Phone sign-in: one-time codes (`OtpService`, HMAC-hashed, capped per number), device sessions and rotating refresh tokens (`SessionsService`), sign out of one device or all |
| `listings` | Classifieds: browse, filter, sort, "near me" (radius around a position), post, edit, mark sold, renew, report |
| `storefronts` | WhatsApp shops and their products (owner-only writes, bulk import), confirming a new WhatsApp number, and shop stats (`stats.module.ts`: daily views and WhatsApp taps) |
| `users` | Public profiles, a person's listings, shop and reviews |
| `search` | Search with a top result, categories with live counts and cities |
| `me` | The signed-in person: profile, shop, listings, dashboard, library (saved, following, recently viewed) |
| `conversations` | In-app chat about an item: open-or-reuse, messages, offers, read state, scam warnings, blocking |
| `verification` | Phone confirmation, private ID and selfie upload, submission, moderator review and file access |
| `uploads` | `FileStore` (public photos vs private documents, byte sniffing, sharp re-encoding with thumbnails), `DiskStore` and `S3Store`, `POST /uploads`, `GET /uploads/:name`, `GET /health` |
| `trust` | Computes trust scores from verification, age, reviews, reply speed and takedowns (global) |
| `moderation` | The report queue, takedowns and restores, and the audit log (global) |
| `alerts` | Saved searches and notifications: new matches and price drops (global) |
| `sms` | `SmsService`: sending through the configured provider, the daily count, the admin alert and cap; `GET /admin/sms/usage` (global) |
| `realtime` | `RealtimeService` and `GET /me/events`: server-sent events telling a user a chat or their notifications changed (global, in-process) |
| `push` | `PushService`: web push (VAPID) to every device a person subscribed, in their language; endpoint allowlist; gone subscriptions dropped (global) |
| `account` | `GET /me/export` (everything about me) and `DELETE /me` (erase everything personal, keep the row as "Deleted account") |
| `staff` | Role management (`/admin/users`), one person's record for the trust team (`/admin/users/:id`: listings, reports, blocks, reviews, decisions; the phone for admins only), duplicate and spam detection (`/admin/duplicates`) from photo fingerprints and repeated titles |

**Data model, in brief:**

- A `User` has at most one `Storefront`, which has `Product`s, and many `Listing`s. A `User` also has device `Session`s and a `tokenVersion`.
- `Listing`s and `Product`s have ordered image rows. Listings have optional coordinates (filled from a known city when not sent) for "near me".
- `Conversation`s have two `ConversationParticipant`s (with `lastReadAt`) and `Message`s. A message can be an offer (`offerAmount`, `offerCurrency`, `offerStatus`) or a meet-up (`meetupAt`, `meetupPlace`, `meetupStatus`).
- A sold `Listing` can name its buyer (`soldToId`, `soldAt`); that buyer's `Review` of the seller is a `verifiedPurchase`.
- `PushSubscription`s are a person's devices for web push, each tied to the session that subscribed. `PhotoFingerprint` holds a 64-bit hash of every uploaded photo, for duplicate detection.
- A `User` has a `locale` (en, fr, sw) and, once deleted, a `deletedAt`: the row stays, anonymised, so chats keep both sides.
- `Block` stops messages both ways between two people.
- `Review`s are one per reviewer per seller, with an optional seller `reply`.
- `SavedListing`, `Follow` and `RecentView` make up the library. `SavedSearch` and `Notification` drive alerts.
- `Verification` is one per user, holding private file keys and a review state.
- `Report` and `ModerationAction` (the audit log) back the moderation console.
- `ShopDailyStat` counts a shop's daily views and WhatsApp taps; `SmsDailyCount` counts texts for the spend watch.
- `OtpCode` completes the model.

Listing expiry is computed from `expiresAt`, moderator takedowns are recorded in `takenDownAt`, and trust scores are recomputed from their inputs, never typed in.

## Identity and sessions

1. The phone number is the identity. `POST /auth/otp/request` creates a 6-digit code and texts it through `SmsService` (`SMS_PROVIDER`). In development the `log` provider writes it to the server log, plus the response when `OTP_DEV_ECHO=true`. With a real provider, codes never appear in logs. The code expires in 5 minutes; a number can get one every 30 seconds and 5 an hour.
2. `POST /auth/otp/verify` checks the code (5 tries), creates the account on first sign-in (a name is required), and marks the phone verified. It opens a device `Session` and returns a short-lived HS256 JWT (`sub`, `role`, `sid`, `ver`; 15 minutes by default) and a rotating refresh token, stored only as a hash.
3. The web app stores that token in an httpOnly cookie. On every request the guard re-reads the user in one query, along with its token version and whether the token's session is still live, so a deleted account, a changed role, a signed-out device or "sign out everywhere" applies at once. A token the API refuses is a 401 even on public routes; the web app then retries without it and clears the cookie.
4. The web app's `proxy.ts` trades the refresh token for a new pair shortly before the access token expires. A refresh token used again more than a minute after it was rotated is treated as stolen and ends its session. Signing out ends the session at the API, not just the cookie; `/account/devices` lists sessions and can sign out one or all.

## Security model

| Threat | Defence |
| --- | --- |
| Someone reads another person's phone number | Phones are public only for sellers (`sellerIdsAmong`); buyers' numbers never leave the API |
| ID documents leak | Private folder, no URLs, moderator-only streaming with `no-store` and a sandbox CSP; startup refuses a private folder inside the public one |
| Sokoni's domain hosts phishing files | Public uploads are photos only; PDFs exist only as private documents |
| A crafted "photo" runs as a page | Byte sniffing on upload; served with `nosniff` and `CSP: default-src 'none'; sandbox` |
| Tracking pixels or third-party content in listings | Image fields take only `/uploads/<uuid>.<jpg|png|webp>` paths |
| Brute-forcing a one-time code, or texting a victim repeatedly | 5 tries per code; 1 code per 30 seconds and 5 per hour per number; IP limits on top |
| "Is this number registered?" probing | The "name required" answer comes only after a correct code |
| A chat that borrows a trusted seller's listing | The listing must belong to one of the two people |
| A seller undoing a moderator's takedown | `takenDownAt` locks the listing against the seller until a moderator restores it |
| Staff (or a stolen staff account) changing a shop's WhatsApp number | Shops and products are owner-only, staff included |
| Hijacking a shop's orders by switching its WhatsApp number | A new number must confirm a one-time code first (own sign-in number excepted) |
| Fake reviews from strangers | A review needs a prior chat where both people wrote, and one per person |
| Self-awarded trust | Trust score, verification, response time, followers, featured and plan aren't writable by their owner |
| Mass assignment, odd input | Whitelisting validation pipe; unknown fields are a 400 |
| Spam and floods | Per-route throttles on writes; global per-IP limit |
| Forged client IPs | `X-Forwarded-For` is honoured only from `TRUST_PROXY` hops |
| A stolen session token | 15-minute access tokens; refresh tokens rotate, and a reused old one ends its session; "sign out everywhere" invalidates every token at once |
| SMS pumping (bots texting premium numbers to run up the bill) | Per-number code limits, a daily count with an admin alert, and an optional hard cap. Codes a signed-in account sends to other numbers (a shop's new WhatsApp number) are capped at 5 a day per account, whatever the numbers |
| Photos revealing where someone lives | Every public photo is re-encoded with all metadata, GPS included, removed |
| Decompression bombs | Images over 40 megapixels are refused before decoding |
| Supabase's Data API serving tables to anyone with the project's anon key | Every table has row-level security on with no policies; the e2e setup fails if a table doesn't. The API connects as its own role, which bypasses it |
| Database traffic read or redirected on the way | Production refuses a remote `DATABASE_URL` without `sslmode=verify-full` (or `verify-ca`) |
| Personal data in error reports | Sentry reports are scrubbed of cookies, headers, bodies and query strings; phones masked |
| One account holding open thousands of live connections | At most 10 live-update streams per account (`MAX_STREAMS_PER_USER`); more get a 429 and fall back to polling |
| A signed-out device still hearing live updates | Every way a session ends (sign out, sign out a device, sign out everywhere, a stolen refresh token detected) closes its streams |
| Two people answering one offer at once | The answer only applies while the offer is still pending; the loser gets a 400, never a 500 |
| Push endpoints used to make the API call arbitrary addresses (SSRF) | Only https endpoints on the browsers' push-service hosts are accepted |
| Notifications reaching a device after sign-out | Each subscription belongs to a session; ending the session deletes it, and sign-out on the device unsubscribes it too |
| A role change with no record | The role and its audit entry are written in one transaction; nobody changes their own role, and the last admin stays |
| A moderator collecting people's phone numbers from the person record | `GET /admin/users/:id` sends the phone to admins only, and never for a deleted account |
| Staff erasing their tracks by deleting their account | Staff accounts can't be deleted until an admin removes the role |
| A deleted person's data lingering | Deletion erases profile, phone, email, photos, ID documents (from storage too), listings, shop, reviews, saves, sessions and push subscriptions; their messages stay only in the other person's chat |
| A copied photo posted as someone else's item | Every upload is fingerprinted; staff see listings sharing a photo across sellers first |

**Known gaps** (see `README.md`, "Not built yet"):

- Domain reservations aren't verified, so a domain can be squatted.
- Rate limits and the live-update bus are in memory, per process.
- Scam warnings are pattern-based cautions, not a filter: they flag, never block.

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | — | Required. A UTF-8 PostgreSQL database; locally `postgresql://sokoni:sokoni-dev-only@localhost:5433/sokoni` |
| `DIRECT_URL` | unset | What `prisma migrate` and studio connect to, when set (Prisma's own TLS parameters). The e2e setup pins it to the test database. Never run `migrate dev` or `db:reset` with it pointing at a hosted database |
| `DATABASE_POOL_MAX` | `10` | Connections per API process. Keep it times the number of processes under the database's limit; connecting gives up after 10 seconds |
| `TEST_DATABASE_URL` | unset | For the e2e suite: use this server instead of starting one (CI's service container). Its schema is wiped |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | unset | Web push. Both keys or neither; the subject is a `mailto:` or `https:` address |
| `JWT_SECRET` | — | Required, at least 32 characters. Also keys the code hashes |
| `JWT_EXPIRES_IN` | `15m` | Access-token lifetime. Keep it short: refresh tokens keep people signed in |
| `REFRESH_TOKEN_DAYS` | `30` | A device stays signed in this long after its last use |
| `PORT` | `4000` | |
| `FRONTEND_ORIGIN` | `http://localhost:3000` | CORS. The web app proxies, so browsers don't need it |
| `PUBLIC_BASE_URL` | `http://localhost:$PORT` | |
| `UPLOAD_DIR` | `./uploads` | Public photos |
| `PRIVATE_UPLOAD_DIR` | `./private-uploads` | ID documents; must not be inside `UPLOAD_DIR` |
| `STORAGE_DRIVER` | `disk` | `s3` uses `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, and optionally `S3_PRIVATE_BUCKET` |
| `OTP_DEV_ECHO` | `false` | Returns codes in responses. Refused when `NODE_ENV=production` |
| `SMS_PROVIDER` | `log` | `africastalking` (`AT_USERNAME`, `AT_API_KEY`, optional `AT_SENDER_ID`, `AT_SANDBOX`) or `twilio` (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`). `log` is refused in production |
| `SMS_DAILY_ALERT_AT`, `SMS_DAILY_CAP` | `1000`, `0` | Texts a day before admins are alerted; texts a day before sending stops (0 = no cap) |
| `SMS_UNIT_COST`, `SMS_COST_CURRENCY` | `0`, `USD` | Your provider's price per text, for cost estimates (0 = unknown) |
| `SMS_ALERT_WEBHOOK_URL` | unset | Alerts are also POSTed here (https only; Slack-compatible) |
| `SENTRY_DSN` | unset | Error tracking; also `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE`, `SENTRY_TRACES_SAMPLE_RATE` |
| `TRUST_PROXY` | `loopback` | Which hops may set `X-Forwarded-For`: `true`, a hop count, or Express's named ranges |
| `SWAGGER_ENABLED` | on, off in production | `/api/docs` |

`.env.example` has every variable with a comment.

## Running it in production

Before real users, all of these are required:

1. **Keep the API off the public internet.** Only the web app should reach it. Set `TRUST_PROXY` to the web app's address range.
2. **Put the web app behind a proxy or load balancer that appends `X-Forwarded-For`,** and terminate HTTPS there. Otherwise every visitor shares the web server's rate limit, or can forge their own address.
3. **Secrets:** a long random `JWT_SECRET`, `OTP_DEV_ECHO=false`, `NODE_ENV=production`, `JWT_EXPIRES_IN=15m`.
4. **A managed Postgres** (UTF-8, TLS, backups, point-in-time recovery). Run `npx prisma migrate deploy` on each release. In production the API refuses a remote `DATABASE_URL` without `sslmode=verify-full` (or `verify-ca`). On Supabase, follow `docs/supabase.md`: the API's own `prisma` role, the Data API off, "Enforce SSL" on; every table has row-level security, so the Data API serves nothing even if it's left on. `npm run db:check` checks a database before you switch to it.
5. **Object storage:** `STORAGE_DRIVER=s3` with a private bucket (or a separate `S3_PRIVATE_BUCKET` for documents).
6. **An SMS provider:** `SMS_PROVIDER=africastalking` or `twilio` with its keys (the server won't start in production on `log`). Set `SMS_UNIT_COST`, a `SMS_DAILY_ALERT_AT` you'd want to hear about, and a `SMS_DAILY_CAP` well above a normal day, since toll fraud targets one-time-code endpoints.
7. **A shared rate-limit store and live-update bus** (Redis, or Postgres `LISTEN/NOTIFY` for the bus) once there's more than one API process.
8. **Error tracking:** set `SENTRY_DSN` (and `SENTRY_RELEASE` to the deployed commit).
9. **Web push:** a VAPID key pair for this environment, generated once and kept (rotating it drops every subscription), and a `VAPID_SUBJECT` that someone reads.

**Performance:**

- `npm run perf:db` builds the `sokoni_perf` database on the local Postgres (demo data plus 20,000 listings, 2,000 users, 30,000 saves, 3,000 saved searches, and a user with 300 chats). Run an API on it (`DATABASE_URL=postgresql://sokoni:sokoni-dev-only@localhost:5433/sokoni_perf PORT=4100 node dist/main.js`), then `npm run perf:bench`.
- Measured on that data on Postgres (2026-10-21), median per request: feeds 45–60 ms, `GET /search` about 45 ms (a one-word search 23 ms), a typo falling back to close matches about 170 ms, a 300-chat list about 150 ms, everything else 15–100 ms.
- What's in place: covering indexes for the feeds and their live counts; trigram (GIN) indexes on titles, descriptions and names for search; indexes for near me, savers and followers; each chat's last message stored on the chat; category counts cached for 30 seconds.

**Observability today:**

- Nest's logger writes to stdout.
- `GET /api/health` checks the database and is safe for load balancers.
- **Errors go to Sentry** when `SENTRY_DSN` is set (`src/instrument.ts`, loaded first by `main.ts`; `SentryGlobalFilter` reports unexpected errors, not 4xx). Reports are scrubbed: no cookies, auth headers, request bodies or query strings, phone numbers masked, user id only.
- **CI** (`.github/workflows/ci.yml`): typecheck, lint, unit and e2e tests, build, and `npm audit` on production dependencies, on every push to main and every pull request. **Dependabot** opens weekly update PRs, grouped by family.
- No metrics yet; set `SENTRY_TRACES_SAMPLE_RATE` for request traces.
