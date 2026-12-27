/**
 * Local-dev stand-in for the Pages Functions (no Cloudflare account, no wrangler): `npm run dev` serves
 * `fixtures/*.json` through the same `/api/*` contract — gzipped pass-through, cookie login, 401s.
 * Password: DEV_AUTH_PASSWORD (default "dev"). The market is open like PUBLIC_MARKET=true unless
 * DEV_PUBLIC_MARKET=false (mirrors production, where wrangler.toml sets PUBLIC_MARKET = "true").
 * Bearers: DEV_BOT_TOKEN_READ / DEV_BOT_TOKEN_WRITE, same scopes and ≥32-char rule as the real Functions.
 */
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin, ViteDevServer } from "vite";
import { MAX_CONFIG_BYTES, parseConfigWriteBody, prepareConfigSave } from "../functions/_lib/config-validation.ts";
import { redactPublicOps } from "../functions/_lib/ops.ts";
import { catalogItems, type CatalogPayload } from "../src/types/ah.ts";

type Next = (err?: unknown) => void;
type Req = IncomingMessage;
type Res = ServerResponse;

const FIXTURES = new URL("../fixtures/", import.meta.url);
const PASSWORD = process.env.DEV_AUTH_PASSWORD ?? "dev";
const PUBLIC = (process.env.DEV_PUBLIC_MARKET ?? "true") === "true";
/** Same rule as marketCacheControl in functions/_lib/kv.ts. */
const MARKET_CACHE = PUBLIC ? "public, max-age=60" : "private, max-age=60";
const COOKIE = "ah_session=dev";
const TOKEN_READ = process.env.DEV_BOT_TOKEN_READ ?? "dev-bot-read-token-000000000000000";
const TOKEN_WRITE = process.env.DEV_BOT_TOKEN_WRITE ?? "dev-bot-write-token-000000000000000";
/** route tail (`items:3`, `alert-candidates`) → fixture file name; colons are not file-name safe. */
const MARKET_FIXTURES: Record<string, string> = { ops: "ops", catalog: "catalog", deals: "deals", crafts: "crafts" };
for (let shard = 0; shard < 16; shard++) MARKET_FIXTURES[`items:${shard}`] = `items-${shard}`;
const ADMIN_FIXTURES: Record<string, string> = { ops: "ops", "alert-candidates": "alert-candidates" };

function send(res: Res, status: number, body: string | Buffer, headers: Record<string, string> = {}): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  res.end(body);
}

function readBody(req: Req, maxBytes?: number): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;
    req.on("data", (chunk: string | Buffer) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      total += buf.byteLength;
      if (maxBytes !== undefined && total > maxBytes) {
        tooLarge = true;
        return;
      }
      if (!tooLarge) chunks.push(buf);
    });
    req.on("end", () => resolve(tooLarge ? null : Buffer.concat(chunks).toString("utf8")));
  });
}

function readFixture(name: string | undefined): string | null {
  try {
    return readFileSync(new URL(`${name}.json`, FIXTURES), "utf8");
  } catch {
    return null;
  }
}

/** Keep the sample collector "live": shift its timestamps to twelve minutes ago on every read. */
function freshOps(json: string): string {
  const ops = JSON.parse(json) as Record<string, unknown>;
  const twelveMinAgo = Math.floor(Date.now() / 1000) - 12 * 60;
  const shift = (record: Record<string, unknown>, ...keys: string[]) => keys.forEach((key) => (record[key] = twelveMinAgo));
  shift(ops, "latest_snapshot_ts");
  for (const house of ops.houses as Record<string, unknown>[]) shift(house, "last_modified_ts");
  if (ops.heartbeat) shift(ops.heartbeat as Record<string, unknown>, "last_run_ts", "last_new_snapshot_ts", "last_modified_ts");
  return JSON.stringify(ops);
}

/**
 * KV key `tooltip_lua`: the standalone ForeverAHTooltip addon's price table is a Lua table (not JSON), stored
 * gzipped. Built here from the catalog so `npm run dev` serves the same shape the collector publishes.
 */
function tooltipLua(catalogJson: string): string {
  const payload = JSON.parse(catalogJson) as CatalogPayload;
  const items = catalogItems(payload);
  const prices = items.map(
    (item) => `    [${item.item_id}] = { min_price = ${item.min_price}, low30 = ${item.low30}, median_7d = ${item.median_7d ?? "nil"} },`,
  );
  return [
    "ForeverAHTooltip_Data = {",
    "  v = 1,",
    `  generatedAt = ${JSON.stringify(payload.generated_at)},`,
    `  houseId = ${items[0]?.house_id ?? 0},`, // one export serves one house
    "  items = {",
    ...prices,
    "  },",
    "}",
    "",
  ].join("\n");
}

/** Mirrors `botScope` in functions/_lib/auth.ts (not shared: that file needs workers-types). */
function botScope(req: Req): "read" | "write" | null {
  const token = /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
  if (!token || token.length > 256) return null;
  const usable = (configured: string) => configured.length >= 32;
  if (usable(TOKEN_WRITE) && token === TOKEN_WRITE) return "write";
  if (usable(TOKEN_READ) && token === TOKEN_READ) return "read";
  return null;
}

export function mockApi(): Plugin {
  return {
    name: "mock-ah-api",
    apply: "serve",
    configureServer(server: ViteDevServer) {
      let savedConfig: string | null | undefined;
      const currentConfig = (): string | null => (savedConfig === undefined ? (savedConfig = readFixture("config-alerts")) : savedConfig);

      server.middlewares.use(async (req: Req, res: Res, next: Next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const path = url.pathname.toLowerCase(); // same normalization as functions/_middleware.ts
        if (!path.startsWith("/api/")) return next();
        const signedIn = (req.headers.cookie ?? "").split(";").some((part) => part.trim() === COOKIE);
        const scope = botScope(req);
        const market = path.startsWith("/api/market/");
        const admin = path.startsWith("/api/admin/");
        const reply = send.bind(null, res);

        if (path === "/api/auth/login" && req.method === "POST") {
          let password: unknown;
          try {
            ({ password } = JSON.parse((await readBody(req)) || "{}") as { password?: unknown });
          } catch {
            return reply(401, '{"error":"invalid_password"}');
          }
          return password === PASSWORD
            ? reply(200, '{"ok":true}', { "Set-Cookie": `${COOKIE}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax` })
            : reply(401, '{"error":"invalid_password"}');
        }
        if (path === "/api/auth/logout" && req.method === "POST") {
          return reply(200, '{"ok":true}', { "Set-Cookie": "ah_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax" });
        }
        if (path === "/api/auth/session") {
          return reply(200, JSON.stringify({ authenticated: signedIn, publicMarket: PUBLIC }));
        }
        const gated = (market && !PUBLIC) || admin;
        const mutating = admin && req.method !== "GET" && req.method !== "HEAD";
        const allowed = signedIn || scope === "write" || (scope === "read" && !mutating);
        if (gated && !allowed && scope === "read") return reply(403, '{"error":"insufficient_scope"}');
        if (gated && !allowed) return reply(401, '{"error":"unauthorized"}');

        if (path === "/api/admin/config") {
          if (req.method === "POST") {
            const dryRun = url.searchParams.get("dry_run");
            if (dryRun !== null && dryRun !== "1") return reply(400, '{"error":"invalid_dry_run"}');
            const declared = Number(req.headers["content-length"]);
            if (Number.isFinite(declared) && declared > MAX_CONFIG_BYTES) {
              return reply(413, JSON.stringify({ error: "payload_too_large", max_bytes: MAX_CONFIG_BYTES }));
            }
            const rawBody = await readBody(req, MAX_CONFIG_BYTES);
            if (rawBody === null) {
              return reply(413, JSON.stringify({ error: "payload_too_large", max_bytes: MAX_CONFIG_BYTES }));
            }
            const parsed = parseConfigWriteBody(rawBody);
            if (!parsed.ok) return reply(parsed.status, JSON.stringify(parsed.body));
            const prepared = prepareConfigSave(parsed.expectedVersion, parsed.config, currentConfig(), undefined, parsed.actor);
            if (!prepared.ok) return reply(prepared.status, JSON.stringify(prepared.body));
            if (dryRun === "1") return reply(200, JSON.stringify({ dry_run: true, would_save: prepared.nextConfig }));
            savedConfig = prepared.serialized;
            return reply(200, prepared.serialized);
          }
          if (req.method && req.method !== "GET") {
            return reply(405, '{"error":"method_not_allowed"}', { Allow: "GET, POST" });
          }
          const file = currentConfig();
          return file ? reply(200, file) : reply(404, '{"error":"not_found","key":"config:alerts"}');
        }
        const table = market ? MARKET_FIXTURES : admin ? ADMIN_FIXTURES : null;
        const key = path.replace(/^\/api\/(market|admin)\//, "").replace("/", ":"); // items/3 → items:3
        if (market && key === "tooltip") {
          if (req.method && req.method !== "GET" && req.method !== "HEAD") {
            return reply(405, '{"error":"method_not_allowed"}', { Allow: "GET, HEAD" });
          }
          const catalog = readFixture("catalog");
          if (catalog === null) return reply(404, '{"error":"not_found","key":"tooltip_lua"}');
          return reply(200, gzipSync(tooltipLua(catalog)), {
            // Stored gzipped in KV, so the edge always answers gzip: same here, whatever the client accepts.
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Encoding": "gzip",
            "Cache-Control": MARKET_CACHE,
          });
        }
        const file = table ? readFixture(table[key]) : null;
        if (!file) return reply(404, JSON.stringify({ error: "not_found", key }));
        if (req.method && req.method !== "GET" && req.method !== "HEAD") {
          return reply(405, '{"error":"method_not_allowed"}', { Allow: "GET, HEAD" });
        }
        let body = key === "ops" ? freshOps(file) : file;
        if (market && key === "ops") {
          const redacted = redactPublicOps(JSON.parse(body));
          if (!redacted) return reply(502, '{"error":"invalid_ops_payload"}');
          body = JSON.stringify(redacted);
        }
        const gzip = (req.headers["accept-encoding"] ?? "").includes("gzip");
        return reply(200, gzip ? gzipSync(body) : body, {
          ...(gzip ? { "Content-Encoding": "gzip" } : {}),
          "Cache-Control": market ? MARKET_CACHE : key === "ops" ? "private, no-store" : "no-store",
        });
      });
    },
  };
}
