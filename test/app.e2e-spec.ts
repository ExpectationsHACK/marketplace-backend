import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/main.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { normalizePhone } from '../src/common/phone.js';

let app: NestExpressApplication;
let prisma: PrismaService;
const api = () => request(app.getHttpServer() as App);

type Session = { token: string; user: { id: string }; isNewUser: boolean };
const sessions = new Map<string, Session>();

/**
 * Signs in via the real OTP flow (dev echo returns the code). Sessions are
 * reused per phone because the API enforces a 30s resend cooldown per number.
 */
async function signIn(phone: string, name?: string): Promise<Session> {
  const cached = sessions.get(phone);
  if (cached) return { ...cached, isNewUser: false };
  const sent = await api().post('/api/auth/otp/request').send({ phone }).expect(200);
  const res = await api().post('/api/auth/otp/verify').send({ phone, code: sent.body.devCode, name }).expect(200);
  const session = { token: res.body.accessToken as string, user: res.body.user, isNewUser: res.body.isNewUser as boolean };
  sessions.set(phone, session);
  return session;
}
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
/** A well-formed photo path, as POST /uploads returns (the file needn't exist to be referenced). */
const PHOTO = '/uploads/0b7d6a3e-1c2f-4a5b-9c8d-7e6f5a4b3c2d.jpg';
// A real 4x3 PNG (made with sharp): uploads are decoded strictly, so a fake one is refused.
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000040000000308020000003b9639910000000970485973000003e8000003e801b57b526b00000011494441540899637868cc004708163a0700070a0cf1e11d2e920000000049454e44ae426082', 'hex');
const PDF = Buffer.from('%PDF-1.4\n% test document\n');

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();
  prisma = app.get(PrismaService);
});

afterAll(async () => {
  await app.close();
});

describe('public reads', () => {
  it('health checks the database', async () => {
    const res = await api().get('/api/health').expect(200);
    expect(res.body).toMatchObject({ status: 'ok', database: 'up' });
  });

  it('lists live listings with filters and sorting', async () => {
    const res = await api().get('/api/listings').query({ category: 'FOR_SALE', sort: 'price-asc' }).expect(200);
    expect(res.body.total).toBe(4);
    const prices = res.body.items.map((l: { price: number }) => l.price);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
    expect(res.body.items[0].seller).toMatchObject({ name: expect.any(String), trustScore: expect.any(Number) });

    const verified = await api().get('/api/listings').query({ category: 'FOR_SALE', verifiedOnly: 'true' }).expect(200);
    expect(verified.body.items.every((l: { seller: { verified: boolean } }) => l.seller.verified)).toBe(true);
    expect(verified.body.total).toBe(3);
  });

  it('rejects unknown query parameters', async () => {
    await api().get('/api/listings').query({ colour: 'red' }).expect(400);
  });

  it('returns a listing, related shelves, and 404s', async () => {
    const res = await api().get('/api/listings/l1').expect(200);
    expect(res.body).toMatchObject({ id: 'l1', title: expect.stringContaining('iPhone'), location: { city: 'Lagos' } });
    expect(res.body).not.toHaveProperty('expiresAt');
    const related = await api().get('/api/listings/l1/related').expect(200);
    expect(related.body.moreFromSeller.every((l: { sellerId: string }) => l.sellerId === 'u4')).toBe(true);
    await api().get('/api/listings/nope').expect(404);
  });

  it('searches every word across listings, shops and sellers', async () => {
    const res = await api().get('/api/search').query({ q: 'iphone lagos' }).expect(200);
    expect(res.body.listings.map((l: { id: string }) => l.id)).toEqual(['l1']);
    expect(res.body.topResult).toMatchObject({ kind: 'listing' });
    const shop = await api().get('/api/search').query({ q: 'kwame' }).expect(200);
    expect(shop.body.topResult).toMatchObject({ kind: 'shop', shop: { slug: 'kwame-sneaks' } });
  });

  it('ignores case, finds shop products, and falls back to close spellings', async () => {
    const upper = await api().get('/api/search').query({ q: 'IPHONE' }).expect(200);
    expect(upper.body.listings.map((l: { id: string }) => l.id)).toEqual(['l1']);
    expect(upper.body.closeMatches).toBe(false);

    const products = await api().get('/api/search').query({ q: 'shea butter', type: 'products' }).expect(200);
    expect(products.body.products.map((p: { title: string }) => p.title)).toContain('Whipped Shea Butter — 500g');
    expect(products.body.listings).toEqual([]);

    // A typo: nothing matches exactly, so close matches come back, flagged as such.
    const typo = await api().get('/api/search').query({ q: 'iphnoe' }).expect(200);
    expect(typo.body.closeMatches).toBe(true);
    expect(typo.body.listings[0]).toMatchObject({ id: 'l1' });
    // Not everything is "close": an unrelated word still finds nothing.
    const none = await api().get('/api/search').query({ q: 'xylophone' }).expect(200);
    expect(none.body).toMatchObject({ listings: [], products: [], closeMatches: false });
  });

  it('serves shops, catalogs, profiles and categories', async () => {
    const shop = await api().get('/api/storefronts/amara-fabrics').expect(200);
    expect(shop.body.followers).toBe(4218);
    expect([...shop.body.productIds].sort((a: string, b: string) => a.localeCompare(b))).toEqual(['p1', 'p2', 'p3', 'p4']);
    const products = await api().get('/api/storefronts/amara-fabrics/products').expect(200);
    expect(products.body.at(-1).inStock).toBe(false);
    const profile = await api().get('/api/users/u1').expect(200);
    expect(profile.body).toMatchObject({ name: 'Amara Chukwu', reviewCount: 2, rating: 5 });
    expect(profile.body).not.toHaveProperty('email');
    const cats = await api().get('/api/categories').expect(200);
    expect(cats.body.find((c: { key: string }) => c.key === 'FOR_SALE').liveCount).toBe(4);
  });
});

describe('auth', () => {
  it('needs a name for a new account, then signs in', async () => {
    const phone = '+254 700 000 001';
    const sent = await api().post('/api/auth/otp/request').send({ phone }).expect(200);
    expect(sent.body).toMatchObject({ sent: true, devCode: expect.stringMatching(/^\d{6}$/) });

    // A wrong code can't be used to learn whether a number has an account.
    const wrong = sent.body.devCode === '111111' ? '222222' : '111111';
    await api().post('/api/auth/otp/verify').send({ phone, code: wrong }).expect(400);
    const noName = await api().post('/api/auth/otp/verify').send({ phone, code: sent.body.devCode }).expect(422);
    expect(noName.body.code).toBe('NAME_REQUIRED');
    await api().post('/api/auth/otp/verify').send({ phone, code: '000000', name: 'Test' }).expect(400);

    const ok = await api().post('/api/auth/otp/verify').send({ phone, code: sent.body.devCode, name: 'Achieng Test' }).expect(200);
    sessions.set(phone, { token: ok.body.accessToken, user: ok.body.user, isNewUser: false });
    expect(ok.body).toMatchObject({ tokenType: 'Bearer', isNewUser: true, user: { phone: '+254700000001', phoneVerified: true } });
    await api().post('/api/auth/otp/verify').send({ phone, code: sent.body.devCode }).expect(400); // single use
  });

  it('blocks protected routes without a valid token', async () => {
    await api().get('/api/me').expect(401);
    await api().get('/api/me').set(bearer('not-a-token')).expect(401);
  });

  it('signs a seeded seller back in', async () => {
    const amara = await signIn('+234 802 314 8890');
    expect(amara.isNewUser).toBe(false);
    const me = await api().get('/api/me').set(bearer(amara.token)).expect(200);
    expect(me.body).toMatchObject({ id: 'u1', email: 'amara@amarafabrics.ng' });
  });
});

describe('selling', () => {
  let seller: { token: string; user: { id: string } };
  let other: { token: string };
  let listingId: string;

  beforeAll(async () => {
    seller = await signIn('+233 20 000 0002', 'Kofi Seller');
    other = await signIn('+233 20 000 0003', 'Esi Other');
  });

  it('posts, edits, marks sold, renews', async () => {
    await api().post('/api/listings').send({}).expect(401);
    await api()
      .post('/api/listings')
      .set(bearer(seller.token))
      .send({ category: 'FOR_SALE', title: 'X', description: 'short', currency: 'USD', city: 'A' })
      .expect(400);

    const created = await api()
      .post('/api/listings')
      .set(bearer(seller.token))
      .send({
        category: 'FOR_SALE',
        title: 'Samsung Galaxy S23, 128GB',
        description: 'Lightly used for 8 months, with charger and case.',
        price: 420000,
        currency: 'NGN',
        city: 'Lagos',
        images: [PHOTO],
      })
      .expect(201);
    listingId = created.body.id;
    expect(created.body).toMatchObject({ status: 'ACTIVE', images: [PHOTO], expiresAt: expect.any(String) });

    const feed = await api().get('/api/listings').query({ q: 'galaxy' }).expect(200);
    expect(feed.body.items.map((l: { id: string }) => l.id)).toContain(listingId);

    await api().patch(`/api/listings/${listingId}`).set(bearer(other.token)).send({ status: 'SOLD' }).expect(403);
    // A partial edit leaves the rest alone (regression: "mark as sold" used to wipe the price).
    const edited = await api().patch(`/api/listings/${listingId}`).set(bearer(seller.token)).send({ title: 'Samsung Galaxy S23 (128GB)' }).expect(200);
    expect(edited.body).toMatchObject({ title: 'Samsung Galaxy S23 (128GB)', price: 420000 });
    const sold = await api().patch(`/api/listings/${listingId}`).set(bearer(seller.token)).send({ status: 'SOLD', price: null }).expect(200);
    expect(sold.body.status).toBe('SOLD');
    expect(sold.body).not.toHaveProperty('price');

    const after = await api().get('/api/listings').query({ q: 'galaxy' }).expect(200);
    expect(after.body.total).toBe(0);

    const renewed = await api().post(`/api/listings/${listingId}/renew`).set(bearer(seller.token)).expect(200);
    expect(renewed.body.status).toBe('ACTIVE');

    const mine = await api().get('/api/me/listings').set(bearer(seller.token)).expect(200);
    expect(mine.body).toHaveLength(1);
  });

  it('hides taken-down listings from everyone but the seller', async () => {
    await api().patch(`/api/listings/${listingId}`).set(bearer(seller.token)).send({ status: 'REMOVED' }).expect(200);
    await api().get(`/api/listings/${listingId}`).expect(404);
    await api().get(`/api/listings/${listingId}`).set(bearer(seller.token)).expect(200);
  });

  it('reports once, never your own listing', async () => {
    await api().post('/api/listings/l1/reports').set(bearer(other.token)).send({ reason: 'scam' }).expect(201);
    await api().post('/api/listings/l1/reports').set(bearer(other.token)).send({ reason: 'scam' }).expect(409);
    await api().post(`/api/listings/${listingId}/reports`).set(bearer(seller.token)).send({ reason: 'scam' }).expect(400);
  });

  it('opens one shop, manages its catalog, and surfaces stock tasks', async () => {
    const shop = await api()
      .post('/api/storefronts')
      .set(bearer(seller.token))
      .send({ name: 'Amara Fabrics & Ankara', whatsappNumber: '+233 20 000 0002', category: 'Fashion & Fabric', city: 'Accra' })
      .expect(201);
    expect(shop.body.slug).toBe('amara-fabrics-ankara');
    await api()
      .post('/api/storefronts')
      .set(bearer(seller.token))
      .send({ name: 'Second', whatsappNumber: '+233200000002', category: 'Other', city: 'Accra' })
      .expect(409);

    const product = await api()
      .post(`/api/storefronts/${shop.body.id}/products`)
      .set(bearer(seller.token))
      .send({ title: 'Kente scarf', price: 300, currency: 'GHS', category: 'Accessories', description: 'Handwoven in Bonwire.' })
      .expect(201);
    await api().patch(`/api/products/${product.body.id}`).set(bearer(other.token)).send({ inStock: false }).expect(403);
    await api().patch(`/api/products/${product.body.id}`).set(bearer(seller.token)).send({ inStock: false, price: 280 }).expect(200);

    const domain = await api().patch(`/api/storefronts/${shop.body.id}`).set(bearer(seller.token)).send({ customDomain: 'kofiscarves.com' }).expect(200);
    expect(domain.body).toMatchObject({ customDomain: 'kofiscarves.com', domainStatus: 'PENDING' });

    const dash = await api().get('/api/me/dashboard').set(bearer(seller.token)).expect(200);
    expect(dash.body.tasks).toEqual(
      expect.arrayContaining([{ type: 'OUT_OF_STOCK', productId: product.body.id, title: 'Kente scarf' }, { type: 'GET_VERIFIED' }]),
    );
    expect(dash.body.stats).toMatchObject({ followers: 0, liveListings: 0 });

    await api().delete(`/api/products/${product.body.id}`).set(bearer(seller.token)).expect(204);
  });
});

describe('library', () => {
  it('saves and follows idempotently, and keeps follower counts honest', async () => {
    const buyer = await signIn('+256 700 000 004', 'Nakato Buyer');
    await api().put('/api/me/saved/l8').set(bearer(buyer.token)).expect(204);
    await api().put('/api/me/saved/l8').set(bearer(buyer.token)).expect(204);
    await api().put('/api/me/saved/missing').set(bearer(buyer.token)).expect(404);

    await api().put('/api/me/following/s2').set(bearer(buyer.token)).expect(204);
    await api().put('/api/me/following/s2').set(bearer(buyer.token)).expect(204);
    let shop = await api().get('/api/storefronts/kwame-sneaks').expect(200);
    expect(shop.body.followers).toBe(2872);

    await api().post('/api/me/recent').set(bearer(buyer.token)).send({ kind: 'listing', id: 'l1' }).expect(204);
    const lib = await api().get('/api/me/library').set(bearer(buyer.token)).expect(200);
    expect(lib.body).toMatchObject({
      saved: [{ listingId: 'l8', listing: { id: 'l8', seller: { id: 'u3' } } }],
      following: [{ storefrontId: 's2', storefront: { slug: 'kwame-sneaks' } }],
      recent: [{ kind: 'listing', id: 'l1', listing: { title: expect.stringContaining('iPhone') } }],
    });
    const saved = await api().get('/api/me/saved').set(bearer(buyer.token)).expect(200);
    expect(saved.body[0].listing.id).toBe('l8');

    await api().delete('/api/me/following/s2').set(bearer(buyer.token)).expect(204);
    await api().delete('/api/me/following/s2').set(bearer(buyer.token)).expect(204);
    shop = await api().get('/api/storefronts/kwame-sneaks').expect(200);
    expect(shop.body.followers).toBe(2871);
  });
});

describe('conversations', () => {
  it('opens one thread per listing, tracks unread, and stays private', async () => {
    const buyer = await signIn('+254 711 000 005', 'Wambui Buyer');
    const amara = await signIn('+234 802 314 8890');
    const stranger = await signIn('+254 711 000 006', 'Otieno Stranger');

    const opened = await api().post('/api/conversations').set(bearer(buyer.token)).send({ withUserId: 'u1', listingId: 'l3' }).expect(200);
    const again = await api().post('/api/conversations').set(bearer(buyer.token)).send({ withUserId: 'u1', listingId: 'l3' }).expect(200);
    expect(again.body.id).toBe(opened.body.id);
    // The buyer sees the seller's profile and is sent to her shop's WhatsApp line.
    expect(opened.body).toMatchObject({
      withUser: { id: 'u1', name: 'Amara Chukwu' },
      whatsappNumber: '+2348023148890',
    });
    await api().post('/api/conversations').set(bearer(buyer.token)).send({ withUserId: buyer.user.id }).expect(400);

    await api().post(`/api/conversations/${opened.body.id}/messages`).set(bearer(buyer.token)).send({ body: 'Is the role still open?' }).expect(201);

    const inbox = await api().get('/api/conversations').set(bearer(amara.token)).expect(200);
    const thread = inbox.body.find((c: { id: string }) => c.id === opened.body.id);
    expect(thread).toMatchObject({ unread: true, withUser: { name: 'Wambui Buyer' }, lastMessage: { body: 'Is the role still open?' } });

    await api().post(`/api/conversations/${opened.body.id}/read`).set(bearer(amara.token)).expect(204);
    const after = await api().get('/api/conversations').set(bearer(amara.token)).expect(200);
    expect(after.body.find((c: { id: string }) => c.id === opened.body.id).unread).toBe(false);

    const dash = await api().get('/api/me/dashboard').set(bearer(amara.token)).expect(200);
    expect(dash.body.tasks.some((t: { type: string; conversationId?: string }) => t.type === 'REPLY_NEEDED' && t.conversationId === opened.body.id)).toBe(true);

    await api().get(`/api/conversations/${opened.body.id}/messages`).set(bearer(stranger.token)).expect(403);
    const msgs = await api().get(`/api/conversations/${opened.body.id}/messages`).set(bearer(amara.token)).expect(200);
    expect(msgs.body.map((m: { body: string }) => m.body)).toEqual(['Is the role still open?']);
  });
});

describe('reviews', () => {
  it('only after a real exchange, once per seller, never yourself; the seller can answer', async () => {
    const reviewer = await signIn('+234 803 000 0007', 'Chidi Reviewer');
    const tunde = await signIn('+234 810 552 6671');
    const eligibility = async () => (await api().get('/api/users/u4/review-eligibility').set(bearer(reviewer.token)).expect(200)).body;

    // A stranger can't rate someone they never dealt with.
    expect(await eligibility()).toEqual({ canReview: false, reason: 'NO_CONVERSATION' });
    await api().post('/api/users/u4/reviews').set(bearer(reviewer.token)).send({ rating: 1 }).expect(403);

    // One message isn't an exchange; a reply makes it one.
    const chat = await api().post('/api/conversations').set(bearer(reviewer.token)).send({ withUserId: 'u4', listingId: 'l1' }).expect(200);
    await api().post(`/api/conversations/${chat.body.id}/messages`).set(bearer(reviewer.token)).send({ body: 'Still available?' }).expect(201);
    expect((await eligibility()).reason).toBe('NO_CONVERSATION');
    await api().post(`/api/conversations/${chat.body.id}/messages`).set(bearer(tunde.token)).send({ body: 'Yes, come by today.' }).expect(201);
    expect(await eligibility()).toEqual({ canReview: true });

    await api().post('/api/users/u4/reviews').set(bearer(reviewer.token)).send({ rating: 6 }).expect(400);
    const created = await api().post('/api/users/u4/reviews').set(bearer(reviewer.token)).send({ rating: 4, comment: 'Smooth handover.' }).expect(201);
    expect(created.body).toMatchObject({ rating: 4, from: { name: 'Chidi Reviewer' } });
    await api().post('/api/users/u4/reviews').set(bearer(reviewer.token)).send({ rating: 5 }).expect(409);
    expect((await eligibility()).reason).toBe('ALREADY_REVIEWED');
    await api().post(`/api/users/${reviewer.user.id}/reviews`).set(bearer(reviewer.token)).send({ rating: 5 }).expect(400);

    // Only the reviewed person replies; replying again replaces it.
    await api().put(`/api/reviews/${created.body.id}/reply`).set(bearer(reviewer.token)).send({ body: 'Me again' }).expect(403);
    await api().put(`/api/reviews/${created.body.id}/reply`).set(bearer(tunde.token)).send({ body: 'Thanks Chidi!' }).expect(200);
    const replied = await api().put(`/api/reviews/${created.body.id}/reply`).set(bearer(tunde.token)).send({ body: 'Thanks, Chidi. Come again.' }).expect(200);
    expect(replied.body.reply).toMatchObject({ body: 'Thanks, Chidi. Come again.', at: expect.any(String) });
    const listed = (await api().get('/api/users/u4/reviews').expect(200)).body.find((r: { id: string }) => r.id === created.body.id);
    expect(listed.reply.body).toBe('Thanks, Chidi. Come again.');
  });
});

describe('uploads and verification', () => {
  it('keeps ID documents private, and runs verification through approval', async () => {
    const user = await signIn('+233 24 000 0008', 'Yaw Verify');

    // Public uploads are photos only, served so they can never run as a page.
    await api().post('/api/uploads').set(bearer(user.token)).attach('file', Buffer.from('hello'), 'notes.png').expect(415);
    await api().post('/api/uploads').set(bearer(user.token)).attach('file', PDF, 'flyer.pdf').expect(415);
    const up = await api().post('/api/uploads').set(bearer(user.token)).attach('file', PNG, 'photo.png').expect(201);
    // Re-encoded to WebP with a thumbnail; both are served.
    expect(up.body).toMatchObject({ path: expect.stringMatching(/^\/uploads\/[\w-]+\.webp$/), thumbnailPath: expect.stringMatching(/-480\.webp$/), mimeType: 'image/webp' });
    await api().get(up.body.thumbnailPath).expect(200).expect('content-type', 'image/webp');
    await api().get('/uploads/not-a-real-name.webp').expect(404);
    const served = await api().get(up.body.path).expect(200);
    expect(served.headers['x-content-type-options']).toBe('nosniff');
    expect(served.headers['content-security-policy']).toContain('sandbox');

    // Documents go straight to private storage; there is no public URL to hand anyone.
    await api().post('/api/me/verification/documents').set(bearer(user.token)).send({}).expect(404);
    const withId = await api().post('/api/me/verification/id-document').set(bearer(user.token)).attach('file', PDF, 'id.pdf').expect(200);
    expect(withId.body).toMatchObject({ hasIdDocument: true, hasSelfie: false, status: 'NOT_STARTED' });
    await api().post('/api/me/verification/submit').set(bearer(user.token)).expect(400);
    await api().post('/api/me/verification/selfie').set(bearer(user.token)).attach('file', PDF, 'selfie.pdf').expect(415);
    await api().post('/api/me/verification/selfie').set(bearer(user.token)).attach('file', PNG, 'selfie.png').expect(200);
    const pending = await api().post('/api/me/verification/submit').set(bearer(user.token)).expect(200);
    expect(pending.body).toMatchObject({ status: 'PENDING', verified: false, hasIdDocument: true, hasSelfie: true });
    await api().post('/api/me/verification/selfie').set(bearer(user.token)).attach('file', PNG, 'again.png').expect(409);

    await api().get('/api/admin/verifications').set(bearer(user.token)).expect(403);
    await prisma.user.update({ where: { phone: '+254700000001' }, data: { role: 'ADMIN' } });
    const admin = await signIn('+254 700 000 001');
    const queue = await api().get('/api/admin/verifications').set(bearer(admin.token)).expect(200);
    const entry = queue.body.find((v: { userId: string }) => v.userId === user.user.id);
    expect(entry).toMatchObject({
      idDocument: expect.stringMatching(/^\/api\/admin\/verifications\/.+\/files\/id$/),
      user: { phone: '+233240000008' },
    });

    // Only moderators can open the files, and nothing caches them.
    await api().get(entry.idDocument).expect(401);
    await api().get(entry.idDocument).set(bearer(user.token)).expect(403);
    const doc = await api().get(entry.idDocument).set(bearer(admin.token)).expect(200);
    expect(doc.headers['content-type']).toContain('application/pdf');
    expect(doc.headers['cache-control']).toContain('no-store');
    await api().get(entry.selfie).set(bearer(admin.token)).expect(200);
    await api().get(entry.idDocument.replace(/id$/, 'passport')).set(bearer(admin.token)).expect(400);

    await api().post(`/api/admin/verifications/${user.user.id}/approve`).set(bearer(admin.token)).send({}).expect(200);
    const status = await api().get('/api/me/verification').set(bearer(user.token)).expect(200);
    expect(status.body).toMatchObject({ status: 'APPROVED', verified: true });

    // A shop opened after verification carries the badge from day one.
    const shop = await api()
      .post('/api/storefronts')
      .set(bearer(user.token))
      .send({ name: 'Yaw Phones', whatsappNumber: '+233 24 000 0008', category: 'Phones & Gadgets', city: 'Kumasi, Ghana' })
      .expect(201);
    expect(shop.body).toMatchObject({ isVerified: true, plan: 'FREE', domainStatus: 'NONE' });
  });
});

describe('security', () => {
  it("shows a person's phone number only once they sell", async () => {
    const buyer = await signIn('+256 790 000 001', 'Privacy Buyer');
    const tunde = await signIn('+234 810 552 6671');

    const buyerProfile = await api().get(`/api/users/${buyer.user.id}`).expect(200);
    expect(buyerProfile.body).not.toHaveProperty('phone');
    const sellerProfile = await api().get('/api/users/u4').expect(200);
    expect(sellerProfile.body.phone).toBe('+2348105526671');

    // The buyer sees how to reach the seller; the seller doesn't get the buyer's number.
    const chat = await api().post('/api/conversations').set(bearer(buyer.token)).send({ withUserId: 'u4', listingId: 'l12' }).expect(200);
    expect(chat.body).toMatchObject({ withUser: { id: 'u4', phone: '+2348105526671' }, whatsappNumber: '+2348105526671' });
    const sellerSide = await api().get(`/api/conversations/${chat.body.id}`).set(bearer(tunde.token)).expect(200);
    expect(sellerSide.body.withUser).not.toHaveProperty('phone');
    expect(sellerSide.body).not.toHaveProperty('whatsappNumber');

    // Your own number is always yours to see.
    const me = await api().get('/api/me').set(bearer(buyer.token)).expect(200);
    expect(me.body.phone).toBe('+256790000001');
  });

  it("won't start a chat about someone else's listing", async () => {
    const buyer = await signIn('+256 790 000 001', 'Privacy Buyer');
    const res = await api().post('/api/conversations').set(bearer(buyer.token)).send({ withUserId: 'u2', listingId: 'l1' }).expect(400);
    expect(res.body.message).toMatch(/belongs to someone else/);
  });

  it('only accepts photos uploaded to Sokoni', async () => {
    const seller = await signIn('+256 790 000 002', 'Photo Seller');
    const listing = { category: 'FOR_SALE', title: 'Desk lamp', description: 'Works well, warm light.', currency: 'UGX', city: 'Kampala' };
    const bad = [['https://tracker.example/p.png'], ['/uploads/0b7d6a3e-1c2f-4a5b-9c8d-7e6f5a4b3c2d.pdf'], ['/uploads/../.env']];
    for (const images of bad) {
      await api().post('/api/listings').set(bearer(seller.token)).send({ ...listing, images }).expect(400);
    }
    await api().patch('/api/me').set(bearer(seller.token)).send({ avatarUrl: 'https://tracker.example/me.png' }).expect(400);
    await api().post('/api/listings').set(bearer(seller.token)).send({ ...listing, images: [PHOTO] }).expect(201);
  });

  it("doesn't let people write their own response time", async () => {
    const seller = await signIn('+256 790 000 002', 'Photo Seller');
    await api().patch('/api/me').set(bearer(seller.token)).send({ responseTime: 'Verified by Sokoni staff' }).expect(400);
  });

  it('keeps moderator takedowns in place, and moderators out of what sellers wrote', async () => {
    const seller = await signIn('+256 790 000 003', 'Takedown Seller');
    const created = await api()
      .post('/api/listings')
      .set(bearer(seller.token))
      .send({ category: 'FOR_SALE', title: 'Too good to be true', description: 'Brand new phone, pay first please.', price: 1000, currency: 'UGX', city: 'Kampala' })
      .expect(201);
    const shop = await api()
      .post('/api/storefronts')
      .set(bearer(seller.token))
      .send({ name: 'Takedown Test Shop', whatsappNumber: '+256 790 000 003', category: 'Electronics', city: 'Kampala, Uganda' })
      .expect(201);

    const mod = await signIn('+256 790 000 004', 'Test Moderator');
    await prisma.user.update({ where: { id: mod.user.id }, data: { role: 'MODERATOR' } });

    const path = `/api/listings/${created.body.id}`;
    await api().patch(path).set(bearer(mod.token)).send({ title: 'Edited by a moderator' }).expect(403);
    await api().patch(path).set(bearer(mod.token)).send({ status: 'REMOVED' }).expect(200);
    await api().get(path).expect(404);

    await api().patch(path).set(bearer(seller.token)).send({ status: 'ACTIVE' }).expect(403);
    await api().post(`${path}/renew`).set(bearer(seller.token)).expect(403);
    await api().patch(path).set(bearer(seller.token)).send({ title: 'Totally legit now' }).expect(403);

    // A shop's WhatsApp number is where buyers pay: only its owner changes it.
    await api().patch(`/api/storefronts/${shop.body.id}`).set(bearer(mod.token)).send({ whatsappNumber: '+256 700 666 666' }).expect(403);

    await api().patch(path).set(bearer(mod.token)).send({ status: 'ACTIVE' }).expect(200);
    await api().patch(path).set(bearer(seller.token)).send({ status: 'SOLD' }).expect(200);
  });

  it('caps one-time codes per phone number, whatever address asks', async () => {
    const phone = '+256790000099';
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
    await prisma.otpCode.createMany({
      data: [5, 15, 25, 35, 45].map((m) => ({ phone, purpose: 'LOGIN' as const, codeHash: 'x', createdAt: minutesAgo(m), expiresAt: minutesAgo(m - 5) })),
    });
    const res = await api().post('/api/auth/otp/request').send({ phone: '+256 790 000 099' }).expect(429);
    expect(res.body.message).toMatch(/Too many codes for this number/);
  });
});


describe('trust', () => {
  it('scores from what happened, explains every point, and moves with events', async () => {
    const seller = await signIn('+256 790 000 010', 'Trust Seller');
    const profile = async () => (await api().get(`/api/users/${seller.user.id}`).expect(200)).body;
    const sum = (p: { trustFactors: { points: number }[] }) => p.trustFactors.reduce((n, f) => n + f.points, 0);

    let p = await profile();
    expect(p.trustScore).toBe(50);
    expect(sum(p)).toBe(50);

    // A moderator takedown costs 10; restoring gives it back.
    const created = await api()
      .post('/api/listings')
      .set(bearer(seller.token))
      .send({ category: 'FOR_SALE', title: 'Trust test item', description: 'Something to take down.', currency: 'UGX', city: 'Kampala' })
      .expect(201);
    const mod = await signIn('+256 790 000 004', 'Test Moderator');
    await api().patch(`/api/listings/${created.body.id}`).set(bearer(mod.token)).send({ status: 'REMOVED' }).expect(200);
    p = await profile();
    expect(p.trustScore).toBe(40);
    expect(p.trustFactors.map((f: { label: string }) => f.label)).toContain('1 listing taken down by Sokoni');
    await api().patch(`/api/listings/${created.body.id}`).set(bearer(mod.token)).send({ status: 'ACTIVE' }).expect(200);
    expect((await profile()).trustScore).toBe(50);
  });
});

describe('moderation console', () => {
  it('queues reports by listing, acts on them, and keeps an audit log', async () => {
    const seller = await signIn('+256 790 000 020', 'Console Seller');
    const r1 = await signIn('+256 790 000 021', 'Reporter One');
    const r2 = await signIn('+256 790 000 022', 'Reporter Two');
    const mod = await signIn('+256 790 000 004', 'Test Moderator');
    await prisma.user.update({ where: { id: mod.user.id }, data: { role: 'MODERATOR' } });

    const make = async (title: string) =>
      (
        await api()
          .post('/api/listings')
          .set(bearer(seller.token))
          .send({ category: 'FOR_SALE', title, description: 'Pay a deposit to reserve it.', currency: 'UGX', city: 'Kampala' })
          .expect(201)
      ).body.id as string;
    const scam = await make('Console scam listing');
    const fine = await make('Console fine listing');

    await api().post(`/api/listings/${scam}/reports`).set(bearer(r1.token)).send({ reason: 'scam' }).expect(201);
    await api().post(`/api/listings/${scam}/reports`).set(bearer(r2.token)).send({ reason: 'scam', details: 'Asked for a deposit' }).expect(201);
    await api().post(`/api/listings/${fine}/reports`).set(bearer(r1.token)).send({ reason: 'duplicate' }).expect(201);

    // Staff only.
    await api().get('/api/admin/reports').set(bearer(r1.token)).expect(403);

    const queue = (await api().get('/api/admin/reports').set(bearer(mod.token)).expect(200)).body;
    const mine = queue.filter((q: { listing: { id: string } }) => [scam, fine].includes(q.listing.id));
    expect(mine.map((q: { listing: { id: string } }) => q.listing.id)).toEqual([scam, fine]);
    expect(mine[0]).toMatchObject({ reportCount: 2, reasons: [{ reason: 'scam', count: 2 }] });

    await api().post(`/api/admin/listings/${scam}/takedown`).set(bearer(mod.token)).send({ note: 'Deposit scam' }).expect(200);
    await api().post(`/api/admin/reports/${fine}/dismiss`).set(bearer(mod.token)).send({}).expect(200);
    await api().post(`/api/admin/reports/${fine}/dismiss`).set(bearer(mod.token)).send({}).expect(404);

    const open = (await api().get('/api/admin/reports').set(bearer(mod.token)).expect(200)).body;
    expect(open.some((q: { listing: { id: string } }) => [scam, fine].includes(q.listing.id))).toBe(false);
    const actioned = (await api().get('/api/admin/reports').query({ status: 'ACTIONED' }).set(bearer(mod.token)).expect(200)).body;
    expect(actioned.find((q: { listing: { id: string } }) => q.listing.id === scam)).toMatchObject({ reportCount: 2 });

    const down = (await api().get('/api/admin/listings/taken-down').set(bearer(mod.token)).expect(200)).body;
    expect(down.map((l: { id: string }) => l.id)).toContain(scam);
    await api().post(`/api/admin/listings/${scam}/restore`).set(bearer(mod.token)).send({ note: 'Seller proved stock' }).expect(200);

    const audit = (await api().get('/api/admin/audit').set(bearer(mod.token)).expect(200)).body;
    expect(audit.slice(0, 3).map((a: { action: string }) => a.action)).toEqual(['RESTORE', 'DISMISS_REPORTS', 'TAKEDOWN']);
    expect(audit[2]).toMatchObject({ targetId: scam, targetLabel: 'Console scam listing', note: 'Deposit scam', actor: { id: mod.user.id } });
  });
});

describe('chat safety', () => {
  it('flags scam patterns, and a block stops messages both ways', async () => {
    const buyer = await signIn('+256 790 000 030', 'Safety Buyer');
    const tunde = await signIn('+234 810 552 6671');
    const chat = (await api().post('/api/conversations').set(bearer(buyer.token)).send({ withUserId: 'u4', listingId: 'l12' }).expect(200)).body;

    const sent = await api().post(`/api/conversations/${chat.id}/messages`).set(bearer(tunde.token)).send({ body: 'Send a deposit first and I will hold them' }).expect(201);
    expect(sent.body.warnings).toEqual(['UPFRONT_PAYMENT']);
    const thread = (await api().get(`/api/conversations/${chat.id}`).set(bearer(buyer.token)).expect(200)).body;
    expect(thread.messages.at(-1).warnings).toEqual(['UPFRONT_PAYMENT']);
    expect(thread).toMatchObject({ canReply: true, blockedByMe: false });

    await api().put(`/api/me/blocks/${buyer.user.id}`).set(bearer(buyer.token)).expect(400);
    await api().put('/api/me/blocks/u4').set(bearer(buyer.token)).expect(204);
    await api().put('/api/me/blocks/u4').set(bearer(buyer.token)).expect(204);

    // Neither side can write while it stands; the blocked side isn't told why.
    const mine = await api().post(`/api/conversations/${chat.id}/messages`).set(bearer(buyer.token)).send({ body: 'hello?' }).expect(403);
    expect(mine.body.message).toMatch(/Unblock/);
    const theirs = await api().post(`/api/conversations/${chat.id}/messages`).set(bearer(tunde.token)).send({ body: 'still there?' }).expect(403);
    expect(theirs.body.message).toBe("You can't message this person");
    await api().post('/api/conversations').set(bearer(tunde.token)).send({ withUserId: buyer.user.id }).expect(403);

    const fromTunde = (await api().get(`/api/conversations/${chat.id}`).set(bearer(tunde.token)).expect(200)).body;
    expect(fromTunde).toMatchObject({ canReply: false, blockedByMe: false });
    const list = (await api().get('/api/me/blocks').set(bearer(buyer.token)).expect(200)).body;
    expect(list.map((b: { user: { id: string } }) => b.user.id)).toEqual(['u4']);

    await api().delete('/api/me/blocks/u4').set(bearer(buyer.token)).expect(204);
    await api().post(`/api/conversations/${chat.id}/messages`).set(bearer(buyer.token)).send({ body: 'Sorry, back again' }).expect(201);
  });
});

describe('shop WhatsApp number', () => {
  it('moves only after the new number confirms a code', async () => {
    const seller = await signIn('+256 790 000 040', 'WhatsApp Seller');
    const shop = (
      await api()
        .post('/api/storefronts')
        .set(bearer(seller.token))
        .send({ name: 'WhatsApp Test Shop', whatsappNumber: '+256 790 000 040', category: 'Electronics', city: 'Kampala, Uganda' })
        .expect(201)
    ).body;
    const path = `/api/storefronts/${shop.id}`;

    // A plain edit can't redirect orders to an unproven number.
    const refused = await api().patch(path).set(bearer(seller.token)).send({ whatsappNumber: '+256 790 000 041' }).expect(400);
    expect(refused.body.code).toBe('WHATSAPP_NEEDS_CONFIRMATION');

    const sent = await api().post(`${path}/whatsapp/request`).set(bearer(seller.token)).send({ whatsappNumber: '+256 790 000 041' }).expect(200);
    expect(sent.body).toMatchObject({ sent: true, whatsappNumber: '+256790000041' });
    await api().post(`${path}/whatsapp/confirm`).set(bearer(seller.token)).send({ whatsappNumber: '+256 790 000 041', code: sent.body.devCode === '111111' ? '222222' : '111111' }).expect(400);
    const moved = await api().post(`${path}/whatsapp/confirm`).set(bearer(seller.token)).send({ whatsappNumber: '+256 790 000 041', code: sent.body.devCode }).expect(200);
    expect(moved.body.whatsappNumber).toBe('+256790000041');

    // Back to the owner's own sign-in number needs no code; nor does saving the same number.
    await api().patch(path).set(bearer(seller.token)).send({ whatsappNumber: '+256 790 000 040' }).expect(200);
    const again = await api().post(`${path}/whatsapp/request`).set(bearer(seller.token)).send({ whatsappNumber: '+256 790 000 040' }).expect(400);
    expect(again.body.code).toBe('NO_CONFIRMATION_NEEDED');
  });
});

describe('alerts', () => {
  it('notifies saved searches about new matches, and savers about price drops', async () => {
    const buyer = await signIn('+256 790 000 050', 'Alert Buyer');
    const seller = await signIn('+256 790 000 051', 'Alert Seller');
    const inbox = async () => (await api().get('/api/me/notifications').set(bearer(buyer.token)).expect(200)).body;
    const until = async (check: (n: { items: { kind: string; title: string; body: string; href: string }[]; unread: number }) => boolean) => {
      for (let i = 0; i < 20; i++) {
        const n = await inbox();
        if (check(n)) return n;
        await new Promise((r) => setTimeout(r, 100));
      }
      return inbox();
    };

    await api().post('/api/me/saved-searches').set(bearer(buyer.token)).send({}).expect(400);
    const saved = await api().post('/api/me/saved-searches').set(bearer(buyer.token)).send({ q: 'vespa', category: 'FOR_SALE', city: 'Kampala' }).expect(201);
    expect(saved.body.label).toBe('“vespa” in For Sale, Kampala');
    const again = await api().post('/api/me/saved-searches').set(bearer(buyer.token)).send({ q: 'vespa', category: 'FOR_SALE', city: 'Kampala' }).expect(201);
    expect(again.body.id).toBe(saved.body.id);

    const post = (title: string, city: string) =>
      api()
        .post('/api/listings')
        .set(bearer(seller.token))
        .send({ category: 'FOR_SALE', title, description: 'Runs well, papers in order.', price: 4_000_000, currency: 'UGX', city });
    await post('Vespa scooter, red', 'Entebbe').expect(201); // wrong city: no alert
    const match = (await post('Vespa scooter, blue', 'Kampala').expect(201)).body;

    let n = await until((x) => x.items.length > 0);
    expect(n.unread).toBe(1);
    expect(n.items[0]).toMatchObject({ kind: 'NEW_MATCH', title: 'New for “vespa” in For Sale, Kampala', href: `/listing/${match.id}` });

    // Price drop on something saved; a rise says nothing.
    await api().put(`/api/me/saved/${match.id}`).set(bearer(buyer.token)).expect(204);
    await api().patch(`/api/listings/${match.id}`).set(bearer(seller.token)).send({ price: 4_500_000 }).expect(200);
    await api().patch(`/api/listings/${match.id}`).set(bearer(seller.token)).send({ price: 3_600_000 }).expect(200);
    n = await until((x) => x.items.some((i) => i.kind === 'PRICE_DROP'));
    expect(n.items.filter((i: { kind: string }) => i.kind === 'PRICE_DROP')).toHaveLength(1);
    expect(n.items[0]).toMatchObject({ kind: 'PRICE_DROP', body: 'Now UGX 3,600,000, was UGX 4,500,000.' });

    expect((await api().get('/api/me/notifications/unread-count').set(bearer(buyer.token)).expect(200)).body).toEqual({ unread: 2 });
    await api().post('/api/me/notifications/read').set(bearer(buyer.token)).send({}).expect(204);
    expect((await inbox()).unread).toBe(0);

    await api().delete(`/api/me/saved-searches/${saved.body.id}`).set(bearer(buyer.token)).expect(204);
    await api().delete(`/api/me/saved-searches/${saved.body.id}`).set(bearer(buyer.token)).expect(404);
  });
});

describe('near me', () => {
  it('finds listings within a radius, nearest first, and places new ones by city', async () => {
    const near = (await api().get('/api/listings').query({ lat: 6.52, lng: 3.38, radiusKm: 25, sort: 'distance', limit: 50 }).expect(200)).body;
    expect(near.total).toBeGreaterThan(0);
    expect(near.items.every((l: { location: { city: string } }) => l.location.city === 'Lagos')).toBe(true);
    const km = near.items.map((l: { distanceKm: number }) => l.distanceKm);
    expect(km).toEqual([...km].sort((a: number, b: number) => a - b));
    expect(km.every((d: number) => d <= 25)).toBe(true);

    await api().get('/api/listings').query({ sort: 'distance' }).expect(400);
    await api().get('/api/listings').query({ lat: 6.52 }).expect(400);

    const seller = await signIn('+256 790 000 060', 'Near Seller');
    const posted = (
      await api()
        .post('/api/listings')
        .set(bearer(seller.token))
        .send({ category: 'FOR_SALE', title: 'Bicycle, 21 gears', description: 'Serviced last month, new tyres.', currency: 'UGX', city: 'kampala' })
        .expect(201)
    ).body;
    expect(posted.location).toMatchObject({ country: 'Uganda', lat: 0.3476, lng: 32.5825 });
    const kampala = (await api().get('/api/listings').query({ lat: 0.35, lng: 32.58, radiusKm: 10 }).expect(200)).body;
    expect(kampala.items.map((l: { id: string }) => l.id)).toContain(posted.id);
  });
});

describe('offers', () => {
  it('makes, counters, answers and withdraws offers on the chat listing', async () => {
    const buyer = await signIn('+256 790 000 050', 'Offer Buyer');
    const tunde = await signIn('+234 810 552 6671');
    const chat = (await api().post('/api/conversations').set(bearer(buyer.token)).send({ withUserId: 'u4', listingId: 'l12' }).expect(200)).body;
    const currency = chat.listing.currency as string;
    const offer = (id: string, token: string, amount: number) =>
      api().post(`/api/conversations/${id}/offers`).set(bearer(token)).send({ amount });
    const answer = (msg: string, token: string, status: string) =>
      api().put(`/api/conversations/${chat.id}/offers/${msg}`).set(bearer(token)).send({ status });

    await offer(chat.id, buyer.token, 0).expect(400);
    const first = (await offer(chat.id, buyer.token, 40000).expect(201)).body;
    expect(first.offer).toEqual({ amount: 40000, currency, status: 'PENDING' });
    expect(first.body).toMatch(/^Offered .*40,000/);

    // You can't accept your own; the seller's counter withdraws the pending one.
    await answer(first.id, buyer.token, 'ACCEPTED').expect(403);
    const counter = (await offer(chat.id, tunde.token, 45000).expect(201)).body;
    let thread = (await api().get(`/api/conversations/${chat.id}`).set(bearer(buyer.token)).expect(200)).body;
    expect(thread.messages.find((m: { id: string }) => m.id === first.id).offer.status).toBe('WITHDRAWN');
    await answer(first.id, tunde.token, 'ACCEPTED').expect(400);

    // Only the offerer withdraws; the other person accepts, which posts a message.
    await answer(counter.id, buyer.token, 'WITHDRAWN').expect(403);
    const accepted = (await answer(counter.id, buyer.token, 'ACCEPTED').expect(200)).body;
    expect(accepted.offer.status).toBe('ACCEPTED');
    thread = (await api().get(`/api/conversations/${chat.id}`).set(bearer(tunde.token)).expect(200)).body;
    expect(thread.messages.at(-1)).toMatchObject({ senderId: buyer.user.id, body: expect.stringMatching(/^Accepted your offer/) });
    expect(thread.lastMessage.body).toMatch(/^Accepted/);
    await answer(counter.id, buyer.token, 'DECLINED').expect(400);

    // Withdrawing posts nothing.
    const again = (await offer(chat.id, buyer.token, 42000).expect(201)).body;
    expect((await answer(again.id, buyer.token, 'WITHDRAWN').expect(200)).body.offer.status).toBe('WITHDRAWN');
    thread = (await api().get(`/api/conversations/${chat.id}`).set(bearer(buyer.token)).expect(200)).body;
    expect(thread.messages.at(-1).id).toBe(again.id);

    // Not in someone else's chat, and only in chats about a listing.
    const stranger = await signIn('+256 790 000 051', 'Offer Stranger');
    await offer(chat.id, stranger.token, 1000).expect(403);
    const plain = (await api().post('/api/conversations').set(bearer(stranger.token)).send({ withUserId: 'u4' }).expect(200)).body;
    await offer(plain.id, stranger.token, 1000).expect(400);
  });
});

describe('shop images', () => {
  it('sets and clears the logo and cover', async () => {
    const seller = await signIn('+256 790 000 060', 'Logo Seller');
    const shop = (await api().post('/api/storefronts').set(bearer(seller.token)).send({ name: 'Logo Test Shop', whatsappNumber: '+256 790 000 060', category: 'General', city: 'Kampala' }).expect(201)).body;
    const patch = (body: object) => api().patch(`/api/storefronts/${shop.id}`).set(bearer(seller.token)).send(body);

    await patch({ logoUrl: 'https://tracker.example/pixel.gif' }).expect(400);
    expect((await patch({ logoUrl: PHOTO, coverUrl: PHOTO }).expect(200)).body).toMatchObject({ logoUrl: PHOTO, coverUrl: PHOTO });
    const cleared = (await patch({ logoUrl: null }).expect(200)).body;
    expect(cleared.logoUrl).toBeUndefined();
    expect(cleared.coverUrl).toBe(PHOTO);
  });
});

describe('shop stats and bulk import', () => {
  it('counts each visitor once a day, skips the owner, and shows the owner the numbers', async () => {
    const seller = await signIn('+256 790 000 070', 'Stats Seller');
    const visitor = await signIn('+256 790 000 071', 'Stats Visitor');
    const shop = (await api().post('/api/storefronts').set(bearer(seller.token)).send({ name: 'Stats Test Shop', whatsappNumber: '+256 790 000 070', category: 'General', city: 'Kampala' }).expect(201)).body;
    const event = (kind: string, token?: string) => {
      const req = api().post(`/api/storefronts/${shop.id}/events`).send({ kind });
      return token ? req.set(bearer(token)) : req;
    };

    await event('CLICK').expect(400);
    await api().post('/api/storefronts/nope/events').send({ kind: 'VIEW' }).expect(404);
    await event('VIEW', visitor.token).expect(204);
    await event('VIEW', visitor.token).expect(204); // a reload: not counted again
    await event('VIEW').expect(204); // someone signed out
    await event('VIEW', seller.token).expect(204); // the owner: not counted
    await event('WHATSAPP_TAP', visitor.token).expect(204);

    await api().get(`/api/storefronts/${shop.id}/stats`).set(bearer(visitor.token)).expect(403);
    const stats = (await api().get(`/api/storefronts/${shop.id}/stats`).query({ days: 7 }).set(bearer(seller.token)).expect(200)).body;
    expect(stats.days).toHaveLength(7);
    expect(stats.totals).toEqual({ views: 2, whatsappTaps: 1 });
    expect(stats.days.at(-1)).toMatchObject({ day: new Date().toISOString().slice(0, 10), views: 2, whatsappTaps: 1 });
    expect(stats.followers).toBe(0);
  });

  it('adds products in bulk, all or nothing', async () => {
    const seller = await signIn('+256 790 000 070', 'Stats Seller');
    const shop = (await api().get('/api/me/storefront').set(bearer(seller.token)).expect(200)).body;
    const row = (i: number) => ({ title: `Bulk item ${i}`, price: 1000 + i, currency: 'UGX', category: 'General', description: 'Imported from a spreadsheet.' });
    const bulk = (products: object[]) => api().post(`/api/storefronts/${shop.id}/products/bulk`).set(bearer(seller.token)).send({ products });

    await bulk([]).expect(400);
    await bulk([row(1), { ...row(2), price: -5 }]).expect(400);
    await bulk(Array.from({ length: 101 }, (_, i) => row(i))).expect(400);
    let catalog = (await api().get(`/api/storefronts/${shop.slug}/products`).expect(200)).body;
    expect(catalog).toHaveLength(0);

    expect((await bulk([row(1), row(2), row(3)]).expect(201)).body).toEqual({ created: 3 });
    catalog = (await api().get(`/api/storefronts/${shop.slug}/products`).expect(200)).body;
    expect(catalog.map((p: { title: string }) => p.title).sort()).toEqual(['Bulk item 1', 'Bulk item 2', 'Bulk item 3']);
    const other = await signIn('+256 790 000 071', 'Stats Visitor');
    await api().post(`/api/storefronts/${shop.id}/products/bulk`).set(bearer(other.token)).send({ products: [row(9)] }).expect(403);
  });
});

describe('live updates', () => {
  it('streams a chat event to the other person when a message is sent', async () => {
    const buyer = await signIn('+256 790 000 080', 'Live Buyer');
    const tunde = await signIn('+234 810 552 6671');
    const chat = (await api().post('/api/conversations').set(bearer(buyer.token)).send({ withUserId: 'u4', listingId: 'l12' }).expect(200)).body;

    await api().get('/api/me/events').expect(401);
    const server = app.getHttpServer();
    if (!server.listening) await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as { port: number };
    const abort = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/api/me/events`, { headers: bearer(tunde.token), signal: abort.signal });
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);

    const reader = res.body!.getReader();
    const received = (async () => {
      let text = '';
      while (!text.includes('event: chat')) text += new TextDecoder().decode((await reader.read()).value);
      return text;
    })();
    await api().post(`/api/conversations/${chat.id}/messages`).set(bearer(buyer.token)).send({ body: 'Are you there?' }).expect(201);
    const text = await received;
    expect(text).toContain(`"conversationId":"${chat.id}"`);
    abort.abort();
  });
});

describe('SMS spend watch', () => {
  it('counts the texts sent each day, for admins only', async () => {
    const admin = await signIn('+254 700 000 001');
    const user = await signIn('+256 790 000 090', 'SMS User');
    const before = (await api().get('/api/admin/sms/usage').set(bearer(admin.token)).expect(200)).body;
    expect(before).toMatchObject({ provider: 'log', alertAt: 1000, cap: 0, unitCost: null });
    expect(before.days).toHaveLength(14);

    await api().post('/api/auth/otp/request').send({ phone: '+256 790 000 091' }).expect(200);
    const after = (await api().get('/api/admin/sms/usage').query({ days: 3 }).set(bearer(admin.token)).expect(200)).body;
    expect(after.days).toHaveLength(3);
    expect(after.days.at(-1).sent).toBe(before.days.at(-1).sent + 1);

    await api().get('/api/admin/sms/usage').set(bearer(user.token)).expect(403);
  });
});

describe('sessions', () => {
  const login = async (phone: string, device: string) => {
    // Skip the 30-second resend cooldown: this test signs the same number in three times.
    await prisma.otpCode.deleteMany({ where: { phone: normalizePhone(phone) } });
    const sent = await api().post('/api/auth/otp/request').send({ phone }).expect(200);
    return (await api().post('/api/auth/otp/verify').send({ phone, code: sent.body.devCode, name: 'Session Tester', device }).expect(200)).body;
  };

  it('rotates refresh tokens, spots a reused one, and signs out everywhere', async () => {
    const phone = '+256 790 000 100';
    const first = await login(phone, 'Chrome on Android');
    expect(first).toMatchObject({ tokenType: 'Bearer', expiresIn: expect.any(Number) });
    expect(first.refreshToken).toEqual(expect.any(String));

    // Rotation: a new pair; the old token still works inside the grace window, without a new refresh token.
    const second = (await api().post('/api/auth/refresh').send({ refreshToken: first.refreshToken }).expect(200)).body;
    expect(second.refreshToken).not.toBe(first.refreshToken);
    const grace = (await api().post('/api/auth/refresh').send({ refreshToken: first.refreshToken }).expect(200)).body;
    expect(grace.refreshToken).toBeUndefined();
    await api().get('/api/me').set(bearer(grace.accessToken)).expect(200);

    // After the grace window, the old token is treated as stolen and the session ends.
    await prisma.session.updateMany({ where: { userId: first.user.id }, data: { rotatedAt: new Date(Date.now() - 120_000) } });
    await api().post('/api/auth/refresh').send({ refreshToken: first.refreshToken }).expect(401);
    await api().post('/api/auth/refresh').send({ refreshToken: second.refreshToken }).expect(401);
    await api().get('/api/me').set(bearer(second.accessToken)).expect(401);

    // Two devices; one signs the other out, then signs out everywhere.
    const phoneA = await login(phone, 'Phone');
    const laptop = await login(phone, 'Laptop');
    const list = (await api().get('/api/me/sessions').set(bearer(laptop.accessToken)).expect(200)).body;
    expect(list.map((s: { device: string; current: boolean }) => [s.device, s.current])).toEqual([
      ['Laptop', true],
      ['Phone', false],
    ]);
    await api().delete(`/api/me/sessions/${list[1].id}`).set(bearer(laptop.accessToken)).expect(204);
    await api().get('/api/me').set(bearer(phoneA.accessToken)).expect(401);
    await api().post('/api/auth/refresh').send({ refreshToken: phoneA.refreshToken }).expect(401);

    await api().post('/api/auth/logout-all').set(bearer(laptop.accessToken)).expect(204);
    await api().get('/api/me').set(bearer(laptop.accessToken)).expect(401);
    await api().post('/api/auth/refresh').send({ refreshToken: laptop.refreshToken }).expect(401);

    // Signing out one device is idempotent.
    await api().post('/api/auth/logout').send({ refreshToken: laptop.refreshToken }).expect(204);
  });
});

describe('product page', () => {
  it('returns a product with the shop that sells it', async () => {
    const shop = (await api().get('/api/storefronts').expect(200)).body.items[0];
    const [product] = (await api().get(`/api/storefronts/${shop.slug}/products`).expect(200)).body;
    const one = (await api().get(`/api/products/${product.id}`).expect(200)).body;
    expect(one).toMatchObject({ id: product.id, title: product.title, storefront: { id: shop.id, slug: shop.slug } });
    await api().get('/api/products/nope').expect(404);
  });
});

describe('editing my profile', () => {
  it('changes name, email and photo, and can remove the email and photo again', async () => {
    const me = await signIn('+256 790 000 110', 'Profile Editor');
    const patch = (body: object) => api().patch('/api/me').set(bearer(me.token)).send(body);
    await patch({ name: 'X' }).expect(400);
    await patch({ avatarUrl: 'https://tracker.example/me.jpg' }).expect(400);
    expect((await patch({ name: '  Profile Edited ', email: 'Edited@Example.com', avatarUrl: PHOTO }).expect(200)).body).toMatchObject({
      name: 'Profile Edited',
      email: 'edited@example.com',
      avatarUrl: PHOTO,
    });
    const cleared = (await patch({ email: null, avatarUrl: null }).expect(200)).body;
    expect(cleared.email).toBeUndefined();
    expect(cleared.avatarUrl).toBeUndefined();
  });
});

describe('category counts', () => {
  it('stay exact right after a post, despite the cache', async () => {
    const seller = await signIn('+256 790 000 120', 'Count Seller');
    const count = async () => (await api().get('/api/categories').expect(200)).body.find((c: { key: string }) => c.key === 'GIGS').liveCount as number;
    const before = await count();
    await count(); // now cached
    const posted = (await api().post('/api/listings').set(bearer(seller.token)).send({ category: 'GIGS', title: 'Count check gig', description: 'Checking the category count.', currency: 'UGX', city: 'Kampala' }).expect(201)).body;
    expect(await count()).toBe(before + 1);
    await api().patch(`/api/listings/${posted.id}`).set(bearer(seller.token)).send({ status: 'REMOVED' }).expect(200);
    expect(await count()).toBe(before);
  });
});

describe('SMS pumping through WhatsApp-number changes', () => {
  it('caps the confirmation codes one account can send to other numbers in a day', async () => {
    const seller = await signIn('+256 790 000 130', 'Pumping Seller');
    const shop = (await api().post('/api/storefronts').set(bearer(seller.token)).send({ name: 'Pump Test Shop', whatsappNumber: '+256 790 000 130', category: 'General', city: 'Kampala' }).expect(201)).body;
    const ask = (n: number) => api().post(`/api/storefronts/${shop.id}/whatsapp/request`).set(bearer(seller.token)).send({ whatsappNumber: `+256 791 000 ${String(100 + n)}` });
    // Each request names a different number, so the per-number limits never trigger.
    for (let n = 0; n < 5; n++) await ask(n).expect(200);
    const sixth = await ask(5).expect(429);
    expect(sixth.body.message).toMatch(/5 confirmation codes today/);
  });
});

describe('web push', () => {
  it('publishes its key, and accepts subscriptions only to real push services', async () => {
    const config = await api().get('/api/push/config').expect(200);
    expect(config.body.enabled).toBe(true);
    expect(config.body.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);

    const person = await signIn('+256 790 000 140', 'Push Person');
    const keys = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) };
    const sub = (endpoint: string) => api().post('/api/me/push-subscriptions').set(bearer(person.token)).send({ endpoint, keys });
    await api().post('/api/me/push-subscriptions').send({ endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys }).expect(401);
    // The server POSTs to the endpoint: anything but a push service would be server-side request forgery.
    for (const bad of [
      'http://fcm.googleapis.com/fcm/send/x',
      'https://169.254.169.254/latest',
      'https://localhost:4000/api',
      'https://fcm.googleapis.com.evil.example/x',
      'https://user:pw@fcm.googleapis.com/x',
    ]) {
      await sub(bad).expect(400);
    }
    await sub('https://fcm.googleapis.com/fcm/send/abc123').expect(200, { subscribed: true });
    await sub('https://updates.push.services.mozilla.com/wpush/v2/abc').expect(200);
    expect(await prisma.pushSubscription.count({ where: { userId: person.user.id } })).toBe(2);
    await api().delete('/api/me/push-subscriptions').set(bearer(person.token)).send({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc123' }).expect(204);
    expect(await prisma.pushSubscription.count({ where: { userId: person.user.id } })).toBe(1);

    // Signing out everywhere stops notifications to every device.
    await api().post('/api/auth/logout-all').set(bearer(person.token)).expect(204);
    sessions.delete('+256 790 000 140');
    expect(await prisma.pushSubscription.count({ where: { userId: person.user.id } })).toBe(0);
  });
});

describe('meet-ups and verified purchases', () => {
  it('suggests, answers and cancels meet-ups, then turns a review into a verified purchase', async () => {
    const seller = await signIn('+256 790 000 150', 'Meetup Seller');
    const buyer = await signIn('+256 790 000 151', 'Meetup Buyer');
    const outsider = await signIn('+256 790 000 152', 'Not In It');
    const listing = (
      await api()
        .post('/api/listings')
        .set(bearer(seller.token))
        .send({ category: 'FOR_SALE', title: 'Meetup test bicycle', description: 'A bicycle to meet about.', price: 300000, currency: 'UGX', city: 'Kampala' })
        .expect(201)
    ).body;
    const chat = (await api().post('/api/conversations').set(bearer(buyer.token)).send({ withUserId: seller.user.id, listingId: listing.id }).expect(200)).body;
    await api().post(`/api/conversations/${chat.id}/messages`).set(bearer(buyer.token)).send({ body: 'Can I see it?' }).expect(201);
    await api().post(`/api/conversations/${chat.id}/messages`).set(bearer(seller.token)).send({ body: 'Yes.' }).expect(201);

    const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
    const propose = (token: string, at: string, place = 'Acacia Mall, main entrance') =>
      api().post(`/api/conversations/${chat.id}/meetups`).set(bearer(token)).send({ at, place });
    await propose(buyer.token, new Date(Date.now() + 60_000).toISOString()).expect(400); // too soon
    await propose(buyer.token, inHours(24 * 90)).expect(400); // too far
    await propose(outsider.token, inHours(5)).expect(403);
    const first = (await propose(buyer.token, inHours(5)).expect(201)).body;
    expect(first.meetup).toMatchObject({ place: 'Acacia Mall, main entrance', status: 'PROPOSED' });
    // A new suggestion replaces one still waiting.
    const second = (await propose(seller.token, inHours(6), 'Garden City, food court').expect(201)).body;
    const thread = (await api().get(`/api/conversations/${chat.id}/messages`).set(bearer(buyer.token)).expect(200)).body;
    expect(thread.find((m: { id: string }) => m.id === first.id).meetup.status).toBe('CANCELLED');

    const answer = (token: string, id: string, status: string) => api().put(`/api/conversations/${chat.id}/meetups/${id}`).set(bearer(token)).send({ status });
    await answer(seller.token, second.id, 'ACCEPTED').expect(403); // not your own
    expect((await answer(buyer.token, second.id, 'ACCEPTED').expect(200)).body.meetup.status).toBe('ACCEPTED');
    await answer(buyer.token, second.id, 'DECLINED').expect(400);
    expect((await answer(seller.token, second.id, 'CANCELLED').expect(200)).body.meetup.status).toBe('CANCELLED');

    // Marking sold: only to someone who chatted about it.
    const buyers = (await api().get(`/api/listings/${listing.id}/buyers`).set(bearer(seller.token)).expect(200)).body;
    expect(buyers.map((b: { id: string }) => b.id)).toEqual([buyer.user.id]);
    await api().get(`/api/listings/${listing.id}/buyers`).set(bearer(buyer.token)).expect(403);
    await api().post(`/api/listings/${listing.id}/sold`).set(bearer(seller.token)).send({ buyerId: outsider.user.id }).expect(400);
    await api().post(`/api/listings/${listing.id}/sold`).set(bearer(buyer.token)).send({ buyerId: buyer.user.id }).expect(403);
    const sold = (await api().post(`/api/listings/${listing.id}/sold`).set(bearer(seller.token)).send({ buyerId: buyer.user.id }).expect(200)).body;
    expect(sold.status).toBe('SOLD');
    await vi.waitFor(async () => {
      const notes = (await api().get('/api/me/notifications').set(bearer(buyer.token)).expect(200)).body.items;
      expect(notes[0]).toMatchObject({ kind: 'SOLD_TO_YOU', href: `/profile/${seller.user.id}?review=1` });
    });

    await api().post(`/api/users/${seller.user.id}/reviews`).set(bearer(buyer.token)).send({ rating: 5, comment: 'As described.' }).expect(201);
    const reviews = (await api().get(`/api/users/${seller.user.id}/reviews`).expect(200)).body;
    expect(reviews[0]).toMatchObject({ fromUserId: buyer.user.id, verifiedPurchase: true });
  });
});

describe('my data', () => {
  it('exports everything about me, and deletes my account while chat partners keep their history', async () => {
    const leaver = await signIn('+256 790 000 160', 'Leaving Person');
    const partner = await signIn('+256 790 000 161', 'Chat Partner');
    const upload = (await api().post('/api/uploads').set(bearer(leaver.token)).attach('file', PNG, 'p.png').expect(201)).body;
    const listing = (
      await api()
        .post('/api/listings')
        .set(bearer(leaver.token))
        .send({ category: 'FOR_SALE', title: 'Leaving soon lamp', description: 'A lamp from someone leaving.', price: 5000, currency: 'UGX', city: 'Kampala', images: [upload.path] })
        .expect(201)
    ).body;
    const chat = (await api().post('/api/conversations').set(bearer(partner.token)).send({ withUserId: leaver.user.id, listingId: listing.id }).expect(200)).body;
    await api().post(`/api/conversations/${chat.id}/messages`).set(bearer(partner.token)).send({ body: 'Is the lamp still there?' }).expect(201);
    await api().post(`/api/conversations/${chat.id}/messages`).set(bearer(leaver.token)).send({ body: 'Yes, until Friday.' }).expect(201);

    const exported = await api().get('/api/me/export').set(bearer(leaver.token)).expect(200);
    expect(exported.headers['content-disposition']).toContain('attachment');
    expect(exported.body.profile).toMatchObject({ name: 'Leaving Person', phone: normalizePhone('+256 790 000 160') });
    expect(exported.body.listings.map((l: { title: string }) => l.title)).toContain('Leaving soon lamp');
    expect(exported.body.messagesSent.map((m: { body: string }) => m.body)).toEqual(['Yes, until Friday.']);
    // Other people's messages are not part of my export.
    expect(JSON.stringify(exported.body)).not.toContain('Is the lamp still there?');

    await api().delete('/api/me').set(bearer(leaver.token)).send({ confirm: 'yes' }).expect(400);
    const staff = await signIn('+234 800 000 0001');
    await api().delete('/api/me').set(bearer(staff.token)).send({ confirm: 'DELETE' }).expect(403);
    await api().delete('/api/me').set(bearer(leaver.token)).send({ confirm: 'DELETE' }).expect(204);
    sessions.delete('+256 790 000 160');

    await api().get('/api/me').set(bearer(leaver.token)).expect(401);
    await api().get(`/api/users/${leaver.user.id}`).expect(404);
    await api().get(`/api/listings/${listing.id}`).expect(404);
    await api().get(upload.path).expect(404);
    const inbox = (await api().get('/api/conversations').set(bearer(partner.token)).expect(200)).body;
    const kept = inbox.find((c: { id: string }) => c.id === chat.id);
    expect(kept).toMatchObject({ withUser: { name: 'Deleted account' }, canReply: false });
    expect(kept.withUser.phone).toBeUndefined();
    await api().post(`/api/conversations/${chat.id}/messages`).set(bearer(partner.token)).send({ body: 'Hello?' }).expect(403);

    // The number is free again: signing in with it starts a new, empty account.
    await prisma.otpCode.deleteMany({ where: { phone: normalizePhone('+256 790 000 160') } });
    const again = await signIn('+256 790 000 160', 'Back Again');
    expect(again.isNewUser).toBe(true);
    expect(again.user.id).not.toBe(leaver.user.id);
  });
});

describe('staff tools', () => {
  it('lets admins change roles (not their own, not the last admin), logged', async () => {
    const admin = await signIn('+234 800 000 0001');
    const member = await signIn('+256 790 000 170', 'Future Moderator');
    await api().get('/api/admin/users').set(bearer(member.token)).expect(403);
    const found = (await api().get('/api/admin/users').query({ q: 'Future Moderator' }).set(bearer(admin.token)).expect(200)).body;
    expect(found).toEqual([expect.objectContaining({ id: member.user.id, role: 'USER' })]);
    const admins = (await api().get('/api/admin/users').query({ role: 'ADMIN' }).set(bearer(admin.token)).expect(200)).body;
    expect(admins.every((u: { role: string }) => u.role === 'ADMIN')).toBe(true);

    const change = (token: string, id: string, role: string) => api().patch(`/api/admin/users/${id}/role`).set(bearer(token)).send({ role, note: 'Joined the trust team' });
    await change(member.token, member.user.id, 'ADMIN').expect(403);
    await change(admin.token, admin.user.id, 'USER').expect(403);
    expect((await change(admin.token, member.user.id, 'MODERATOR').expect(200)).body.role).toBe('MODERATOR');
    // Effective at once: the same token now opens the moderation console, but not role management.
    await api().get('/api/admin/reports').set(bearer(member.token)).expect(200);
    await api().get('/api/admin/users').set(bearer(member.token)).expect(403);
    const audit = (await api().get('/api/admin/audit').set(bearer(admin.token)).expect(200)).body;
    expect(audit[0]).toMatchObject({ action: 'CHANGE_ROLE', targetId: member.user.id, note: 'USER → MODERATOR: Joined the trust team' });
    await change(admin.token, member.user.id, 'USER').expect(200);
  });

  it("shows staff one person's record, with the phone number for admins only", async () => {
    const admin = await signIn('+234 800 000 0001');
    const seller = await signIn('+256 790 000 190', 'Case Page Seller');
    const reporter = await signIn('+256 790 000 191', 'Case Page Reporter');
    const mod = await signIn('+256 790 000 192', 'Case Page Moderator');
    await prisma.user.update({ where: { id: mod.user.id }, data: { role: 'MODERATOR' } });
    const post = (title: string) =>
      api()
        .post('/api/listings')
        .set(bearer(seller.token))
        .send({ category: 'FOR_SALE', title, description: 'Case page check.', price: 1000, currency: 'UGX', city: 'Kampala' })
        .expect(201);
    const kept = (await post('Blue bicycle')).body;
    const removed = (await post('Send deposit first')).body;
    await api().post(`/api/listings/${kept.id}/reports`).set(bearer(reporter.token)).send({ reason: 'wrong-category' }).expect(201);
    await api().post(`/api/listings/${removed.id}/reports`).set(bearer(reporter.token)).send({ reason: 'scam' }).expect(201);
    await api().post(`/api/admin/listings/${removed.id}/takedown`).set(bearer(admin.token)).send({ note: 'Deposit scam' }).expect(200);

    const path = `/api/admin/users/${seller.user.id}`;
    await api().get(path).set(bearer(reporter.token)).expect(403);
    await api().get('/api/admin/users/no-such-person').set(bearer(admin.token)).expect(404);
    const asAdmin = (await api().get(path).set(bearer(admin.token)).expect(200)).body;
    expect(asAdmin).toMatchObject({
      name: 'Case Page Seller',
      phone: expect.stringContaining('256790000190'),
      role: 'USER',
      deleted: false,
      verification: { status: 'NOT_STARTED' },
      listingCounts: { live: 1, takenDown: 1, total: 2 },
      reportsAgainst: { open: 1, actioned: 1, dismissed: 0 },
      reportsFiled: 0,
    });
    expect(asAdmin.listings.map((l: { listing: { id: string } }) => l.listing.id)).toEqual([removed.id, kept.id]);
    expect(asAdmin.listings[0]).toMatchObject({ openReports: 0, takenDownAt: expect.any(String) });
    expect(asAdmin.listings[1]).toMatchObject({ openReports: 1 });
    expect(asAdmin.audit).toEqual([expect.objectContaining({ action: 'TAKEDOWN', targetId: removed.id, note: 'Deposit scam' })]);
    expect(asAdmin).not.toHaveProperty('decisionsMade');

    const asMod = (await api().get(path).set(bearer(mod.token)).expect(200)).body;
    expect(asMod).not.toHaveProperty('phone');
    expect((await api().get(`/api/admin/users/${reporter.user.id}`).set(bearer(mod.token)).expect(200)).body.reportsFiled).toBe(2);
    expect((await api().get(`/api/admin/users/${admin.user.id}`).set(bearer(mod.token)).expect(200)).body.decisionsMade).toBeGreaterThan(0);
  });

  it('finds the same photo posted by different sellers, and reposted titles', async () => {
    const moderator = await signIn('+234 800 000 0001');
    const a = await signIn('+256 790 000 180', 'Original Seller');
    const b = await signIn('+256 790 000 181', 'Copying Seller');
    const upA = (await api().post('/api/uploads').set(bearer(a.token)).attach('file', PNG, 'a.png').expect(201)).body;
    const upB = (await api().post('/api/uploads').set(bearer(b.token)).attach('file', PNG, 'b.png').expect(201)).body;
    const post = (s: Session, title: string, images: string[] = []) =>
      api()
        .post('/api/listings')
        .set(bearer(s.token))
        .send({ category: 'FOR_SALE', title, description: 'Duplicate detection check.', price: 1000, currency: 'UGX', city: 'Kampala', images })
        .expect(201);
    const original = (await post(a, 'Red kettle, as new', [upA.path])).body;
    const copy = (await post(b, 'Kettle for sale cheap', [upB.path])).body;
    const r1 = (await post(b, 'Phone charger!!')).body;
    const r2 = (await post(b, 'phone charger')).body;

    await api().get('/api/admin/duplicates').set(bearer(a.token)).expect(403);
    const groups = (await api().get('/api/admin/duplicates').set(bearer(moderator.token)).expect(200)).body as { reason: string; sameSeller: boolean; listings: { id: string }[] }[];
    const ids = (g: { listings: { id: string }[] }) => g.listings.map((l) => l.id).sort((x, y) => x.localeCompare(y));
    const photo = groups.find((g) => g.listings.some((l) => l.id === original.id))!;
    expect(photo).toMatchObject({ reason: 'SAME_PHOTO', sameSeller: false });
    expect(ids(photo)).toEqual([original.id, copy.id].sort((x, y) => x.localeCompare(y)));
    const repost = groups.find((g) => g.listings.some((l) => l.id === r1.id))!;
    expect(repost).toMatchObject({ reason: 'SAME_TITLE', sameSeller: true });
    expect(ids(repost)).toEqual([r1.id, r2.id].sort((x, y) => x.localeCompare(y)));
  });
});

describe('languages', () => {
  it('writes errors in the language asked for: the web app\'s choice, then the account, then the browser', async () => {
    const missing = () => api().get('/api/listings/no-such-listing');
    expect((await missing().expect(404)).body).toMatchObject({ statusCode: 404, message: 'Listing not found' });
    expect((await missing().set('Accept-Language', 'de-DE,fr;q=0.8').expect(404)).body.message).toBe('Annonce introuvable');
    expect((await missing().set('Accept-Language', 'fr').set('X-Sokoni-Locale', 'sw').expect(404)).body.message).toBe('Tangazo halijapatikana');

    // Refusals from the auth guard and validation messages are translated too, and `code` stays put.
    expect((await api().get('/api/me').set('Accept-Language', 'fr').expect(401)).body.message).toBe('Connectez-vous pour faire ceci');
    const invalid = await api().post('/api/auth/otp/request').set('X-Sokoni-Locale', 'sw').send({ phone: 'abc' }).expect(400);
    expect(invalid.body.message).toContain('Andika namba kamili pamoja na msimbo wa nchi');

    // A signed-in account's saved language wins over the browser's, but not over an explicit choice.
    const person = await signIn('+254 711 000 777', 'Wanjiru Test');
    await api().patch('/api/me').set(bearer(person.token)).send({ locale: 'fr' }).expect(200);
    const gone = () => api().get('/api/conversations/no-such-chat').set(bearer(person.token));
    expect((await gone().set('Accept-Language', 'en').expect(404)).body.message).toBe('Conversation introuvable');
    expect((await gone().set('X-Sokoni-Locale', 'en').expect(404)).body.message).toBe('Conversation not found');
  });

  it('explains trust in the reader\'s language, with stable kinds and the same points', async () => {
    const en = (await api().get('/api/users/u1').expect(200)).body;
    const sw = (await api().get('/api/users/u1').set('X-Sokoni-Locale', 'sw').expect(200)).body;
    type Factor = { kind: string; label: string; points: number };
    expect(sw.trustFactors.map((f: Factor) => [f.kind, f.points])).toEqual(en.trustFactors.map((f: Factor) => [f.kind, f.points]));
    expect(en.trustFactors[0]).toEqual({ kind: 'base', label: 'Starting point for every account', points: 40 });
    expect(sw.trustFactors[0].label).toBe('Mwanzo wa kila akaunti');
    if (en.responseTime) expect(sw.responseTime).not.toBe(en.responseTime);
  });
});
