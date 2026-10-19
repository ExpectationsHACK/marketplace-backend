// Builds perf.db: a copy of dev.db grown to a realistic size, for measuring
// query plans and response times. Never touches dev.db itself.
//   node scripts/make-perf-db.cjs   then   DATABASE_URL=file:./perf.db PORT=4100 node dist/main.js
const fs = require("fs");
const crypto = require("crypto");
const Database = require("better-sqlite3");

fs.copyFileSync("dev.db", "perf.db");
const db = new Database("perf.db");
db.pragma("journal_mode = WAL");

const id = () => "p" + crypto.randomBytes(11).toString("hex");
const iso = (ms) => new Date(ms).toISOString().replace("Z", "+00:00");
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const NOW = Date.now();
const CITIES = [["Lagos", "Nigeria", 6.5244, 3.3792], ["Abuja", "Nigeria", 9.0765, 7.3986], ["Accra", "Ghana", 5.6037, -0.187], ["Kumasi", "Ghana", 6.6885, -1.6244], ["Nairobi", "Kenya", -1.2921, 36.8219], ["Mombasa", "Kenya", -4.0435, 39.6682], ["Kampala", "Uganda", 0.3476, 32.5825]];
const CATS = ["FOR_SALE", "HOUSING", "JOBS", "SERVICES", "GIGS", "COMMUNITY"];
const WORDS = ["iphone", "samsung", "sofa", "bicycle", "laptop", "fridge", "apartment", "room", "driver", "cleaner", "tutor", "plumber", "sneakers", "fabric", "ankara", "generator", "tv", "camera", "desk", "bed"];
const CUR = { Nigeria: "NGN", Ghana: "GHS", Kenya: "KES", Uganda: "UGX" };

const tx = db.transaction(() => {
  const users = [];
  const insUser = db.prepare("insert into User (id, name, phone, verified, phoneVerified, trustScore, role, tokenVersion, createdAt, updatedAt) values (?,?,?,?,1,?, 'USER', 0, ?, ?)");
  for (let i = 0; i < 2000; i++) {
    const u = id();
    users.push(u);
    insUser.run(u, `Perf User ${i}`, `+2569${String(10000000 + i)}`, Math.random() < 0.3 ? 1 : 0, 30 + Math.floor(Math.random() * 70), iso(NOW - 4e10 * Math.random()), iso(NOW));
  }
  const listings = [];
  const insListing = db.prepare("insert into Listing (id, sellerId, category, title, description, price, currency, city, country, lat, lng, status, featured, expiresAt, createdAt, updatedAt) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  for (let i = 0; i < 20000; i++) {
    const l = id();
    const [city, country, lat, lng] = pick(CITIES);
    const created = NOW - 60 * 86400000 * Math.random();
    const status = Math.random() < 0.8 ? "ACTIVE" : pick(["SOLD", "REMOVED"]);
    listings.push(l);
    insListing.run(l, pick(users), pick(CATS), `${pick(WORDS)} ${pick(WORDS)} ${i}`, `A ${pick(WORDS)} in good condition, ${pick(WORDS)} included. Item ${i}.`, Math.random() < 0.9 ? Math.floor(Math.random() * 900000) : null, CUR[country], city, country, lat + (Math.random() - 0.5) * 0.3, lng + (Math.random() - 0.5) * 0.3, status, Math.random() < 0.02 ? 1 : 0, iso(created + 30 * 86400000), iso(created), iso(created));
  }
  const insSaved = db.prepare("insert or ignore into SavedListing (userId, listingId, createdAt) values (?,?,?)");
  for (let i = 0; i < 30000; i++) insSaved.run(pick(users), pick(listings), iso(NOW));
  const insSearch = db.prepare("insert into SavedSearch (id, userId, q, category, city, createdAt) values (?,?,?,?,?,?)");
  for (let i = 0; i < 3000; i++) insSearch.run(id(), pick(users), pick(WORDS), Math.random() < 0.5 ? pick(CATS) : null, Math.random() < 0.5 ? pick(CITIES)[0] : null, iso(NOW));
  // A heavy chat user: Amara (u1) with 300 chats of 20 messages each.
  const insConv = db.prepare("insert into Conversation (id, listingId, lastMessageAt, createdAt) values (?,?,?,?)");
  const insPart = db.prepare("insert into ConversationParticipant (conversationId, userId, lastReadAt) values (?,?,?)");
  const insMsg = db.prepare("insert into Message (id, conversationId, senderId, body, createdAt) values (?,?,?,?,?)");
  for (let c = 0; c < 300; c++) {
    const conv = id();
    const other = pick(users);
    const start = NOW - 30 * 86400000 * Math.random();
    insConv.run(conv, null, iso(start + 20 * 60000), iso(start));
    insPart.run(conv, "u1", iso(start));
    insPart.run(conv, other, iso(start));
    for (let m = 0; m < 20; m++) insMsg.run(id(), conv, m % 2 ? "u1" : other, `Message ${m} about the ${pick(WORDS)}`, iso(start + m * 60000));
  }
  const insNote = db.prepare("insert into Notification (id, userId, kind, title, body, href, readAt, createdAt) values (?,?,?,?,?,?,?,?)");
  for (let n = 0; n < 2000; n++) insNote.run(id(), "u1", "NEW_MATCH", "New for a saved search", "Something new", `/listing/${pick(listings)}`, Math.random() < 0.9 ? iso(NOW) : null, iso(NOW - 1e9 * Math.random()));
});
tx();
const count = (t) => db.prepare(`select count(*) n from ${t}`).get().n;
console.log({ users: count("User"), listings: count("Listing"), saved: count("SavedListing"), searches: count("SavedSearch"), messages: count("Message"), notifications: count("Notification") });
