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

async function post(path: string, body: string): Promise<Reply> {
  const req = Object.assign(new EventEmitter(), { url: path, method: "POST", headers: {} });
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
  const running = mockMiddleware()(req as unknown as IncomingMessage, res as unknown as ServerResponse, () =>
    reply({ status: 0, body: "next", headers }),
  );
  req.emit("data", body);
  req.emit("end");
  await running;
  return finished;
}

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
