# Sokoni — project

The state of the whole project: what it is, how it's split, what's built, what was decided and what's left. This file is identical in both repositories (`Monorepo frontend` and `Monorepo Backend`), so either one tells the whole story. Update both copies together.

Last updated: 2026-10-18.

## What Sokoni is

A marketplace for African sellers. One seller identity runs both **one-off classified ads** and an **always-on WhatsApp shop**, and carries a **trust score and ID verification** that belong to the person, not the listing. Buyers find sellers through a mixed feed, categories, search and "near me", then close the deal on **WhatsApp** (a `wa.me` link) or in Sokoni's own chat. **Sokoni takes no payments**: no escrow, no checkout.

"Sokoni" is a working name. All people, shops, listings, reviews and chats in the app are fictional seed data.

## Repositories

| | Web app | API |
| --- | --- | --- |
| Folder | `Monorepo frontend` | `Monorepo Backend` |
| Stack | Next.js 16.4 (App Router), React 19.2, Tailwind CSS v4, TypeScript | NestJS 12 (ESM), Prisma 7, TypeScript |
| Runs on | port 3000 | port 4000 (`/api`) |
| Remote | `github.com/ExpectationsHACK/marketplace` | `github.com/ExpectationsHACK/marketplace-backend` |
| Working branch | `connect-api` (default branch: `redesign/spotify-marketplace`) | `main` |
| Push state | `connect-api` has never been pushed | `main` is 16 commits ahead of `origin/main` |

The browser only ever talks to the web app. The web app renders pages on the server from the API and proxies the browser's API calls, adding the session from an httpOnly cookie. The API is the only thing that touches the database and files. See each repo's `SYSTEM.md`.

**Where to read what**

| File | Web app | API |
| --- | --- | --- |
| `CLAUDE.md` | How to work in the code: commands, architecture, rules | Same, for the API |
| `DESIGN.md` | The visual system | The API's design rules: shapes, errors, auth, privacy |
| `SYSTEM.md` | How the pieces fit, from the browser's side; security | Modules, data model, security, configuration, production checklist |
| `PROJECT.md` | This file | This file |
| Also | `PRODUCT.md` (users, positioning, principles), `README.md` | `API.md` (every endpoint, 88 operations), `README.md` |

## Run it locally

```bash
# API (Monorepo Backend)
cp .env.example .env && npm install && npm run db:migrate && npm run db:seed
npm run start:dev            # http://localhost:4000/api, Swagger at /api/docs

# Web app (Monorepo frontend)
cp .env.example .env.local && npm install
npm run dev                  # http://localhost:3000
```

Sign in at `/signin` with Amara, the demo seller: `+234 802 314 8890`. In development the one-time code shows on screen. `+234 800 000 0001` is the seeded admin (the trust team). Any other number creates a new account.

## What's built

**Buying**
- Home feed, six categories with live counts, filters (city, verified sellers), sorts (newest, price, most trusted, nearest).
- Search across listings, shops and sellers, with a top result.
- "Near me": listings within 25 km of the browser's position, with distance on cards.
- Listing pages and product pages: photo gallery and viewer, price, the seller's trust ring and verification, "Buying safely" tips.
- Save listings, follow shops, recently viewed ("Saved & following").
- Saved searches with alerts for new matches, and price-drop alerts on saved items, in a notifications page with a bell.

**Selling**
- Post an ad (up to 8 photos), edit it, mark sold, renew, take down.
- Open a shop: catalog, logo and cover, product photos, price and stock, delete products, CSV import of up to 100 products.
- Changing a shop's WhatsApp number needs a one-time code sent to the new number.
- Shop stats: daily views, WhatsApp taps and followers.
- Seller hub with a "needs your attention" list.

**Talking**
- In-app chat about an item, live (server-sent events), with quick replies.
- Offers and counter-offers: accept, decline, withdraw. Accepting doesn't mark anything sold.
- Scam-pattern warnings on messages, and blocking (both ways).
- Load earlier messages, 50 at a time.

**Trust and safety**
- Trust score computed from what happened: verification, account age, reviews, reply speed, takedowns.
- ID verification: phone, ID document and selfie, kept private; reviewed by staff.
- Reviews only after a real two-way chat, with seller replies.
- Reporting, and a moderation console: report queue, takedowns and restores, audit log, verification review, SMS usage.

**Accounts**
- Phone sign-in with a one-time code, texted through Africa's Talking or Twilio.
- 15-minute access tokens with rotating refresh tokens and stolen-token detection.
- Signed-in devices, sign out of one or everywhere.
- Profile (name, email, photo) and a blocked-people list.

**Platform**
- Photos re-encoded on upload: upright, metadata (including GPS) stripped, 1600px WebP plus a 480px thumbnail.
- Uploads stored on disk or in any S3-compatible bucket.
- SMS spend watch: daily counts, an admin alert, an optional hard cap.
- Sentry error tracking in both apps (off without a DSN, reports scrubbed).
- CI on GitHub Actions in both repos, including Playwright browser tests against a seeded API; Dependabot.

**Tests today:** API 46 unit and 38 end-to-end; web app 33 unit and 4 browser tests. The frontend and API were last checked against each other on 2026-10-17: every route, every response shape against the frontend's types, and every request body against the API's validation.

## Decisions

| Date | Decision |
| --- | --- |
| 2026-09-08 | Merchant flows made real behind a swappable client-side store, ahead of a backend. |
| 2026-10-04 | Visual system: Spotify web-player chassis, Figtree, green for Sokoni actions, WhatsApp always a white or outlined pill. |
| 2026-10-05 | **Escrow removed.** Sokoni takes no payments; deals close on WhatsApp or in chat. |
| 2026-10-05 | Marketplace language, not music: "Post an ad", "Saved items", product cards and storefronts. |
| 2026-10-12 | API built in NestJS + Prisma (SQLite for development), and the web app moved onto it: server-rendered pages, a same-origin proxy, httpOnly-cookie sessions. |
| 2026-10-12 | Trust is computed, never stored or self-declared. A buyer's phone number is never shown. |
| 2026-10-12 | WhatsApp stays `wa.me` deep links, not the paid WhatsApp Business API. |
| 2026-10-12 | Africa's Talking and Twilio as SMS providers. Production refuses to start without one. |
| 2026-10-12 | Live updates over server-sent events from an in-process bus (a shared bus when there's more than one API process). |

## Open items

| Item | Status |
| --- | --- |
| **Postgres** | Waiting on a decision: install Postgres or Docker locally, provide a hosted database URL, or write the switch untested and verify it in CI. Steps are in the API's `README.md`, "Moving to Postgres". Full-text search comes with it. |
| Push and PR | The API's `main` and the web app's `connect-api` are committed locally only. |
| CI | The workflows have never run. The web app's browser job needs a `BACKEND_REPO_TOKEN` secret if the API repository is private. |
| Live SMS and S3 | Built and tested against fakes; send a real text and a real upload from staging before launch. |
| Custom domains | Saved as `PENDING`; no DNS or SSL verification yet. |
| Plans and billing | The plan shows; no prices or limits have been decided, so nothing is enforced. |
| Scale-out | Rate limits and the live-update bus are per process; a shared store (Redis or Postgres) is needed before running more than one API process. |
| Script CSP | A nonce-based `script-src` for the web app. |
| Local config | A local API `.env` may still have `JWT_EXPIRES_IN=7d`; the default and recommendation is `15m`. |
