/** Drives the dev mock's connect middleware directly: same /api/* contract as the real Functions (see its header). */
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { expect, test } from "vitest";
import type { ViteDevServer } from "vite";
import { mockApi } from "./mock-api";

type Middleware = (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void | Promise<void>;
type Reply = { status: number; body: string; headers: Record<string, string> };

const LOGIN = "/api/auth/login";
const PASSWORD = process.env.DEV_AUTH_PASSWORD ?? "dev";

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
      reply({ status: this.statusCode, body: chunk.toString(), headers });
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
