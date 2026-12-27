/**
 * Thin fetch wrapper for the Pages Functions API. Any 401 outside `/api/auth/*` means the session is
 * gone → `/login?next=<this path and query>`, so signing in lands back where the visitor was.
 */
import type { CraftsPayload, OpsPayload, PublicOpsPayload } from "../types/ah";
import { loginPath } from "./router";

export interface Session {
  authenticated: boolean;
  publicMarket: boolean;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`API ${status}: ${body.slice(0, 200)}`);
    this.name = "ApiError";
  }
}

/** `/login?next=<pathname + search>`; null when already on `/login` so a 401 there never loops. */
export function lostSessionRedirect(pathname: string, search: string): string | null {
  return pathname === "/login" || pathname.startsWith("/login/") ? null : loginPath(`${pathname}${search}`);
}

/** Sends the browser to the sign-in page, keeping the current page as `next`. No-op off the page. */
export function redirectToLogin(): void {
  if (typeof window === "undefined") return;
  const to = lostSessionRedirect(window.location.pathname, window.location.search);
  if (to) window.location.replace(to);
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (res.status === 401 && !path.startsWith("/api/auth/")) redirectToLogin();
  if (!res.ok) throw new ApiError(res.status, await res.text());
  return res.json() as Promise<T>;
}

const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: "POST", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });

export const api = {
  session: () => request<Session>("/api/auth/session"),
  login: (password: string) => post<{ ok: true }>("/api/auth/login", { password }),
  logout: () => post<{ ok: true }>("/api/auth/logout"),
  ops: () => request<PublicOpsPayload>("/api/market/ops"),
  adminOps: () => request<OpsPayload>("/api/admin/ops"),
  crafts: () => request<CraftsPayload>("/api/market/crafts"),
};
