/** Thin fetch wrapper for the Pages Functions API. Any 401 outside `/api/auth/*` means the session is gone → `/login`. */
import type { OpsPayload } from "../types/ah";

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

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (res.status === 401 && !path.startsWith("/api/auth/") && typeof window !== "undefined") {
    window.location.replace("/login");
  }
  if (!res.ok) throw new ApiError(res.status, await res.text());
  return res.json() as Promise<T>;
}

const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: "POST", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });

export const api = {
  session: () => request<Session>("/api/auth/session"),
  login: (password: string) => post<{ ok: true }>("/api/auth/login", { password }),
  logout: () => post<{ ok: true }>("/api/auth/logout"),
  // Gzipped KV payloads decompress transparently in fetch.
  ops: () => request<OpsPayload>("/api/market/ops"),
};
