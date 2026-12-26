/** Drives the dev mock's connect middleware directly: same /api/* contract as the real Functions (see its header). */
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { gunzipSync } from "node:zlib";
import { expect, test, vi } from "vitest";
import type { ViteDevServer } from "vite";
import { analyzeOrderBook } from "../src/lib/market";
import { mockApi } from "./mock-api";

type Middleware = (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void | Promise<void>;
/** `raw` keeps the undecoded bytes when the mock gzips its body. */
type Reply = { status: number; body: string; headers: Record<string, string>; raw?: Buffer };

const LOGIN = "/api/auth/login";
const PASSWORD = process.env.DEV_AUTH_PASSWORD ?? "dev";
const READ_TOKEN = process.env.DEV_BOT_TOKEN_READ ?? "dev-bot-read-token-000000000000000";
const WRITE_TOKEN = process.env.DEV_BOT_TOKEN_WRITE ?? "dev-bot-write-token-000000000000000";

function mockMiddleware(): Middleware {
  let handler: Middleware | undefined;
  const server = { middlewares: { use: (fn: Middleware) => (handler = fn) } };
  (mockApi().configureServer as (s: ViteDevServer) => void)(server as unknown as ViteDevServer);
  if (!handler) throw new Error("mock-ah-api registered no middleware");
  return handler;
}

async function request(
  handler: Middleware,
  method: string,
  path: string,
  body = "",
  reqHeaders: Record<string, string> = {},
): Promise<Reply> {
  const req = Object.assign(new EventEmitter(), { url: path, method, headers: reqHeaders });
  const headers: Record<string, string> = {};
  let reply!: (out: Reply) => void;
  const finished = new Promise<Reply>((resolve) => (reply = resolve));
  const res = {
    statusCode: 0,
    setHeader(name: string, value: string) {
      headers[name] = value;
    },
    end(chunk: string | Buffer = "") {
      reply({ status: this.statusCode, body: chunk.toString(), headers, ...(Buffer.isBuffer(chunk) ? { raw: chunk } : {}) });
    },
  };
  const running = handler(req as unknown as IncomingMessage, res as unknown as ServerResponse, () =>
    reply({ status: 0, body: "next", headers }),
  );
  if (body) req.emit("data", body);
  req.emit("end");
  await running;
  return finished;
}

const post = (path: string, body: string) => request(mockMiddleware(), "POST", path, body);

/** A middleware from a fresh module instance, as a `npm run dev` started with this DEV_PUBLIC_MARKET would build it. */
async function middlewareWithPublicMarket(value: string | undefined): Promise<Middleware> {
  const saved = process.env.DEV_PUBLIC_MARKET;
  if (value === undefined) delete process.env.DEV_PUBLIC_MARKET;
  else process.env.DEV_PUBLIC_MARKET = value;
  vi.resetModules();
  const fresh = await import("./mock-api");
  if (saved === undefined) delete process.env.DEV_PUBLIC_MARKET;
  else process.env.DEV_PUBLIC_MARKET = saved;
  let handler: Middleware | undefined;
  (fresh.mockApi().configureServer as (server: ViteDevServer) => void)(
    { middlewares: { use: (fn: Middleware) => (handler = fn) } } as unknown as ViteDevServer,
  );
  if (!handler) throw new Error("mock-ah-api registered no middleware");
  return handler;
}

test("DEV_PUBLIC_MARKET unset: the market is open like production — /api/market/ops is redacted, /api/admin/* still 401", async () => {
  const handler = await middlewareWithPublicMarket(undefined);
  const ops = await request(handler, "GET", "/api/market/ops");
  expect(ops.status).toBe(200);
  expect(ops.headers["Cache-Control"]).toBe("public, max-age=60");
  const publicOps = JSON.parse(ops.body) as Record<string, unknown>;
  expect(Object.keys(publicOps).sort()).toEqual(["generated_at", "houses", "item_count", "latest_snapshot_ts", "schema_version"]);
  for (const leaked of ["heartbeat", "alerts_status", "config_version", "config_source", "wow-forever-config", "inc-"]) {
    expect(ops.body, leaked).not.toContain(leaked);
  }
  expect((await request(handler, "GET", "/api/market/items/0")).status).toBe(200);
  expect((await request(handler, "GET", "/api/market/alert-candidates")).status).toBe(404);
  for (const path of ["/api/admin/config", "/api/admin/ops"]) {
    const admin = await request(handler, "GET", path);
    expect(admin.status, path).toBe(401);
    expect(JSON.parse(admin.body)).toEqual({ error: "unauthorized" });
  }
  const fullOps = await request(handler, "GET", "/api/admin/ops", "", { cookie: "ah_session=dev" });
  expect(fullOps.status).toBe(200);
  expect(fullOps.headers["Cache-Control"]).toBe("private, no-store");
  expect(JSON.parse(fullOps.body)).toMatchObject({ heartbeat: { status: "stored" }, alerts_status: "dry_run", config_version: 1, config_source: "file" });
  expect(JSON.parse((await request(handler, "GET", "/api/auth/session")).body)).toEqual({ authenticated: false, publicMarket: true });
});

test("mock /api/market/items/9 serves item 25 with strictly positive order-book quantities", async () => {
  const handler = mockMiddleware();
  const res = await request(handler, "GET", "/api/market/items/9");
  expect(res.status).toBe(200);
  const shard = JSON.parse(res.body) as { books: Record<string, [number, number][]> };
  const tiers = shard.books["25"]!;
  expect(tiers.length).toBeGreaterThan(0);
  const analyzed = analyzeOrderBook(tiers, 1000);
  for (let i = 0; i < analyzed.length; i++) {
    expect(analyzed[i]!.qty).toBeGreaterThan(0);
    if (i > 0) {
      expect(analyzed[i]!.cumQty).toBeGreaterThan(analyzed[i - 1]!.cumQty);
      expect(analyzed[i]!.cumCost).toBeGreaterThan(analyzed[i - 1]!.cumCost);
    }
  }
  expect(analyzed.at(-1)!.cumQty).toBe(9);
});

test("DEV_PUBLIC_MARKET=false: private like a deployment without PUBLIC_MARKET — the market needs the cookie", async () => {
  const handler = await middlewareWithPublicMarket("false");
  expect((await request(handler, "GET", "/api/market/ops")).status).toBe(401);
  const withCookie = await request(handler, "GET", "/api/market/ops", "", { cookie: "ah_session=dev" });
  expect(withCookie.status).toBe(200);
  expect(withCookie.headers["Cache-Control"]).toBe("private, max-age=60");
  expect((await request(handler, "GET", "/api/admin/config")).status).toBe(401);
  expect(JSON.parse((await request(handler, "GET", "/api/auth/session")).body)).toEqual({ authenticated: false, publicMarket: false });
});

test("only the exact string \"true\" opens the dev market, like isPublicMarket in production", async () => {
  expect((await request(await middlewareWithPublicMarket("TRUE"), "GET", "/api/market/ops")).status).toBe(401);
  expect((await request(await middlewareWithPublicMarket("true"), "GET", "/api/market/ops")).status).toBe(200);
});

test("mock login: a malformed JSON body is a 401 like the real endpoint, never a crash", async () => {
  const res = await post(LOGIN, "{not json");
  expect(res.status).toBe(401);
  expect(JSON.parse(res.body)).toEqual({ error: "invalid_password" });
  expect(res.headers["Set-Cookie"]).toBeUndefined();
});

test("mock login: the dev password signs in, anything else is a 401", async () => {
  expect((await post(LOGIN, JSON.stringify({ password: PASSWORD }))).status).toBe(200);
  expect((await post(LOGIN, JSON.stringify({ password: `not-${PASSWORD}` }))).status).toBe(401);
  expect((await post(LOGIN, JSON.stringify({ password: 123 }))).status).toBe(401);
  expect((await post(LOGIN, "")).status).toBe(401);
});

test("mock /api/admin/config: enforces auth, validation, 413 cap, 409 lock, and in-memory persistence", async () => {
  const handler = mockMiddleware();
  const auth = { cookie: "ah_session=dev" };

  // Auth required
  expect((await request(handler, "POST", "/api/admin/config", "{}")).status).toBe(401);

  // Read seeded fixture (version 3)
  const initialRes = await request(handler, "GET", "/api/admin/config", "", auth);
  expect(initialRes.status).toBe(200);
  const initial = JSON.parse(initialRes.body) as { version: number; cooldown_hours: number };
  expect(initial.version).toBe(3);

  // Reject secret keys with 400
  const secretRes = await request(
    handler,
    "POST",
    "/api/admin/config",
    JSON.stringify({ expected_version: 3, config: { ...initial, ntfy: { topic: "secret" } } }),
    auth,
  );
  expect(secretRes.status).toBe(400);

  // Reject oversized body with 413
  const bigRes = await request(handler, "POST", "/api/admin/config", "x".repeat(65 * 1024), auth);
  expect(bigRes.status).toBe(413);

  // Conflict on stale version -> 409 with current_version and current_config
  const conflictRes = await request(
    handler,
    "POST",
    "/api/admin/config",
    JSON.stringify({ expected_version: 2, config: { ...initial, cooldown_hours: 4 } }),
    auth,
  );
  expect(conflictRes.status).toBe(409);
  expect(JSON.parse(conflictRes.body)).toMatchObject({ error: "version_conflict", current_version: 3 });

  // Valid write bumps version to 4 and persists in memory for subsequent GET
  const saveRes = await request(
    handler,
    "POST",
    "/api/admin/config",
    JSON.stringify({ expected_version: 3, config: { ...initial, cooldown_hours: 6 } }),
    auth,
  );
  expect(saveRes.status).toBe(200);
  const saved = JSON.parse(saveRes.body) as { version: number; cooldown_hours: number };
  expect(saved.version).toBe(4);
  expect(saved.cooldown_hours).toBe(6);

  const rereadRes = await request(handler, "GET", "/api/admin/config", "", auth);
  expect(JSON.parse(rereadRes.body)).toEqual(saved);

  // Replaying expected_version 3 now conflicts with current_version 4
  const staleRes = await request(
    handler,
    "POST",
    "/api/admin/config",
    JSON.stringify({ expected_version: 3, config: { ...initial, cooldown_hours: 9 } }),
    auth,
  );
  expect(staleRes.status).toBe(409);
  expect(JSON.parse(staleRes.body)).toMatchObject({ error: "version_conflict", current_version: 4 });
});

test("mock bearers mirror the Functions: read opens GETs, write opens POST, read on POST is 403, unknown is 401", async () => {
  const handler = mockMiddleware();
  const READ = { authorization: `Bearer ${READ_TOKEN}` };
  const WRITE = { authorization: `Bearer ${WRITE_TOKEN}` };
  for (const headers of [READ, WRITE]) {
    expect((await request(handler, "GET", "/api/admin/config", "", headers)).status).toBe(200);
    expect((await request(handler, "GET", "/api/market/ops", "", headers)).status).toBe(200);
  }
  const badHeaders: Record<string, string>[] = [
    {},
    { authorization: "Bearer nope" },
    { authorization: `${WRITE.authorization} extra` },
    { authorization: `Bearer ${"x".repeat(32)}` },
  ];
  for (const headers of badHeaders) {
    expect((await request(handler, "GET", "/api/admin/config", "", headers)).status, JSON.stringify(headers)).toBe(401);
  }
  const forbidden = await request(handler, "POST", "/api/admin/config", "{}", READ);
  expect(forbidden.status).toBe(403);
  expect(JSON.parse(forbidden.body)).toEqual({ error: "insufficient_scope" });

  // ?dry_run=1 previews the stamped document without persisting it.
  const envelope = JSON.stringify({ expected_version: 3, actor: "mock-bot", config: { enabled: true } });
  const dry = await request(handler, "POST", "/api/admin/config?dry_run=1", envelope, WRITE);
  expect(dry.status).toBe(200);
  expect(JSON.parse(dry.body)).toMatchObject({ dry_run: true, would_save: { version: 4, updated_by: "mock-bot" } });
  expect(JSON.parse((await request(handler, "GET", "/api/admin/config", "", READ)).body)).toMatchObject({ version: 3 });
  // Any other dry_run value is refused outright (400), never a silent real save.
  expect((await request(handler, "POST", "/api/admin/config?dry_run=true", envelope, WRITE)).status).toBe(400);
  expect(JSON.parse((await request(handler, "GET", "/api/admin/config", "", READ)).body)).toMatchObject({ version: 3 });

  const saved = await request(handler, "POST", "/api/admin/config", envelope, WRITE);
  expect(saved.status).toBe(200);
  expect(JSON.parse(saved.body)).toMatchObject({ version: 4, updated_by: "mock-bot" });
  expect(JSON.parse((await request(handler, "GET", "/api/admin/config", "", { cookie: "ah_session=dev" })).body)).toMatchObject({ version: 4, updated_by: "mock-bot" });

  // A cookie save (no actor) is stamped "web", exactly like the real handler.
  const browser = await request(
    handler,
    "POST",
    "/api/admin/config",
    JSON.stringify({ expected_version: 4, config: { enabled: false } }),
    { cookie: "ah_session=dev" },
  );
  expect(JSON.parse(browser.body)).toMatchObject({ version: 5, updated_by: "web" });
});

test("mock /api/market/tooltip: gzipped ForeverAHTooltip Lua built from the catalog, public like production", async () => {
  const handler = mockMiddleware();
  const res = await request(handler, "GET", "/api/market/tooltip");
  expect(res.status).toBe(200);
  expect(res.headers["Content-Type"]).toBe("text/plain; charset=utf-8");
  expect(res.headers["Content-Encoding"]).toBe("gzip");
  expect(res.headers["Cache-Control"]).toBe("public, max-age=60");

  const lua = gunzipSync(res.raw!).toString("utf8");
  const catalog = JSON.parse(readFileSync(new URL("../fixtures/catalog.json", import.meta.url), "utf8")) as {
    generated_at: string;
    rows: [number, ...unknown[]][];
  };
  expect(lua).toMatch(/^ForeverAHTooltip_Data = \{\n  v = 1,\n  generatedAt = "[^"]+",\n  houseId = \d+,\n  items = \{\n/);
  expect(lua).toContain(`generatedAt = "${catalog.generated_at}"`);
  // Every catalog row becomes one price entry, in catalog order, with the three price columns.
  const entries = [...lua.matchAll(/^    \[(\d+)\] = \{ min_price = \d+, low30 = \d+, median_7d = (?:\d+(?:\.\d+)?|nil) \},$/gm)];
  expect(entries.map((match) => Number(match[1]))).toEqual(catalog.rows.map((row) => row[0]));
  expect(lua.endsWith("  },\n}\n")).toBe(true);

  // Only GET/HEAD, like a Pages Function that exports onRequestGet alone.
  const wrongMethod = await request(handler, "POST", "/api/market/tooltip");
  expect(wrongMethod.status).toBe(405);
  expect(wrongMethod.headers["Allow"]).toBe("GET, HEAD");
});

test("mock tooltip follows the market gate in any letter case: private needs the cookie, public does not", async () => {
  const closed = await middlewareWithPublicMarket("false");
  for (const path of ["/api/market/tooltip", "/API/MARKET/TOOLTIP"]) {
    const anonymous = await request(closed, "GET", path);
    expect(anonymous.status, path).toBe(401);
    expect(JSON.parse(anonymous.body)).toEqual({ error: "unauthorized" });
    const signedIn = await request(closed, "GET", path, "", { cookie: "ah_session=dev" });
    expect(signedIn.status, path).toBe(200);
    expect(signedIn.headers["Content-Type"]).toBe("text/plain; charset=utf-8");
    expect(signedIn.headers["Content-Encoding"]).toBe("gzip");
    expect(signedIn.headers["Cache-Control"]).toBe("private, max-age=60");
  }
  const open = await middlewareWithPublicMarket("true");
  const mixedCase = await request(open, "GET", "/API/MARKET/TOOLTIP");
  expect(mixedCase.status).toBe(200);
  expect(mixedCase.headers["Content-Encoding"]).toBe("gzip");
  expect(mixedCase.headers["Cache-Control"]).toBe("public, max-age=60");
});

test("mock /api/market/deals serves fixtures/deals.json gzipped like the KV key, and follows the market gate", async () => {
  const handler = mockMiddleware();
  const res = await request(handler, "GET", "/api/market/deals", "", { "accept-encoding": "gzip" });
  expect(res.status).toBe(200);
  expect(res.headers["Content-Type"]).toBe("application/json");
  expect(res.headers["Content-Encoding"]).toBe("gzip");
  expect(res.headers["Cache-Control"]).toBe("public, max-age=60");
  const payload = JSON.parse(gunzipSync(res.raw!).toString("utf8")) as { schema_version: number; counts: Record<string, number>; buy_resell: unknown[] };
  expect(payload.schema_version).toBe(1);
  expect(payload.counts.buy_resell).toBe(payload.buy_resell.length);
  // Only GET/HEAD, like a Pages Function that exports onRequestGet alone.
  const wrongMethod = await request(handler, "POST", "/api/market/deals");
  expect(wrongMethod.status).toBe(405);
  const closed = await middlewareWithPublicMarket("false");
  expect((await request(closed, "GET", "/API/MARKET/DEALS")).status).toBe(401);
  const signedIn = await request(closed, "GET", "/API/MARKET/DEALS", "", { cookie: "ah_session=dev" });
  expect(signedIn.status).toBe(200);
  expect(signedIn.headers["Cache-Control"]).toBe("private, max-age=60");
});
