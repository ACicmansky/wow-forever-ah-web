/** Minimal Pages Function test doubles: an in-memory KV and a routing context whose `next()` yields "next". */
import type { Env } from "../functions/_lib/auth";
import { onRequestPost as login } from "../functions/api/auth/login";

export type Ctx = Parameters<PagesFunction<Env>>[0];

export const PASSWORD = "correct-horse-battery";
export const SECRET = "unit-test-secret-0123456789";
export const ORIGIN = "https://ah.example";

type Entry = { body?: string; cookie?: string; headers?: Record<string, string>; method?: string; params?: Record<string, string>; url?: string };

export function testEnv(kv: Record<string, string | ArrayBuffer> = {}, overrides: Partial<Env> = {}): Env {
  const store = new Map<string, string | ArrayBuffer>(Object.entries(kv));
  return {
    AH_KV: { get: async (key: string) => store.get(key) ?? null } as unknown as KVNamespace,
    AUTH_PASSWORD: PASSWORD,
    AUTH_SECRET: SECRET,
    ...overrides,
  };
}

export function ctx(env: Env, { body, cookie, headers: extra, method = body ? "POST" : "GET", params = {}, url = `${ORIGIN}/api/market/ops` }: Entry = {}): Ctx {
  const headers = new Headers(extra);
  if (cookie) headers.set("Cookie", cookie);
  if (body) headers.set("Content-Type", "application/json");
  const request = new Request(url, { method, headers, body });
  return { request, env, params, next: () => Promise.resolve(new Response("next")) } as unknown as Ctx;
}

export const post = (env: Env, password: unknown, url = `${ORIGIN}/api/auth/login`) =>
  login(ctx(env, { body: JSON.stringify({ password }), url }));

/** Signs in over HTTPS and returns the bare `name=value` cookie pair. */
export async function signIn(env: Env): Promise<string> {
  const header = (await post(env, PASSWORD)).headers.get("Set-Cookie");
  if (!header) throw new Error("login did not set a cookie");
  return header.split(";")[0]!;
}
