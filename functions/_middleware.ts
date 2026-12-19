import { authSecret, isPublicMarket, json, sessionExpiry, type Env } from "./_lib/auth";

/**
 * Route classes — the whole auth boundary of the app.
 *  - public: the SPA + static assets, `/api/auth/*`, and the market routes once PUBLIC_MARKET === "true"
 *  - session: everything else under `/api/` (market while private, `/api/admin/*` always, unknown `/api/*`)
 */
export function isPublicPath(path: string, env: Env): boolean {
  if (!path.startsWith("/api/")) return true;
  if (path.startsWith("/api/auth/")) return true;
  return path.startsWith("/api/market/") && isPublicMarket(env); // the public switch
}

export const onRequest: PagesFunction<Env> = async (ctx) => {
  const { request, env, next } = ctx;
  if (isPublicPath(new URL(request.url).pathname, env)) return next();
  if (!authSecret(env)) return json({ error: "auth_not_configured" }, 503);
  if ((await sessionExpiry(env, request.headers.get("Cookie"))) === null) return json({ error: "unauthorized" }, 401);
  return next();
};
