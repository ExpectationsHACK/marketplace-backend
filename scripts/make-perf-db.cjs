// Builds the perf database: the demo data grown to a realistic size, for
// measuring query plans and response times. Uses a separate database
// (sokoni_perf) on the development server; never touches `sokoni`.
//   npm run db:start   (in another terminal), then
//   node scripts/make-perf-db.cjs
//   DATABASE_URL=postgresql://sokoni:sokoni-dev-only@localhost:5433/sokoni_perf PORT=4100 node dist/main.js
const crypto = require("crypto");
const { execSync } = require("child_process");
const { Client } = require("pg");

const SERVER = process.env.PERF_SERVER ?? "postgresql://sokoni:sokoni-dev-only@localhost:5433";
const URL = `${SERVER}/sokoni_perf`;

const id = () => "p" + crypto.randomBytes(11).toString("hex");
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const NOW = Date.now();
const CITIES = [["Lagos", "Nigeria", 6.5244, 3.3792], ["Abuja", "Nigeria", 9.0765, 7.3986], ["Accra", "Ghana", 5.6037, -0.187], ["Kumasi", "Ghana", 6.6885, -1.6244], ["Nairobi", "Kenya", -1.2921, 36.8219], ["Mombasa", "Kenya", -4.0435, 39.6682], ["Kampala", "Uganda", 0.3476, 32.5825]];
const CATS = ["FOR_SALE", "HOUSING", "JOBS", "SERVICES", "GIGS", "COMMUNITY"];
const WORDS = ["iphone", "samsung", "sofa", "bicycle", "laptop", "fridge", "apartment", "room", "driver", "cleaner", "tutor", "plumber", "sneakers", "fabric", "ankara", "generator", "tv", "camera", "desk", "bed"];
const CUR = { Nigeria: "NGN", Ghana: "GHS", Kenya: "KES", Uganda: "UGX" };

/** INSERT many rows in batches of 1000 (one statement each). */
async function insert(db, table, columns, rows, suffix = "") {
  for (let i = 0; i < rows.length; i += 1000) {
    const batch = rows.slice(i, i + 1000);
    const params = [];
    const values = batch.map((row) => `(${row.map((v) => (params.push(v), `$${params.length}`)).join(",")})`);
    await db.query(`INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(",")}) VALUES ${values.join(",")} ${suffix}`, params);
  }
}

(async () => {
  const admin = new Client({ connectionString: `${SERVER}/postgres` });
  await admin.connect();
  await admin.query("DROP DATABASE IF EXISTS sokoni_perf WITH (FORCE)");
  await admin.query("CREATE DATABASE sokoni_perf");
  await admin.end();
  const env = { ...process.env, DATABASE_URL: URL };
  execSync("npx prisma migrate deploy", { env, stdio: "ignore" });
  execSync("npx tsx prisma/seed.ts", { env, stdio: "ignore" });

  const db = new Client({ connectionString: URL });
  await db.connect();
  await db.query("BEGIN");
  const at = (ms) => new Date(ms);

  const users = [];
  const userRows = [];
  for (let i = 0; i < 2000; i++) {
    const u = id();
    users.push(u);
    userRows.push([u, `Perf User ${i}`, `+2569${String(10000000 + i)}`, Math.random() < 0.3, true, 30 + Math.floor(Math.random() * 70), at(NOW - 4e10 * Math.random()), at(NOW)]);
  }
  await insert(db, "User", ["id", "name", "phone", "verified", "phoneVerified", "trustScore", "createdAt", "updatedAt"], userRows);

  const listings = [];
  const listingRows = [];
  for (let i = 0; i < 20000; i++) {
    const l = id();
    const [city, country, lat, lng] = pick(CITIES);
    const created = NOW - 60 * 86400000 * Math.random();
    listings.push(l);
    listingRows.push([
      l, pick(users), pick(CATS), `${pick(WORDS)} ${pick(WORDS)} ${i}`, `A ${pick(WORDS)} in good condition, ${pick(WORDS)} included. Item ${i}.`,
      Math.random() < 0.9 ? Math.floor(Math.random() * 900000) : null, CUR[country], city, country,
      lat + (Math.random() - 0.5) * 0.3, lng + (Math.random() - 0.5) * 0.3,
      Math.random() < 0.8 ? "ACTIVE" : pick(["SOLD", "REMOVED"]), Math.random() < 0.02, at(created + 30 * 86400000), at(created), at(created),
    ]);
  }
  await insert(db, "Listing", ["id", "sellerId", "category", "title", "description", "price", "currency", "city", "country", "lat", "lng", "status", "featured", "expiresAt", "createdAt", "updatedAt"], listingRows);

  const saved = [];
  for (let i = 0; i < 30000; i++) saved.push([pick(users), pick(listings), at(NOW)]);
  await insert(db, "SavedListing", ["userId", "listingId", "createdAt"], saved, "ON CONFLICT DO NOTHING");

  const searches = [];
  for (let i = 0; i < 3000; i++) searches.push([id(), pick(users), pick(WORDS), Math.random() < 0.5 ? pick(CATS) : null, Math.random() < 0.5 ? pick(CITIES)[0] : null, at(NOW)]);
  await insert(db, "SavedSearch", ["id", "userId", "q", "category", "city", "createdAt"], searches);

  // A heavy chat user: Amara (u1) with 300 chats of 20 messages each.
  const convs = [];
  const parts = [];
  const msgs = [];
  const last = [];
  for (let c = 0; c < 300; c++) {
    const conv = id();
    const other = pick(users);
    const start = NOW - 30 * 86400000 * Math.random();
    convs.push([conv, null, at(start + 19 * 60000), at(start)]);
    parts.push([conv, "u1", at(start)], [conv, other, at(start)]);
    for (let m = 0; m < 20; m++) {
      const mid = id();
      msgs.push([mid, conv, m % 2 ? "u1" : other, `Message ${m} about the ${pick(WORDS)}`, at(start + m * 60000)]);
      if (m === 19) last.push([conv, mid]);
    }
  }
  await insert(db, "Conversation", ["id", "listingId", "lastMessageAt", "createdAt"], convs);
  await insert(db, "ConversationParticipant", ["conversationId", "userId", "lastReadAt"], parts);
  await insert(db, "Message", ["id", "conversationId", "senderId", "body", "createdAt"], msgs);
  for (const [conv, mid] of last) await db.query('UPDATE "Conversation" SET "lastMessageId" = $1 WHERE id = $2', [mid, conv]);

  const notes = [];
  for (let n = 0; n < 2000; n++) notes.push([id(), "u1", "NEW_MATCH", "New for a saved search", "Something new", `/listing/${pick(listings)}`, Math.random() < 0.9 ? at(NOW) : null, at(NOW - 1e9 * Math.random())]);
  await insert(db, "Notification", ["id", "userId", "kind", "title", "body", "href", "readAt", "createdAt"], notes);

  await db.query("COMMIT");
  await db.query("ANALYZE");
  const count = async (t) => Number((await db.query(`SELECT count(*) n FROM "${t}"`)).rows[0].n);
  console.log({ users: await count("User"), listings: await count("Listing"), saved: await count("SavedListing"), searches: await count("SavedSearch"), messages: await count("Message"), notifications: await count("Notification") });
  await db.end();
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
