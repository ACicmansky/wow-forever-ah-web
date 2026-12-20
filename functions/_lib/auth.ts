/**
 * Shared helpers for the Pages Functions: env shape, JSON responses, the single-user HMAC-SHA256
 * cookie session, and the scoped Bearer tokens for bot/CLI clients. Nothing here parses market
 * payloads (keep the Worker under the 10 ms free-tier CPU cap).
 */

export interface Env {
  AH_KV: KVNamespace;
  AUTH_PASSWORD?: string;
  AUTH_SECRET?: string;
  PUBLIC_MARKET?: string;
  BOT_TOKEN_READ?: string;
  BOT_TOKEN_WRITE?: string;
}

export const SESSION_COOKIE = "ah_session";
export const SESSION_MAX_AGE = 30 * 86400; // seconds
const MIN_SECRET_LEN = 16;
/** A configured bot token shorter than this is a placeholder and never matches. */
const MIN_BOT_TOKEN_LEN = 32;
const MAX_BOT_TOKEN_LEN = 256;
const BEARER = /^Bearer +(\S+)$/i;

export type BotScope = "read" | "write";

const usableBotToken = (token: string | undefined): token is string => !!token && token.length >= MIN_BOT_TOKEN_LEN;

/** Whether any bot token that could ever match is configured — tells the middleware a 401 apart from a 503. */
export const botAuthConfigured = (env: Env): boolean =>
  usableBotToken(env.BOT_TOKEN_WRITE) || usableBotToken(env.BOT_TOKEN_READ);

/**
 * Scope of the request's `Authorization: Bearer <token>`, or null when the header is missing or
 * malformed, the token is longer than 256 chars, or it matches no configured (≥32 char) token.
 */
export async function botScope(env: Env, request: Request): Promise<BotScope | null> {
  const token = BEARER.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (!token || token.length > MAX_BOT_TOKEN_LEN) return null;
  if (usableBotToken(env.BOT_TOKEN_WRITE) && (await passwordMatches(env.BOT_TOKEN_WRITE, token))) return "write";
  if (usableBotToken(env.BOT_TOKEN_READ) && (await passwordMatches(env.BOT_TOKEN_READ, token))) return "read";
  return null;
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

/** The HMAC secret, or null when AUTH_PASSWORD / AUTH_SECRET are missing or weak — callers must fail closed. */
export function authSecret(env: Env): string | null {
  const secret = env.AUTH_SECRET ?? "";
  return env.AUTH_PASSWORD && secret.length >= MIN_SECRET_LEN ? secret : null;
}

export const isPublicMarket = (env: Env): boolean => env.PUBLIC_MARKET === "true";

const encode = (text: string) => new TextEncoder().encode(text);

async function hmac(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encode(payload)));
  return btoa(String.fromCharCode(...sig)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Compare of two equal-length strings (hex digests, signatures) that does not stop at the first difference. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encode(text)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Both strings are hashed first so the comparison never depends on where they differ (also hides token length). */
export async function passwordMatches(expected: string, given: string): Promise<boolean> {
  return timingSafeEqual(await sha256Hex(expected), await sha256Hex(given));
}

/** Cookie value: `<expiry unix seconds>.<base64url HMAC of the expiry>`. */
export async function issueToken(secret: string, now: number = Date.now() / 1000): Promise<string> {
  const exp = Math.floor(now) + SESSION_MAX_AGE;
  return `${exp}.${await hmac(secret, String(exp))}`;
}

/** The token's expiry when its signature is valid and it has not expired, else null. */
export async function verifyToken(secret: string, token: string | null | undefined, now: number = Date.now() / 1000): Promise<number | null> {
  if (!token) return null;
  const parts = token.split(".");
  const exp = parts[0];
  const sig = parts[1];
  if (parts.length !== 2 || !exp || !sig || !/^\d{1,12}$/.test(exp)) return null;
  if (!(await timingSafeEqual(await hmac(secret, exp), sig))) return null;
  return Number(exp) > now ? Number(exp) : null;
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of header?.split(";") ?? []) {
    const [name, ...rest] = part.trim().split("=");
    if (name) out[name] = rest.join("=");
  }
  return out;
}

export function sessionExpiry(env: Env, cookieHeader: string | null): Promise<number | null> {
  const secret = authSecret(env);
  return secret ? verifyToken(secret, parseCookies(cookieHeader)[SESSION_COOKIE]) : Promise.resolve(null);
}

/** `Secure` only on HTTPS so plain-http local dev still stores the cookie. */
export function sessionCookie(request: Request, token: string, maxAge: number = SESSION_MAX_AGE): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}
