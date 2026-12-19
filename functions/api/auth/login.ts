import { authSecret, issueToken, json, passwordMatches, sessionCookie, type Env } from "../../_lib/auth";

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const secret = authSecret(env);
  const expected = env.AUTH_PASSWORD;
  if (!secret || !expected) return json({ error: "auth_not_configured" }, 503);
  if (Number(request.headers.get("Content-Length")) > 4096) return json({ error: "payload_too_large" }, 413);
  const body = (await request.json().catch(() => null)) as { password?: unknown } | null;
  const password = body?.password;
  if (typeof password !== "string" || !(await passwordMatches(expected, password))) {
    return json({ error: "invalid_password" }, 401);
  }
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(request, await issueToken(secret)) });
};
