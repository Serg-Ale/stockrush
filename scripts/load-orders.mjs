// Load test for the order flow: creates ORDERS orders with CONCURRENCY parallel buyers, then waits until every
// one leaves PENDING. Reports the API latency and the end-to-end settle time (outbox -> broker -> payment -> api).
// Run it only against a throwaway stack, because it rewrites product stock: see docs/load-test.md.

const base = process.env.BASE_URL ?? "http://localhost:18080";
const total = Number(process.env.ORDERS ?? 2000);
const concurrency = Number(process.env.CONCURRENCY ?? 50);
const adminPassword = process.env.DEMO_ADMIN_PASSWORD ?? "demo-admin-123";
const productId = 1;
const stock = 10_000;
// Below the api's expiry timeout (2 min), so stuck orders fail the run instead of expiring into a result.
const settleTimeoutMs = 100_000;
if (total >= stock) throw new Error(`ORDERS must be below ${stock}`);

async function call(path, { token, body, headers, method = body ? "POST" : "GET" } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body && { "content-type": "application/json" }),
      ...(token && { authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

const login = async (email, password) => (await call("/auth/login", { body: { email, password } })).token;

// A fresh buyer per run, so the order list only holds this run's orders.
const buyer = { email: `load-${Date.now()}@stockrush.test`, password: "load-test-password" };
await call("/auth/register", { body: buyer });
const token = await login(buyer.email, buyer.password);

// The demo race is the only API way to set stock; its single order is not counted here.
const admin = await login("admin@stockrush.demo", adminPassword);
await call("/admin/race", { token: admin, body: { productId, buyers: 1, stock } });

const latencies = [];
let next = 0;
const started = performance.now();
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (next < total) {
      const i = next++;
      const t = performance.now();
      await call("/orders", {
        token,
        body: { productId, quantity: 1 },
        headers: { "idempotency-key": `${buyer.email}-${i}` },
      });
      latencies.push(performance.now() - t);
    }
  }),
);
const createdMs = performance.now() - started;

let orders;
let pending = total;
while (pending > 0) {
  if (performance.now() - started > settleTimeoutMs) throw new Error(`${pending} orders still PENDING`);
  await new Promise((r) => setTimeout(r, 500));
  orders = await call("/orders", { token });
  pending = orders.filter((o) => o.status === "PENDING").length;
}
const settledMs = performance.now() - started;
const confirmed = orders.filter((o) => o.status === "CONFIRMED").length;
if (confirmed !== total) throw new Error(`only ${confirmed} of ${total} orders were CONFIRMED`);

latencies.sort((a, b) => a - b);
const pct = (p) => Math.round(latencies[Math.ceil((p / 100) * latencies.length) - 1]);
console.log(
  JSON.stringify({
    orders: total,
    concurrency,
    createPerSecond: Math.round(total / (createdMs / 1000)),
    p50Ms: pct(50),
    p95Ms: pct(95),
    p99Ms: pct(99),
    allSettledSeconds: Number((settledMs / 1000).toFixed(1)),
    settledPerSecond: Math.round(total / (settledMs / 1000)),
  }),
);
