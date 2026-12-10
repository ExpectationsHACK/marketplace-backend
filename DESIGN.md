# Sokoni API — design

How the API looks from the outside, and why. `API.md` lists every endpoint. This file holds the rules those endpoints follow, so new ones fit.

## Principles

1. **The web app's shapes are the contract.** Responses mirror the frontend's `src/lib/types.ts`, field for field. A screen should never need to reshape what it gets.
2. **One request per screen where it matters.** Listings embed a seller summary for the trust ring, chats embed their listing and the other person, and the library embeds its records. Embedding beats a second round trip on mobile data.
3. **Private by rule, not by accident.** What's public is decided per field. A buyer's phone, an ID document and an email address stay with the people who need them. See [Privacy](#privacy).
4. **Trust signals are earned, not typed.** A person can't write their own trust score, verification, response time or follower count.
5. **Say what happened, in words people can read.** Every error message is fit to show a user, because the web app shows it.

## Resources and URLs

- **Base path `/api`.** Plural nouns: `/listings`, `/storefronts`, `/products`, `/users`, `/conversations`.
- **`/me/...`** is everything about the signed-in person: profile, shop, listings, dashboard, library, notifications, saved searches, blocks, sessions, verification and the live event stream. It never takes a user id.
- **Admin routes live under `/admin/...`**, behind roles: verifications, reports, takedowns, the audit log, people (a person's record at `/admin/users/:id`), duplicates and SMS usage (admins only).
- **Ids are opaque strings** (CUIDs; the seed keeps the frontend's `u1`, `l1`…). Shops are addressed by slug for reading (`/storefronts/:slug`, as in shareable links) and by id for writing (`PATCH /storefronts/:id`), so a rename can't break a write.
- **Actions that aren't plain field edits are sub-resources posted to:** `/listings/:id/renew`, `/listings/:id/reports`, `/conversations/:id/read`, `/conversations/:id/offers`, `/storefronts/:id/products/bulk`, `/storefronts/:id/whatsapp/request` and `/confirm`, `/me/verification/submit`.
- **A state change on a sub-record is a `PUT` of the new state:** `PUT /conversations/:id/offers/:messageId` with `{ status }`, `PUT /reviews/:id/reply`.
- **Membership toggles are idempotent `PUT`/`DELETE` on the pair:** `PUT /me/saved/:listingId`, `DELETE /me/following/:storefrontId`. Doing it twice is fine.

## Methods and status codes

| Situation | Answer |
| --- | --- |
| Read | `GET` → 200 |
| Create | `POST` → 201 with the record |
| Open-or-reuse (`POST /conversations`), state changes posted as actions (renew, submit, approve) | 200 with the record |
| Partial edit | `PATCH` → 200 with the full updated record. Fields left out don't change; `null` clears a nullable field |
| Toggle, delete, mark read, record a view | 204, no body |
| Bad input | 400, with `message` as a list when validation fails |
| Not signed in, or a token we won't honour | 401 |
| Signed in but not allowed | 403 |
| Not found, or hidden from you (a removed listing) | 404 |
| Duplicate or conflicting state | 409 |
| Wrong kind of file, or a file that doesn't decode as a real image | 415 |
| New account needs a name | 422 with `code: "NAME_REQUIRED"` |
| Too many requests | 429 |
| An upstream service refused (the SMS provider rejected a text) | 502 |
| A safety limit is in force (the day's SMS cap is reached) | 503 |

## Shapes

- **Field names are camelCase** and match the web app.
- **Dates are ISO 8601 strings in UTC.**
- **Money is an integer in whole currency units, plus a `currency` code** (`NGN`, `GHS`, `KES`, `UGX`). There are no floats. No price means "contact for price".
- **Optional fields are omitted, never `null`.** The exceptions are the dashboard's stats, where `null` means "you have no shop".
- **Computed values are computed:** a listing reads `EXPIRED` once past `expiresAt`, and nothing stores it.
- **Text for people comes with a stable key** when a client may need to tell items apart: trust factors carry `kind` (`base`, `phone`, `id`, `age`, `reviews`, `replies`, `takedowns`) beside the translated `label`.
- **Collections:** feeds that can grow are paged as `{ items, total, page, limit }` (`?page=&limit=`, at most 50); small bounded lists come back as plain arrays. Chat history pages backwards with `?before=<createdAt>&limit=`.
- **Distances** ("near me") are kilometres, rounded to 0.1, on results only.
- **Photos** are referenced by path (`/uploads/<id>.webp`). Each has a 480px thumbnail at `/uploads/<id>-480.webp`; it's derived, never stored in a record.
- **People appear at three levels of detail:**
  - `SellerSummary` (name, avatar, verified, trust score) on cards, chats and reviews;
  - `PublicUser` (plus role, member since, response time, and phone if they sell) on profiles;
  - `MeUser` (plus phone, email, phone verified) only for yourself.

## Errors

```json
{ "statusCode": 404, "error": "Not Found", "message": "Listing not found" }
```

- `message` is written for people: "You can't review yourself", not "invalid reviewer".
- `code` is added only when a client must branch on it: `NAME_REQUIRED`, `STOREFRONT_EXISTS` (with the existing `slug`), `NO_STOREFRONT`, `WHATSAPP_NEEDS_CONFIRMATION`, `NO_CONFIRMATION_NEEDED`.
- Server errors never leak internals. Nest's default 500 body is generic, and the web app replaces 5xx messages with its own copy.

## Authentication and roles

- **Sign-in is a phone number plus a 6-digit one-time code.** There are no passwords. The same flow creates accounts and needs a `name` the first time.
  - The "name required" answer comes only after the code checks out, so it can't reveal which numbers have accounts.
  - Codes are HMAC-hashed, last 5 minutes, allow 5 tries and work once. Each number gets one every 30 seconds and at most 5 an hour.
- **A successful sign-in opens a device session** and returns a short-lived access token (HS256 JWT, 15 minutes by default, sent as `Authorization: Bearer`) and an opaque refresh token.
  - `POST /auth/refresh` trades the refresh token for a new pair. It rotates on every use; the previous one keeps working for 60 seconds (parallel requests), and after that it counts as stolen and ends the session.
  - `POST /auth/logout` ends one session; `POST /auth/logout-all` ends them all and invalidates every access token at once (the account's token version moves on). `GET /me/sessions` lists devices.
  - The web app keeps both tokens in httpOnly cookies and never shows them to page scripts.
- **Roles are `USER`, `MODERATOR` and `ADMIN`.** Admins change them (`PATCH /admin/users/:id/role`), never their own, never removing the last admin; the seed has one admin.
  - Staff review verifications, work the report queue, review possible duplicates, open a person's record, and take listings down or restore them; every decision lands in the audit log, written with the change.
  - They can't edit what sellers wrote, and can't touch shops.
  - Role management and SMS usage are for admins only.

## Live updates

`GET /me/events` is a server-sent-events stream for the signed-in person: `chat` (with a `conversationId`) when one of their chats has news, `notification` when an alert lands, and `ping` every 25 seconds. Events carry ids only; clients refetch through the normal endpoints, so the stream never bypasses a permission check. Missed events aren't replayed: a client refetches once after reconnecting.

## Push notifications

Web push reaches a person's devices while Sokoni is closed. The same moments as the live stream plus every stored notification, but with content, because the person isn't looking:

- **Payload:** `{ title, body, href, tag }`. `href` is a path in the web app, never a full URL; `tag` collapses a chat's pushes into one.
- **Only the other person.** Whoever acted is never pushed about their own action.
- **In the reader's language** (`User.locale`), with times in the listing country's zone.
- **Fire and forget.** A push failure never fails the request that caused it. Gone subscriptions (404, 410) are deleted.
- The web app's service worker shows nothing while a Sokoni window is focused: the open page already updates live.

## Language

Every text the API writes for people is in their language: `en`, `fr` or `sw`.

- **In a response** (error messages, trust factors, reply times): the request's `X-Sokoni-Locale` header, else the signed-in account's `locale`, else `Accept-Language`, else English (`common/request-locale.ts`). Errors are thrown in English and translated on the way out by `LocalizedExceptionFilter`, from the table in `common/error-messages.ts`. Validation messages are still English. Clients branch on `code`, never on `message`.
- **Outside a request** (notifications and pushes): the reader's `User.locale`, from `common/i18n.ts`. Category labels in those texts are translated too. Stored notifications keep the language they were written in.

## Privacy

| Data | Who sees it |
| --- | --- |
| Phone number | The person; anyone, once the person sells (a shop or a live listing); moderators reviewing their verification; admins on a person's record (`/admin/users/:id`), never moderators there |
| Email | The person |
| ID document, selfie | Moderators, streamed through `/admin/verifications/:userId/files/:kind`, never cached, never given a URL |
| Chats, offers | The two participants |
| Who you blocked | You (the blocked person only learns they can't message you) |
| Signed-in devices | The person |
| Reports | Stored for the trust team; the seller isn't told who reported |
| Saved items, follows, recently viewed | The person |
| Push subscriptions | Nobody; they're delivery addresses, deleted with the session that made them |
| Photo fingerprints | Staff, only as duplicate groups; never returned with a photo |
| Who bought a listing | The seller and the buyer (a verified-purchase review shows only that it was one) |
| Everything above, for yourself | `GET /me/export`, as one JSON file |

Image fields take only Sokoni-hosted photo paths, so no record can embed a third-party tracking pixel. Every public photo is re-encoded on upload, which strips the GPS position phones embed.

**Deleting an account** (`DELETE /me`) erases everything personal, files included, and keeps only an anonymous row named "Deleted account", so the other side of each chat still makes sense. Its messages stay in those chats. The number can sign up again as a new account. Staff give up their role first, so the audit log stays complete.

## Rate limiting

- **Per client IP:** 120 requests a minute overall, plus tighter limits on writes that cost money or invite spam. The full list is in `API.md`.
- **Per phone number:** one-time codes, so rotating IPs doesn't help.
- **Per day:** texts are counted; past `SMS_DAILY_ALERT_AT` admins are told, and at `SMS_DAILY_CAP` codes stop until midnight UTC.
- **Behind a proxy:** the API trusts `X-Forwarded-For` only from the hops in `TRUST_PROXY`.

## Evolving the API

- **Additive changes are free:** new fields and new endpoints.
- **Renaming or removing a field, or changing what a status code means, is breaking.** Do it in the web app in the same change, and update `API.md`. There's a single client today; once there are more, version under `/api/v2` instead of breaking `/api`.
- **Keep `API.md` honest.** Its examples are captured from a running server; re-capture them when a shape changes.
