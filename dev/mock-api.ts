/**
 * Local-dev stand-in for the Pages Functions (no Cloudflare account, no wrangler): `npm run dev` serves
 * `fixtures/*.json` through the same `/api/*` contract — gzipped pass-through, cookie login, 401s.
 * Password: DEV_AUTH_PASSWORD (default "dev"). DEV_PUBLIC_MARKET=true opens the market like PUBLIC_MARKET.
 */
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin, ViteDevServer } from "vite";

type Next = (err?: unknown) => void;
type Req = IncomingMessage;
type Res = ServerResponse;

const FIXTURES = new URL("../fixtures/", import.meta.url);
const PASSWORD = process.env.DEV_AUTH_PASSWORD ?? "dev";
const PUBLIC = process.env.DEV_PUBLIC_MARKET === "true";
const COOKIE = "ah_session=dev";
/** route tail (`items:3`, `alert-candidates`) → fixture file name; colons are not file-name safe. */
const FIXTURE_OF: Record<string, string> = { ops: "ops", catalog: "catalog", "alert-candidates": "alert-candidates" };
for (let shard = 0; shard < 16; shard++) FIXTURE_OF[`items:${shard}`] = `items-${shard}`;

function send(res: Res, status: number, body: string | Buffer, headers: Record<string, string> = {}): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  res.end(body);
}

function readBody(req: Req): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk: string) => (data += chunk));
    req.on("end", () => resolve(data));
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

export function mockApi(): Plugin {
  return {
    name: "mock-ah-api",
    apply: "serve",
    configureServer(server: ViteDevServer) {
      server.middlewares.use(async (req: Req, res: Res, next: Next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        if (!url.pathname.startsWith("/api/")) return next();
        const signedIn = (req.headers.cookie ?? "").split(";").some((part) => part.trim() === COOKIE);
        const market = url.pathname.startsWith("/api/market/");
        const admin = url.pathname.startsWith("/api/admin/");
        const reply = send.bind(null, res);

        if (url.pathname === "/api/auth/login" && req.method === "POST") {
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
        if (url.pathname === "/api/auth/logout" && req.method === "POST") {
          return reply(200, '{"ok":true}', { "Set-Cookie": "ah_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax" });
        }
        if (url.pathname === "/api/auth/session") {
          return reply(200, JSON.stringify({ authenticated: signedIn, publicMarket: PUBLIC }));
        }
        if ((market && !PUBLIC && !signedIn) || (admin && !signedIn)) return reply(401, '{"error":"unauthorized"}');

        if (url.pathname === "/api/admin/config") {
          const file = readFixture("config-alerts");
          return file ? reply(200, file) : reply(404, '{"error":"not_found","key":"config:alerts"}');
        }
        const key = url.pathname.replace(/^\/api\/(market|admin)\//, "").replace("/", ":"); // items/3 → items:3
        const file = readFixture(FIXTURE_OF[key]);
        if (!file) return reply(404, JSON.stringify({ error: "not_found", key }));
        const body = key === "ops" ? freshOps(file) : file;
        const gzip = (req.headers["accept-encoding"] ?? "").includes("gzip");
        return reply(200, gzip ? gzipSync(body) : body, {
          ...(gzip ? { "Content-Encoding": "gzip" } : {}),
          "Cache-Control": market ? (PUBLIC ? "public, max-age=60" : "private, max-age=60") : "no-store",
        });
      });
    },
  };
}
