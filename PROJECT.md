# Sokoni — project

The state of the whole project: what it is, how it's split, what's built, what was decided and what's left. This file is identical in all three repositories (`Monorepo frontend`, `Monorepo Backend` and `Monorepo Admin`), so any one tells the whole story. Update every copy together.

Last updated: 2026-12-10.

## What Sokoni is

A marketplace for African sellers. One seller identity runs both **one-off classified ads** and an **always-on WhatsApp shop**, and carries a **trust score and ID verification** that belong to the person, not the listing. Buyers find sellers through a mixed feed, categories, search and "near me", then close the deal on **WhatsApp** (a `wa.me` link) or in Sokoni's own chat, and meet in person. **Sokoni takes no payments**: no escrow, no checkout.

"Sokoni" is a working name. All people, shops, listings, reviews and chats in the app are fictional seed data.

## Repositories

| | Web app | API | Staff console |
| --- | --- | --- | --- |
| Folder | `Monorepo frontend` | `Monorepo Backend` | `Monorepo Admin` |
| Stack | Next.js 16.4.5, React 19.2, Tailwind CSS v4, TypeScript; installable (PWA) | NestJS 12 (ESM), Prisma 7, PostgreSQL, TypeScript | Next.js 16.4.5, React 19.2, Tailwind CSS v4, TypeScript |
| Runs on | port 3000 | port 4000 (`/api`); Postgres on 5433 | port 3010 |
| Remote | `github.com/ExpectationsHACK/marketplace` | `github.com/ExpectationsHACK/marketplace-backend` | `github.com/ExpectationsHACK/marketplace-admin` |
| Working branch | `connect-api` (default branch: `redesign/spotify-marketplace`) | `main` | `main` |
| Push state | `connect-api` is pushed (not merged into the default branch) | `main` is pushed | `main` is pushed |

Browsers only ever talk to the web app or the staff console. Both render pages on the server from the API and proxy the browser's API calls, adding the session from an httpOnly cookie. The API is the only thing that touches the database and files. See each repo's `SYSTEM.md`.

**Where to read what**

| File | Web app | API | Staff console |
| --- | --- | --- | --- |
| `CLAUDE.md` | How to work in the code: commands, architecture, rules | Same, for the API | Same, for the console |
| `DESIGN.md` | The visual system | The API's design rules: shapes, errors, auth, privacy | Where the console follows and departs from the web app |
| `SYSTEM.md` | How the pieces fit, from the browser's side; PWA; security | Modules, data model, security, configuration, production checklist | Staff sessions, the proxy allowlist, security |
| `PROJECT.md` | This file | This file | This file |
| Also | `PRODUCT.md`, `README.md` | `API.md` (every endpoint, 103 operations), `README.md` | `README.md` |

## Run it locally

```bash
# API (Monorepo Backend). Postgres comes as an npm package: nothing to install.
cp .env.example .env && npm install
npm run db:start             # leave running (Postgres on localhost:5433)
npx prisma migrate deploy && npm run db:seed
npm run start:dev            # http://localhost:4000/api, Swagger at /api/docs

# Web app (Monorepo frontend)
cp .env.example .env.local && npm install
npm run dev                  # http://localhost:3000

# Staff console (Monorepo Admin)
cp .env.example .env.local && npm install
npm run dev                  # http://localhost:3010
```

Sign in to the web app with Amara, the demo seller: `+234 802 314 8890`. The staff console takes only staff: `+234 800 000 0001` is the seeded admin. In development the one-time code shows on screen. Any other number creates a new account in the web app (and is refused by the console).

## What's built

**Buying**
- Home feed, six categories with live counts, filters (city, verified sellers), sorts (newest, price, most trusted, nearest).
- Search across listings, shop products, shops and sellers, in any case, with a top result. When nothing matches, close spellings ("iphnoe") come back, marked as close matches.
- "Near me": listings within 25 km of the browser's position, with distance on cards.
- Listing pages and product pages: photo gallery and viewer, price, the seller's trust ring and verification, "Buying safely" tips.
- Save listings, follow shops, recently viewed ("Saved & following").
- Saved searches with alerts for new matches, and price-drop alerts on saved items.
- Link previews: sharing a listing, product or shop on WhatsApp shows a picture with the price, the seller and their trust score.

**Selling**
- Post an ad (up to 8 photos), edit it, mark sold (to a buyer you chatted with, or elsewhere), renew, take down.
- Open a shop: catalog, logo and cover, product photos, price and stock, CSV import of up to 100 products.
- Changing a shop's WhatsApp number needs a one-time code sent to the new number.
- Shop stats: daily views, WhatsApp taps and followers. Seller hub with a "needs your attention" list.

**Talking and meeting**
- In-app chat about an item, live (server-sent events), with quick replies.
- Offers and counter-offers: accept, decline, withdraw.
- Meet-ups: suggest a time and a public place, accept, decline or cancel, with safety tips beside every one.
- "Sold to this buyer" from the chat or the seller hub. That buyer is notified, and their review shows as a **verified purchase**.
- Scam-pattern warnings on messages, and blocking (both ways).

**Notifications**
- In the app: a notifications page and a bell.
- On the phone or computer, with Sokoni closed (web push): new messages, offers, meet-ups, saved-search matches, price drops, "sold to you". Written in the person's language; tapping one opens the right chat or page. Signing a device out stops its notifications.

**Installable app and low data**
- Add to the home screen (Android, desktop; iPhone and iPad through Safari's Share menu), with shortcuts.
- Offline: pages you've seen, the home feed and their photos open without a connection; anything else shows an offline page.
- Low-data mode: photos load as 480px previews (on, off, or automatic with the browser's data saver); the full photo only on request.

**Languages**
- English, French and Swahili across the whole app (browsing, listings, shops, profiles, search, chat, posting, ID verification, the seller hub, account and settings), for notifications and pushes, and for what the API writes back (error messages, trust factors, reply times). Prices, dates and "3 days ago" follow the language. The account remembers the choice. The French and Swahili text is a first draft.

**Trust and safety**
- Trust score computed from what happened: verification, account age, reviews, reply speed, takedowns.
- ID verification: phone, ID document and selfie, kept private; reviewed by staff.
- Reviews only after a real two-way chat, with seller replies and verified-purchase marks.
- Reporting, and moderation: report queue, takedowns and restores, audit log, verification review, SMS usage (in the web app for staff, and in the staff console).
- Duplicate and spam detection: every uploaded photo is fingerprinted, and staff see listings that share a photo (across sellers first: a common scam) or that one seller reposted.
- Role management: admins make people moderators or admins, logged, never themselves, never removing the last admin.
- A record per person in the staff console: their listings with reports and takedowns, verification, blocks, reports filed, reviews and every staff decision about them, with takedown and restore on the spot. Phone numbers there are for admins only.

**Accounts and your data**
- Phone sign-in with a one-time code, texted through Africa's Talking or Twilio.
- 15-minute access tokens with rotating refresh tokens and stolen-token detection; signed-in devices; sign out of one or everywhere.
- Settings: language, notifications on this device, low-data mode, install.
- Download your data (everything Sokoni holds about you, as JSON) and delete your account (everything personal erased; chat partners keep their side under "Deleted account").

**Platform**
- PostgreSQL, with trigram indexes for search. A local Postgres runs from npm (`npm run db:start`); tests run their own. Ready for Supabase (`docs/supabase.md` in the API): row-level security on every table, TLS checked in production, a connection-pool cap, and `npm run db:check`.
- Photos re-encoded on upload: upright, metadata (including GPS) stripped, 1600px WebP plus a 480px thumbnail.
- Uploads stored on disk or in any S3-compatible bucket. SMS spend watch with an optional hard cap.
- Sentry error tracking in the web app and API (off without a DSN, reports scrubbed).
- CI on GitHub Actions for the web app and API (the API's against a Postgres service); Dependabot.

**Tests today:** API 62 unit and 49 end-to-end; web app 39 unit and 21 browser tests (key flows and accessibility scans of 17 pages); staff console 3 unit.

## Decisions

| Date | Decision |
| --- | --- |
| 2026-09-08 | Merchant flows made real behind a swappable client-side store, ahead of a backend. |
| 2026-10-04 | Visual system: Spotify web-player chassis, Figtree, green for Sokoni actions, WhatsApp always a white or outlined pill. |
| 2026-10-05 | **Escrow removed.** Sokoni takes no payments; deals close on WhatsApp or in chat. |
| 2026-10-05 | Marketplace language, not music: "Post an ad", "Saved items", product cards and storefronts. |
| 2026-10-12 | API built in NestJS + Prisma, and the web app moved onto it: server-rendered pages, a same-origin proxy, httpOnly-cookie sessions. |
| 2026-10-12 | Trust is computed, never stored or self-declared. A buyer's phone number is never shown. |
| 2026-10-12 | WhatsApp stays `wa.me` deep links, not the paid WhatsApp Business API. |
| 2026-10-12 | Africa's Talking and Twilio as SMS providers. Production refuses to start without one. |
| 2026-10-12 | Live updates over server-sent events from an in-process bus (a shared bus when there's more than one API process). |
| 2026-10-21 | **PostgreSQL everywhere**, development included, run from npm-packaged binaries so nothing needs installing. Search uses `pg_trgm`; close spellings only as a fallback, and labelled. |
| 2026-10-21 | Web push (VAPID) with no third-party push service. Push endpoints must be a browser's push service (no server-side request forgery). |
| 2026-10-21 | Deleting an account erases everything personal, but keeps the account row as "Deleted account" so the other side of each chat survives. Staff must give up their role first, so the audit log stays whole. |
| 2026-10-21 | "Verified purchase" is set only by the seller marking a sale to that buyer. Sokoni still never sees money. |
| 2026-10-21 | A separate staff console app on its own origin and cookies, limited to staff endpoints; the web app's moderation pages stay for now. |
| 2026-12-03 | Supabase as the hosted Postgres option: only the database moves; the API keeps its own sign-in. Every table has row-level security on, and production insists on a checked TLS connection. |
| 2026-12-04 | The API writes its own text (errors, trust factors, reply times) in the reader's language; clients branch on `code` and trust-factor `kind`, never on wording. |
| 2026-12-04 | A person record for staff (`/admin/users/:id`), for moderators and admins. Phone numbers on it are for admins only. |
| 2026-12-10 | Next.js 16.4.5 in the web app and console, for a security advisory against 16.4.0. |

## Open items

| Item | Status |
| --- | --- |
| Push and PR | All three repos are on GitHub (private). No pull request is open; the web app's `connect-api` hasn't been merged into its default branch. |
| CI | The workflows have never run. The web app's browser job needs a `BACKEND_REPO_TOKEN` secret if the API repository is private. The console has no CI yet. |
| Translations | French and Swahili are first drafts: have native speakers review them before launching in those markets. The API now writes its error messages, trust factors and response times in the reader's language too (the language picked in the web app, sent as `X-Sokoni-Locale`; else the account's language; else `Accept-Language`). Still English: validator messages, CSV import row checks, and the staff pages and console. |
| Push on iPhone | Works only for Sokoni added to the Home Screen (iOS 16.4+); not yet tried on a real device. |
| VAPID keys | Development keys are in the local `.env`. Generate a pair per environment; rotating them drops every subscription. |
| Supabase | Project `dnrwaxjrumpbmvldzgwx` created. Still to do: run `prisma/supabase-setup.sql`, enforce SSL, turn off the Data API, set `DATABASE_URL`/`DIRECT_URL`, then `db:check` and `prisma migrate deploy`. Nothing has run against it yet. |
| Live SMS and S3 | Built and tested against fakes; send a real text and a real upload from staging before launch. |
| Custom domains | Saved as `PENDING`; no DNS or SSL verification yet. |
| Plans and billing | The plan shows; no prices or limits have been decided, so nothing is enforced. |
| Scale-out | Rate limits and the live-update bus are per process; a shared store (Redis or Postgres) is needed before running more than one API process. |
| Script CSP | A nonce-based `script-src` for the web app and the console. |
| Moderation in two places | The web app's `/admin` pages and the console do the same jobs. Retire `/admin` once staff use the console. |
| Offline caching on shared devices | Saved pages carry the signed-in shell; they're cleared on sign-out. Consider caching only signed-out renders. |
