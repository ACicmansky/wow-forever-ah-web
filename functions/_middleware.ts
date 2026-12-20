import { authSecret, botAuthConfigured, botScope, isPublicMarket, json, sessionExpiry, type Env } from "./_lib/auth";

/**
 * Route classes — the whole auth boundary of the app.
 *  - public: the SPA + static assets, `/api/auth/*`, and the market routes once PUBLIC_MARKET === "true"
 *  - session: everything else under `/api/` (market while private, `/api/admin/*` always, unknown `/api/*`)
 * Gated routes take the session cookie, or a Bearer read token (reads only), or a Bearer write token.
 * The header is never consulted on `/api/auth/*` because those paths are public, not gated.
 */
export function isPublicPath(rawPath: string, env: Env): boolean {
  const path = rawPath.toLowerCase();
  if (!path.startsWith("/api/")) return true;
  if (path.startsWith("/api/auth/")) return true;
  return path.startsWith("/api/market/") && isPublicMarket(env); // the public switch
}

export const onRequest: PagesFunction<Env> = async (ctx) => {
  const { request, env, next } = ctx;
  const path = new URL(request.url).pathname.toLowerCase();
  if (isPublicPath(path, env)) return next();
  // Fail closed only when no auth at all could ever pass; otherwise a bad credential is a plain 401.
  if (!authSecret(env) && !botAuthConfigured(env)) return json({ error: "auth_not_configured" }, 503);
  if ((await sessionExpiry(env, request.headers.get("Cookie"))) !== null) return next();
  const scope = await botScope(env, request);
  const mutating = path.startsWith("/api/admin/") && request.method !== "GET" && request.method !== "HEAD";
  if (scope === "write" || (scope === "read" && !mutating)) return next();
  return scope === "read" ? json({ error: "insufficient_scope" }, 403) : json({ error: "unauthorized" }, 401);
};
