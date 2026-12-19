import { expect, test } from "vitest";
import { onRequestPost as login } from "../functions/api/auth/login";
import { onRequestPost as logout } from "../functions/api/auth/logout";
import { onRequestGet as session } from "../functions/api/auth/session";
import { ORIGIN, ctx, signIn, testEnv } from "./ctx";

const LOGIN = `${ORIGIN}/api/auth/login`;

test("login: malformed JSON and non-string passwords are 401, never a 500", async () => {
  const env = testEnv();
  for (const body of ["{not json", "{}", '{"password":123}', '{"password":null}', '{"password":["x"]}']) {
    expect((await login(ctx(env, { body, url: LOGIN }))).status).toBe(401);
  }
});

test("login: oversized bodies are refused before being read", async () => {
  const res = await login(ctx(testEnv(), { body: "{}", headers: { "Content-Length": "5000" }, url: LOGIN }));
  expect(res.status).toBe(413);
});

test("session reports cookie validity and the market visibility flag", async () => {
  const env = testEnv();
  expect(await (await session(ctx(env))).json()).toEqual({ authenticated: false, publicMarket: false });
  const cookie = await signIn(env);
  expect(await (await session(ctx(env, { cookie }))).json()).toEqual({ authenticated: true, publicMarket: false });
  const open = testEnv({}, { PUBLIC_MARKET: "true" });
  expect(await (await session(ctx(open, { cookie }))).json()).toEqual({ authenticated: true, publicMarket: true });
  expect(await (await session(ctx(testEnv({}, { AUTH_SECRET: "weak" }), { cookie }))).json()).toEqual({
    authenticated: false,
    publicMarket: false,
  });
});

test("logout clears the cookie", async () => {
  const res = await logout(ctx(testEnv(), { url: `${ORIGIN}/api/auth/logout` }));
  expect(res.status).toBe(200);
  expect(res.headers.get("Set-Cookie")).toMatch(/^ah_session=; Path=\/; Max-Age=0; HttpOnly; SameSite=Lax/);
});
