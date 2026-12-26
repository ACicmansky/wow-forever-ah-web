/** Polls `GET /api/admin/ops` when signed in or `GET /api/market/ops` otherwise and turns it into a green/amber/red freshness signal. */
import { useEffect, useState } from "react";
import { redactPublicOps } from "../../functions/_lib/ops";
import { ApiError, api } from "./api";
import type { OpsPayload } from "../types/ah";

export const POLL_MS = 60_000;
export const AMBER_AFTER_SEC = 75 * 60; // one hourly collector run missed
export const RED_AFTER_SEC = 2 * 3600; // the collector's own staleness alarm (staleness.max_age_hours)

export interface Ops {
  data: OpsPayload | null;
  error: string | null;
}

export type Level = "green" | "amber" | "red";

export function freshness(ops: Ops, now = Date.now()): { level: Level; ageSec: number | null } {
  if (!ops.data) return { level: "red", ageSec: null };
  const ageSec = ops.data.latest_snapshot_ts === null ? null : now / 1000 - ops.data.latest_snapshot_ts;
  const level: Level =
    ops.error || ageSec === null || ageSec >= RED_AFTER_SEC ? "red" : ageSec >= AMBER_AFTER_SEC ? "amber" : "green";
  return { level, ageSec };
}

export function formatAge(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

const describe = (err: unknown): string =>
  err instanceof ApiError && err.status === 404 ? "ops snapshot not published yet" : err instanceof Error ? err.message : String(err);

export function fetchOps(authenticated: boolean): Promise<OpsPayload> {
  return authenticated ? api.adminOps() : api.ops();
}

export function useOps(enabled: boolean, authenticated = false): Ops {
  const [ops, setOps] = useState<Ops>({ data: null, error: null });
  useEffect(() => {
    if (!enabled) {
      setOps({ data: null, error: null });
      return;
    }
    if (!authenticated) {
      setOps((prev) => (prev.data ? { ...prev, data: redactPublicOps(prev.data) ?? null } : prev));
    }
    let timer: number | undefined;
    let alive = true;
    const tick = async () => {
      try {
        const data = await fetchOps(authenticated);
        if (alive) setOps({ data, error: null });
      } catch (err) {
        if (alive) setOps((prev) => ({ ...prev, error: describe(err) }));
      } finally {
        if (alive) timer = window.setTimeout(tick, POLL_MS);
      }
    };
    tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [enabled, authenticated]);
  return ops;
}

/** Local time string for an epoch in milliseconds. */
export function formatTime(epochMs: number): string {
  return new Date(epochMs).toLocaleString();
}
