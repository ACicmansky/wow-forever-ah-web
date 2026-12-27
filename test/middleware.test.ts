import { expect, test } from "vitest";
import { SESSION_MAX_AGE, issueToken, type Env } from "../functions/_lib/auth";
import { isPublicPath, onRequest } from "../functions/_middleware";
import { onRequestPost as login } from "../functions/api/auth/login";
import { onRequestGet as session } from "../functions/api/auth/session";
import { ORIGIN, PASSWORD, SECRET, ctx, post, signIn, testEnv } from "./ctx";

const OPS = `${ORIGIN}/api/market/ops`;
const ADMIN_OPS = `${ORIGIN}/api/admin/ops`;
const ADMIN = `${ORIGIN}/api/admin/config`;
const LOGIN = `${ORIGIN}/api/auth/login`;
const SESSION = `${ORIGIN}/api/auth/session`;
const READ_TOKEN = "read-token-0123456789abcdef0123456789abcdef";
const WRITE_TOKEN = "write-token-0123456789abcdef0123456789abcdef";
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const botEnv = (overrides: Partial<Env> = {}) => testEnv({}, { BOT_TOKEN_READ: READ_TOKEN, BOT_TOKEN_WRITE: WRITE_TOKEN, ...overrides });
const NO_COOKIE_AUTH: Partial<Env> = { AUTH_PASSWORD: undefined, AUTH_SECRET: undefined };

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

test("bearer scopes: read and write tokens open every gated read; only write opens POST /api/admin/*", async () => {
  const env = botEnv();
  for (const token of [READ_TOKEN, WRITE_TOKEN]) {
    for (const url of [OPS, ADMIN]) expect(await (await onRequest(ctx(env, { url, headers: bearer(token) }))).text()).toBe("next");
  }
  const write = (token: string) => ctx(env, { method: "POST", url: ADMIN, body: "{}", headers: bearer(token) });
  expect(await (await onRequest(write(WRITE_TOKEN))).text()).toBe("next");
  // HEAD cannot mutate, so a read token still covers it.
  expect(await (await onRequest(ctx(env, { method: "HEAD", url: ADMIN, headers: bearer(READ_TOKEN) }))).text()).toBe("next");
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const res = await onRequest(ctx(env, { method, url: ADMIN, body: "{}", headers: bearer(READ_TOKEN) }));
    expect(res.status, method).toBe(403);
    expect(await res.json()).toEqual({ error: "insufficient_scope" });
  }
  // A valid cookie outranks a read token on the same request.
  expect(await (await onRequest(ctx(env, { method: "POST", url: ADMIN, body: "{}", cookie: await signIn(env), headers: bearer(READ_TOKEN) }))).text()).toBe("next");
});

test("unknown, malformed, oversized, or unconfigured bearers are a plain 401", async () => {
  const env = botEnv();
  const bad: (string | undefined)[] = [
    undefined,
    "",
    "Bearer",
    `Bearer ${"x".repeat(32)}`,
    WRITE_TOKEN,
    `Basic ${WRITE_TOKEN}`,
    `Bearer ${WRITE_TOKEN} extra`,
    `Bearer ${WRITE_TOKEN}${WRITE_TOKEN}`,
    `Bearer ${"x".repeat(257)}`,
  ];
  for (const header of bad) {
    const res = await onRequest(ctx(env, { url: ADMIN, headers: header === undefined ? {} : { Authorization: header } }));
    expect(res.status, String(header)).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  }
  // A write token is unknown to a deployment that only configured the read token.
  expect((await onRequest(ctx(botEnv({ BOT_TOKEN_WRITE: undefined }), { method: "POST", url: ADMIN, body: "{}", headers: bearer(WRITE_TOKEN) }))).status).toBe(401);
});

test("a configured bot token shorter than 32 chars never matches", async () => {
  expect((await onRequest(ctx(testEnv({}, { BOT_TOKEN_WRITE: "dev-bot-write" }), { url: ADMIN, headers: bearer("dev-bot-write") }))).status).toBe(401);
  expect((await onRequest(ctx(testEnv({}, { BOT_TOKEN_WRITE: "" }), { url: ADMIN, headers: bearer("") }))).status).toBe(401);
  expect((await onRequest(ctx(testEnv({}, { ...NO_COOKIE_AUTH, BOT_TOKEN_WRITE: "dev-bot-write" }), { url: ADMIN, headers: bearer("dev-bot-write") }))).status).toBe(503);
});

test("rotating a token in env rejects the old token", async () => {
  const ROTATED = "rotated-write-token-0123456789abcdef012345";
  const env = botEnv({ BOT_TOKEN_WRITE: ROTATED });
  const write = (token: string) => onRequest(ctx(env, { method: "POST", url: ADMIN, body: "{}", headers: bearer(token) }));
  expect((await write(WRITE_TOKEN)).status).toBe(401);
  expect(await (await write(ROTATED)).text()).toBe("next");
});

test("bearer-only deployment: no cookie auth is 503 only when no usable bot token is configured either", async () => {
  const env = botEnv(NO_COOKIE_AUTH);
  expect(await (await onRequest(ctx(env, { url: OPS, headers: bearer(READ_TOKEN) }))).text()).toBe("next");
  expect((await onRequest(ctx(env, { url: ADMIN }))).status).toBe(401);
  // Without AUTH_PASSWORD / AUTH_SECRET no cookie can ever pass; the bearer on the same request still does.
  expect(await (await onRequest(ctx(env, { url: ADMIN, cookie: `ah_session=${await issueToken(SECRET)}`, headers: bearer(WRITE_TOKEN) }))).text()).toBe("next");
  for (const overrides of [{}, { BOT_TOKEN_READ: "short" }, { BOT_TOKEN_WRITE: "" }]) {
    const res = await onRequest(ctx(testEnv({}, { ...NO_COOKIE_AUTH, ...overrides }), { url: ADMIN, headers: bearer(WRITE_TOKEN) }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "auth_not_configured" });
  }
});

test("/api/auth/* never accepts a bearer: no login, no session, and still 503 without cookie auth", async () => {
  const env = botEnv();
  expect(await (await onRequest(ctx(env, { method: "POST", url: LOGIN, body: "{}", headers: bearer(WRITE_TOKEN) }))).text()).toBe("next");
  expect(await (await session(ctx(env, { url: SESSION, headers: bearer(WRITE_TOKEN) }))).json()).toEqual({ authenticated: false, publicMarket: false });
  expect((await login(ctx(env, { url: LOGIN, body: JSON.stringify({ password: WRITE_TOKEN }), headers: bearer(WRITE_TOKEN) }))).status).toBe(401);
  const body = JSON.stringify({ password: PASSWORD });
  expect((await login(ctx(botEnv(NO_COOKIE_AUTH), { url: LOGIN, body, headers: bearer(WRITE_TOKEN) }))).status).toBe(503);
  expect((await post(botEnv(NO_COOKIE_AUTH), PASSWORD)).status).toBe(503);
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

test("PUBLIC_MARKET=true opens /api/market/* while /api/admin/* (including /api/admin/ops) stays gated", async () => {
  const env = botEnv({ PUBLIC_MARKET: "true" });
  expect(await (await onRequest(ctx(env, { url: OPS }))).text()).toBe("next");
  for (const url of [ADMIN, ADMIN_OPS]) {
    expect((await onRequest(ctx(env, { url }))).status, url).toBe(401);
    expect(await (await onRequest(ctx(env, { url, cookie: await signIn(env) }))).text(), url).toBe("next");
    expect(await (await onRequest(ctx(env, { url, headers: bearer(READ_TOKEN) }))).text(), url).toBe("next");
    expect((await onRequest(ctx(env, { method: "POST", url, body: "{}", headers: bearer(READ_TOKEN) }))).status, url).toBe(403);
  }
  // Public market still never bypasses a broken config for the gated routes.
  expect((await onRequest(ctx(testEnv({}, { PUBLIC_MARKET: "true", AUTH_SECRET: "x" }), { url: ADMIN }))).status).toBe(503);
  expect((await onRequest(ctx(testEnv({}, { PUBLIC_MARKET: "true", AUTH_SECRET: "x" }), { url: ADMIN_OPS }))).status).toBe(503);
});

test("only the exact string \"true\" opens the market", () => {
  for (const value of ["1", "TRUE", "yes", "", undefined]) {
    expect(isPublicPath("/api/market/ops", testEnv({}, { PUBLIC_MARKET: value }))).toBe(false);
  }
});

test("SPA routes, static assets, and the auth endpoints are always public", () => {
  const env = testEnv();
  for (const path of ["/", "/login", "/item/12359", "/alerts", "/deals", "/crafts", "/assets/app.js", "/favicon.svg", "/api/auth/login", "/api/auth/logout", "/api/auth/session"]) {
    expect(isPublicPath(path, env), path).toBe(true);
  }
  for (const path of ["/api/market/ops", "/api/market/items/3", "/api/market/deals", "/api/admin/config", "/API/ADMIN/CONFIG", "/api/unknown"]) {
    expect(isPublicPath(path, env), path).toBe(false);
  }
  // …and the public switch opens every market route alike.
  for (const path of ["/api/market/deals", "/api/market/catalog", "/api/market/tooltip"]) {
    expect(isPublicPath(path, testEnv({}, { PUBLIC_MARKET: "true" })), path).toBe(true);
  }
});

test("mixed-case paths are gated like the router dispatches them: no credential is 401, a read token still cannot write", async () => {
  const env = botEnv();
  const readOnWrite = await onRequest(ctx(env, { method: "POST", url: `${ORIGIN}/api/Admin/Config`, body: "{}", headers: bearer(READ_TOKEN) }));
  expect(readOnWrite.status).toBe(403);
  expect(await readOnWrite.json()).toEqual({ error: "insufficient_scope" });
  for (const url of [`${ORIGIN}/API/ADMIN/CONFIG`, `${ORIGIN}/api/Market/Ops`]) {
    const res = await onRequest(ctx(env, { url }));
    expect(res.status, url).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  }
  const anonymousWrite = await onRequest(ctx(env, { url: `${ORIGIN}/API/Admin/Config`, body: "{}" }));
  expect(anonymousWrite.status).toBe(401);
  const writeToken = await onRequest(ctx(env, { method: "POST", url: `${ORIGIN}/api/Admin/Config`, body: "{}", headers: bearer(WRITE_TOKEN) }));
  expect(await writeToken.text()).toBe("next");
  const cookie = await onRequest(ctx(env, { url: `${ORIGIN}/API/ADMIN/CONFIG`, cookie: await signIn(env) }));
  expect(await cookie.text()).toBe("next");
});
