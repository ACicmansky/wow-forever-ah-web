import { expect, test } from "vitest";
import { SESSION_MAX_AGE, issueToken, type Env } from "../functions/_lib/auth";
import { isPublicPath, onRequest } from "../functions/_middleware";
import { ORIGIN, PASSWORD, SECRET, ctx, post, signIn, testEnv } from "./ctx";

const OPS = `${ORIGIN}/api/market/ops`;
const ADMIN = `${ORIGIN}/api/admin/config`;

test("missing or weak AUTH_PASSWORD / AUTH_SECRET fails closed with 503", async () => {
  const broken: Partial<Env>[] = [
    { AUTH_PASSWORD: undefined },
    { AUTH_PASSWORD: "" },
    { AUTH_SECRET: undefined },
    { AUTH_SECRET: "too-short" },
  ];
  for (const overrides of broken) {
    const env = testEnv({}, overrides);
    expect((await onRequest(ctx(env))).status).toBe(503);
    expect((await post(env, PASSWORD)).status).toBe(503);
  }
});

test("a wrong password is 401 and sets no cookie", async () => {
  const res = await post(testEnv(), "nope");
  expect(res.status).toBe(401);
  expect(res.headers.get("Set-Cookie")).toBeNull();
});

test("login issues a signed HttpOnly SameSite=Lax cookie that the middleware accepts", async () => {
  const res = await post(testEnv(), PASSWORD);
  expect(res.status).toBe(200);
  const cookie = res.headers.get("Set-Cookie") ?? "";
  expect(cookie).toMatch(/^ah_session=\d{10}\.[A-Za-z0-9_-]{43}; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure$/);
  expect(await (await onRequest(ctx(testEnv(), { cookie: cookie.split(";")[0]! }))).text()).toBe("next");
});

test("http (local dev) login omits Secure so the cookie is still stored", async () => {
  const res = await post(testEnv(), PASSWORD, "http://localhost:8788/api/auth/login");
  expect(res.headers.get("Set-Cookie")).not.toContain("Secure");
});

test("forged, tampered, and expired cookies are rejected with 401 JSON", async () => {
  const env = testEnv();
  const [realExp, realSig] = (await issueToken(SECRET)).split(".");
  const forged = ["ah_session=123.AAAA", "ah_session=abc.def", "ah_session=1", "ah_session=", "other=1", `ah_session=${realExp}.${realSig}.junk`];
  for (const cookie of forged) expect((await onRequest(ctx(env, { cookie }))).status).toBe(401);

  const exp = realExp;
  const sig = realSig;
  const tampered = `${Number(exp) + 1}.${sig}`; // valid signature, different expiry
  const expired = await issueToken(SECRET, Date.now() / 1000 - SESSION_MAX_AGE - 60);
  for (const cookie of [`ah_session=${tampered}`, `ah_session=${expired}`]) {
    const res = await onRequest(ctx(env, { cookie }));
    expect(res.status).toBe(401);
    expect(res.headers.get("Content-Type")).toBe("application/json");
  }
});

test("private by default: market and admin routes need the cookie", async () => {
  const env = testEnv();
  expect((await onRequest(ctx(env, { url: OPS }))).status).toBe(401);
  expect((await onRequest(ctx(env, { url: ADMIN }))).status).toBe(401);
  const cookie = await signIn(env);
  expect(await (await onRequest(ctx(env, { url: OPS, cookie }))).text()).toBe("next");
  expect(await (await onRequest(ctx(env, { url: ADMIN, cookie }))).text()).toBe("next");
});

test("PUBLIC_MARKET=true opens /api/market/* while /api/admin/* stays gated", async () => {
  const env = testEnv({}, { PUBLIC_MARKET: "true" });
  expect(await (await onRequest(ctx(env, { url: OPS }))).text()).toBe("next");
  expect((await onRequest(ctx(env, { url: ADMIN }))).status).toBe(401);
  expect(await (await onRequest(ctx(env, { url: ADMIN, cookie: await signIn(env) }))).text()).toBe("next");
  // Public market still never bypasses a broken config for the gated routes.
  expect((await onRequest(ctx(testEnv({}, { PUBLIC_MARKET: "true", AUTH_SECRET: "x" }), { url: ADMIN }))).status).toBe(503);
});

test("only the exact string \"true\" opens the market", () => {
  for (const value of ["1", "TRUE", "yes", "", undefined]) {
    expect(isPublicPath("/api/market/ops", testEnv({}, { PUBLIC_MARKET: value }))).toBe(false);
  }
});

test("SPA routes, static assets, and the auth endpoints are always public", () => {
  const env = testEnv();
  for (const path of ["/", "/login", "/item/12359", "/alerts", "/assets/app.js", "/favicon.svg", "/api/auth/login", "/api/auth/logout", "/api/auth/session"]) {
    expect(isPublicPath(path, env), path).toBe(true);
  }
  for (const path of ["/api/market/ops", "/api/market/items/3", "/api/admin/config", "/api/unknown"]) {
    expect(isPublicPath(path, env), path).toBe(false);
  }
});
