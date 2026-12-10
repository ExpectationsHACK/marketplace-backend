# Sokoni API

The backend for Sokoni, a marketplace for African sellers that puts one-off classifieds and an always-on WhatsApp shop under one seller identity, with a trust score and ID verification attached to the person.

It is built with NestJS 12, Prisma 7 and PostgreSQL, and serves the Sokoni web app (`Monorepo frontend`) and the staff console (`Monorepo Admin`). Their servers call this API directly, and browsers reach it only through their `/api` proxies.

- **[API.md](API.md)** lists every endpoint with real request and response examples, and shows where the web app uses each one.
- **[PROJECT.md](PROJECT.md)** is the state of the whole project (all three repos): what's built, decisions and open items.
- **[SYSTEM.md](SYSTEM.md)** covers how the apps, API, database and files fit together, the security model, and what production needs.
- **[DESIGN.md](DESIGN.md)** gives the API's design rules: shapes, errors, auth and privacy.
- **[CLAUDE.md](CLAUDE.md)** is the working guide for changing the code.
- **Swagger UI** is served at <http://localhost:4000/api/docs> while the server runs.

## Run it

You need Node 24 and npm 11. Postgres comes as an npm package (`@embedded-postgres/<platform>`), so there's nothing else to install.

```bash
npm install
cp .env.example .env          # then set JWT_SECRET
npm run db:start              # Postgres on localhost:5433, data in .pgdata/ (leave it running)
npx prisma migrate deploy     # creates the tables
npm run db:generate           # generates the Prisma client into src/generated/prisma
npm run db:seed               # loads the demo data
npm run start:dev             # http://localhost:4000/api
```

To use a Postgres you already run instead, point `DATABASE_URL` at it and skip `db:start`. The database must be UTF-8. Hosting the database on Supabase: [docs/supabase.md](docs/supabase.md).

### Sign in as the demo seller

Sign-in is by phone number with a one-time code, texted through `SMS_PROVIDER` (`africastalking` or `twilio`). In development the default, `log`, prints the code in the server log instead, and with `OTP_DEV_ECHO=true` the response also includes it as `devCode`.

```bash
curl -s -X POST localhost:4000/api/auth/otp/request -H "content-type: application/json" -d '{"phone":"+234 802 314 8890"}'
# {"sent":true,"expiresInSeconds":300,"devCode":"478977"}
curl -s -X POST localhost:4000/api/auth/otp/verify -H "content-type: application/json" -d '{"phone":"+234 802 314 8890","code":"478977"}'
# {"accessToken":"eyJ…","refreshToken":"…","expiresIn":900,"tokenType":"Bearer","isNewUser":false,"user":{"id":"u1","name":"Amara Chukwu",…}}
```

`+234 802 314 8890` is Amara (`u1`), who has a shop, listings and chats. Any other number creates a new account when you send a `name` along with the code.

The seed includes a fictional staff account, **Sokoni Trust Team** (`+234 800 000 0001`, role `ADMIN`), and two open reports. Sign in to the staff console with it; from there, admins can make other people moderators or admins.

### Web push

Push needs a VAPID key pair. Generate one per environment and put it in `.env`:

```bash
npx web-push generate-vapid-keys
```

Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (a `mailto:` or `https:` address). Without them, push is off and everything else works.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run start:dev` | Runs the server with watch mode |
| `npm run build` then `npm run start:prod` | Compiles to `dist/` and runs it |
| `npm run db:start` | Runs the local Postgres (port 5433) until you stop it |
| `npm test` | Unit tests: rules, adapters, photo fingerprints, push endpoints, duplicate grouping, translations |
| `npm run test:e2e` | The whole API through the real HTTP pipeline, against its own Postgres (port 5434) and a fresh, seeded database |
| `npm run lint` | oxlint, type-aware |
| `npm run db:generate` | Regenerates the Prisma client after schema changes |
| `npm run db:seed` | Wipes the data and reloads the demo data |
| `npm run db:check` | Checks the database `DATABASE_URL` points at: TLS, role, pg_trgm, migrations, row-level security. Changes nothing |
| `npm run db:reset` | Drops the database, reapplies every migration, then seeds |
| `npm run perf:db` / `perf:bench` | A large copy of the data (`sokoni_perf`) and timings of the busiest reads |

## How it is put together

```
prisma/
  schema.prisma        the data model
  migrations/          Postgres migrations (the first creates pg_trgm and the search indexes)
  seed-data.json       the demo data, same ids as the web app's fixtures
  seed.ts              loads it
scripts/
  pg-local.mjs         starts and stops a local Postgres from the packaged binaries (initdb, pg_ctl)
  db.mjs               npm run db:start
src/
  main.ts              bootstrap: /api prefix, CORS, validation, Swagger
  app.module.ts        config, JWT, rate limits, the global auth guard, feature modules
  config/env.ts        environment validation
  common/              auth guard and decorators, response mappers, shared DTOs, categories, phone numbers,
                       text search, i18n (server-written text in en, fr, sw)
  auth/                phone + one-time-code sign-in, sessions and refresh tokens
  listings/            classifieds: browse, post, edit, mark sold (to a buyer), renew, report
  storefronts/         WhatsApp shops and their products, shop stats
  users/               public profiles, a person's listings and shop, reviews (verified purchases)
  search/              search (with products and close matches), categories
  me/                  my profile and language, shop, listings, dashboard, library
  account/             download my data, delete my account
  conversations/       chat about an item: messages, offers, meet-ups, blocking
  verification/        phone confirmation, ID + selfie submission, moderator review
  moderation/          reports, takedowns, the audit log
  staff/               roles, duplicate and spam detection
  alerts/              saved searches and notifications
  push/                web push to people's devices
  realtime/            live updates (server-sent events)
  sms/                 texting and the spend watch
  uploads/             photo and document uploads, fingerprints; health check
test/
  app.e2e-spec.ts      end-to-end suite
  global-setup.ts      starts a Postgres for it and seeds a fresh database
```

Each feature is a single `*.module.ts` holding its DTOs, service, controller and module.

**Rules that hold everywhere**

- **Public by default.** Endpoints are public unless marked `@RequireAuth()` or `@RequireRoles(...)`. A bad token is always a 401. The user is re-read on every request, so a role change, a deleted account or a signed-out device takes effect immediately.
- **Strict validation.** Request bodies are validated and whitelisted, and an unknown field is a 400.
- **Response shapes.** Responses follow the web app's `src/lib/types.ts`: optional fields are omitted rather than `null`, prices are integers in whole currency units (up to 2,000,000,000), and listings embed a small `seller` summary for the trust ring.
- **Expiry is computed.** A listing is live when it is `ACTIVE` and before its `expiresAt`. `EXPIRED` is never stored.
- **Upload checks.** Uploads are checked by their bytes, at most 5 MB. Public uploads are photos only; ID documents and selfies go to private storage that only moderators can read, through the API.
- **Privacy.** A person's phone number is public only once they sell. Trust signals can't be set by their owner. People can download everything about them and delete their account.
- **No payments.** Sokoni takes no payments and there is no escrow.

## Not built yet

| Area | Today | To do |
| --- | --- | --- |
| SMS | Africa's Talking or Twilio, with a daily count, an admin alert and an optional hard cap | Send a test text from staging first. |
| File storage | Disk by default; `STORAGE_DRIVER=s3` for any S3-compatible bucket | Set the `S3_*` settings with a private bucket; copy existing files across. |
| Rate limits | In memory, per process | A shared store (Redis) once there's more than one API process. |
| Live updates | Server-sent events from an in-process bus | Postgres `LISTEN/NOTIFY` or Redis pub/sub once there's more than one API process. |
| Push | Web push with VAPID | Native apps would need FCM/APNs senders behind `PushService`. |
| Custom domains | Saved as `PENDING` | Check DNS and issue certificates, then set `VERIFIED`. |
| Plans | `plan` is stored and shown | Billing. No prices or limits have been decided, so none are enforced. |
| Translations | English, French and Swahili for notifications (`src/common/i18n.ts`) | Native-speaker review of the French and Swahili. |
