// Times the API's busiest reads against the perf database (scripts/make-perf-db.cjs).
//   node scripts/bench.cjs [baseUrl]   (default http://localhost:4100/api)
const API = process.argv[2] ?? "http://localhost:4100/api";
const RUNS = 7;
// Paced to stay under the API's 120-requests-a-minute limit; the pauses aren't timed.
const pause = () => new Promise((r) => setTimeout(r, 550));

async function time(path, token) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  await fetch(API + path, { headers }); // warm
  const ms = [];
  let bytes = 0;
  for (let i = 0; i < RUNS; i++) {
    await pause();
    const t = performance.now();
    const res = await fetch(API + path, { headers });
    const body = await res.arrayBuffer();
    ms.push(performance.now() - t);
    bytes = body.byteLength;
    if (!res.ok) return { path, error: res.status };
  }
  ms.sort((a, b) => a - b);
  return { path, median: ms[Math.floor(RUNS / 2)], p90: ms[Math.floor(RUNS * 0.9)], kb: bytes / 1024 };
}

(async () => {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(API + "/health")).ok) break; } catch {} await new Promise((r) => setTimeout(r, 1000)); }
  const post = (p, b) => fetch(API + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json());
  const sent = await post("/auth/otp/request", { phone: "+234 802 314 8890" });
  const { accessToken: token } = await post("/auth/otp/verify", { phone: "+234 802 314 8890", code: sent.devCode });
  const shop = (await (await fetch(API + "/storefronts?limit=1")).json()).items[0];
  const chat = (await (await fetch(API + "/conversations", { headers: { authorization: `Bearer ${token}` } })).json())[0];

  const plan = [
    ["/listings?limit=50"],
    ["/listings?category=FOR_SALE&sort=newest&limit=24"],
    ["/listings?category=FOR_SALE&sort=price-asc&limit=24&page=5"],
    ["/listings?category=FOR_SALE&sort=trust&limit=24"],
    ["/listings?city=Lagos&verifiedOnly=true&limit=24"],
    ["/listings?lat=6.52&lng=3.38&sort=distance&limit=24"],
    ["/listings?q=iphone%20sofa&limit=24"],
    ["/search?q=iphone&type=all"],
    ["/categories"],
    ["/storefronts?limit=20"],
    [`/storefronts/${shop.slug}`],
    ["/users/u4"],
    ["/me", token],
    ["/me/library", token],
    ["/me/dashboard", token],
    ["/me/notifications?limit=50", token],
    ["/me/notifications/unread-count", token],
    ["/conversations", token],
    [`/conversations/${chat.id}`, token],
  ];
  const rows = [];
  for (const [p, t] of plan) rows.push(await time(p, t));
  for (const r of rows) {
    console.log(r.error ? `ERR ${r.error}  ${r.path}` : `${r.median.toFixed(1).padStart(7)}ms  p90 ${r.p90.toFixed(1).padStart(7)}ms  ${r.kb.toFixed(1).padStart(7)}KB  ${r.path}`);
  }
})();
