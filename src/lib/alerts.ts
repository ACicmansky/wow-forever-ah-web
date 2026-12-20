/**
 * Client-side API helpers, defaults, live watchlist cap checks, and config diffing for `/alerts`.
 * Shares validation with `functions/_lib/config-validation.ts` so UI feedback matches server rules.
 */
import { ApiError } from "./api";
import { formatMoney } from "./money";
import type {
  AlertCandidatesPayload,
  CatalogItem,
  CatalogPayload,
  ItemShardPayload,
  QuietHours,
  RuleSet,
  SharedAlertConfig,
  WatchlistEntry,
} from "../types/ah";
import {
  RULE_SCHEMAS,
  validateSharedAlertConfig,
  type RuleName,
  type ValidationError,
} from "../../functions/_lib/config-validation";

export { validateSharedAlertConfig, type RuleName, type ValidationError };

export const DEFAULT_QUIET_HOURS: QuietHours = {
  enabled: true,
  timezone: "Europe/Prague",
  start: "04:00",
  end: "09:00",
  watchlist_bypass_quiet: false,
};

export const DEFAULT_RULES: Record<RuleName, RuleSet> = {
  big_ticket: {
    enabled: true,
    min_profit_copper: 50000,
    min_roi_pct: 30,
    exclude_gear: true,
    max_days_of_supply: 5,
    max_cheap_qty: 3,
    max_bankroll_share: 0.25,
    gear_max_bankroll_share: 0.15,
    gear_deflation_pct: 5,
    max_cost_copper: null,
    min_sold_low: 10,
    min_sold_bars: 10,
    min_confidence_ratio: 0.3,
    max_relist_noise: 6.5,
  },
  raid_herb_cycle: {
    enabled: true,
    cooldown_hours: 12,
    allow_retrigger: false,
  },
  micro_reset: {
    enabled: false,
    cooldown_hours: 1,
  },
  commodity_dip: {
    enabled: false,
    min_dip_pct: 20,
    min_sold_per_day: 100,
    max_absorption_hours: 1,
    max_day_drift_pct: 10,
    min_net_roi_pct: 15,
    min_depth_units: 20,
    max_bait_ratio: 0.75,
    max_vs_7d_median_ratio: 1,
    min_7d_bars: 24,
    max_trade_units: 100,
  },
};

export interface EditorAlertConfig extends SharedAlertConfig {
  version: number;
  enabled: boolean;
  quiet_hours: QuietHours;
  cooldown_hours: number;
  retrigger_improve_pct: number;
  min_digest_interval_minutes: number;
  max_alerts_per_digest: number;
  keep_items: { item_id: number; name: string }[];
  thresholds: {
    watchlist: WatchlistEntry[];
    big_ticket: RuleSet;
    raid_herb_cycle: RuleSet;
    micro_reset: RuleSet;
    commodity_dip: RuleSet;
  };
}

export function createDefaultAlertConfig(): EditorAlertConfig {
  return {
    version: 0,
    enabled: true,
    quiet_hours: { ...DEFAULT_QUIET_HOURS },
    cooldown_hours: 12,
    retrigger_improve_pct: 25,
    min_digest_interval_minutes: 30,
    max_alerts_per_digest: 5,
    keep_items: [],
    thresholds: {
      watchlist: [],
      big_ticket: { ...DEFAULT_RULES.big_ticket },
      raid_herb_cycle: { ...DEFAULT_RULES.raid_herb_cycle },
      micro_reset: { ...DEFAULT_RULES.micro_reset },
      commodity_dip: { ...DEFAULT_RULES.commodity_dip },
    },
  };
}

function pickRuleKeys(rule: RuleName, raw: RuleSet | undefined): RuleSet {
  const out: RuleSet = { ...DEFAULT_RULES[rule] };
  if (!raw) return out;
  for (const key of Object.keys(RULE_SCHEMAS[rule])) {
    if (Object.prototype.hasOwnProperty.call(raw, key) && raw[key] !== undefined) out[key] = raw[key];
  }
  return out;
}

/** Merges any partial/loaded KV config onto full defaults so every editor control has a defined value. */
export function normalizeConfigForEditor(raw: SharedAlertConfig | null): EditorAlertConfig {
  const base = createDefaultAlertConfig();
  if (!raw) return base;
  return {
    version: raw.version ?? 0,
    ...(raw.updated_at !== undefined ? { updated_at: raw.updated_at } : {}),
    enabled: raw.enabled ?? base.enabled,
    quiet_hours: {
      enabled: raw.quiet_hours?.enabled ?? base.quiet_hours.enabled,
      timezone: raw.quiet_hours?.timezone ?? base.quiet_hours.timezone,
      start: raw.quiet_hours?.start ?? base.quiet_hours.start,
      end: raw.quiet_hours?.end ?? base.quiet_hours.end,
      watchlist_bypass_quiet: raw.quiet_hours?.watchlist_bypass_quiet ?? base.quiet_hours.watchlist_bypass_quiet,
    },
    cooldown_hours: raw.cooldown_hours ?? base.cooldown_hours,
    retrigger_improve_pct: raw.retrigger_improve_pct ?? base.retrigger_improve_pct,
    min_digest_interval_minutes: raw.min_digest_interval_minutes ?? base.min_digest_interval_minutes,
    max_alerts_per_digest: raw.max_alerts_per_digest ?? base.max_alerts_per_digest,
    keep_items: raw.keep_items ? raw.keep_items.map(({ item_id, name }) => ({ item_id, name })) : [],
    thresholds: {
      watchlist: raw.thresholds?.watchlist
        ? raw.thresholds.watchlist.map(({ item_id, name, max_unit_copper, min_depth, enabled }) => ({
            item_id,
            name: name ?? "",
            max_unit_copper,
            min_depth,
            enabled: enabled ?? true,
          }))
        : [],
      big_ticket: pickRuleKeys("big_ticket", raw.thresholds?.big_ticket),
      raid_herb_cycle: pickRuleKeys("raid_herb_cycle", raw.thresholds?.raid_herb_cycle),
      micro_reset: pickRuleKeys("micro_reset", raw.thresholds?.micro_reset),
      commodity_dip: pickRuleKeys("commodity_dip", raw.thresholds?.commodity_dip),
    },
  };
}

async function fetchOrNull<T>(path: string): Promise<T | null> {
  const res = await fetch(path);
  if (res.status === 401) window.location.replace("/login");
  if (res.status === 404) return null;
  if (!res.ok) throw new ApiError(res.status, await res.text());
  return res.json() as Promise<T>;
}

export const fetchAlertConfig = () => fetchOrNull<SharedAlertConfig>("/api/admin/config");
export const fetchAlertCandidates = () => fetchOrNull<AlertCandidatesPayload>("/api/admin/alert-candidates");
export const fetchCatalog = () => fetchOrNull<CatalogPayload>("/api/market/catalog");
export const fetchItemShard = (shard: number) => fetchOrNull<ItemShardPayload>(`/api/market/items/${shard}`);

export type SaveConfigResult =
  | { ok: true; config: SharedAlertConfig }
  | { ok: false; kind: "conflict"; currentVersion: number; currentConfig: SharedAlertConfig | null }
  | { ok: false; kind: "validation"; errors: ValidationError[]; message?: string };

export async function saveAlertConfig(expectedVersion: number, config: SharedAlertConfig): Promise<SaveConfigResult> {
  const res = await fetch("/api/admin/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expected_version: expectedVersion, config }),
  });
  if (res.status === 401) window.location.replace("/login");
  const text = await res.text();
  if (res.status === 200) return { ok: true, config: JSON.parse(text) as SharedAlertConfig };
  if (res.status === 409) {
    const body = JSON.parse(text) as { current_version: number; current_config: SharedAlertConfig | null };
    return { ok: false, kind: "conflict", currentVersion: body.current_version, currentConfig: body.current_config ?? null };
  }
  if (res.status === 400) {
    try {
      const body = JSON.parse(text) as { errors?: ValidationError[]; message?: string };
      return { ok: false, kind: "validation", errors: body.errors ?? [], message: body.message };
    } catch {
      return { ok: false, kind: "validation", errors: [], message: text };
    }
  }
  throw new ApiError(res.status, text);
}

/** Shard index matching `tools/ah_web_export.py` (`item_id % 16`). */
export function itemShard(itemId: number): number {
  return ((itemId % 16) + 16) % 16;
}

/** Total units currently listed at `unit_price <= maxUnitCopper` from the newest order-book ladder. */
export function cumulativeDepthAtCap(book: [number, number][] | undefined, maxUnitCopper: number): number | null {
  if (book === undefined) return null;
  let total = 0;
  for (const [unitPrice, qty] of book) {
    if (unitPrice <= maxUnitCopper && qty > 0) total += qty;
  }
  return total;
}

/** Flags watchlist targets whose cap is at or above the 7-day median (stale cap warning). */
export function isStaleCap(maxUnitCopper: number, median7d: number | null | undefined): boolean {
  return median7d != null && Number.isFinite(median7d) && median7d > 0 && maxUnitCopper >= median7d;
}

export type WatchlistCapStatus = "would_trigger" | "thin_depth" | "above_cap" | "no_book";

export interface WatchlistEvaluation {
  depthAtCap: number | null;
  status: WatchlistCapStatus;
  staleCap: boolean;
}

/**
 * Simple live watchlist check against the newest order-book ladder:
 * - `would_trigger`: live depth at `<= cap` meets or exceeds `min_depth`
 * - `thin_depth`: some listings exist at `<= cap`, but below `min_depth`
 * - `above_cap`: zero listings at `<= cap` (or catalog `min_price > cap` when book unavailable)
 * - `no_book`: no order book loaded and catalog cannot rule out supply at cap
 */
export function evaluateWatchlistTarget(
  entry: Pick<WatchlistEntry, "max_unit_copper" | "min_depth">,
  catalogItem: Pick<CatalogItem, "min_price" | "median_7d"> | undefined,
  book: [number, number][] | undefined,
): WatchlistEvaluation {
  const staleCap = isStaleCap(entry.max_unit_copper, catalogItem?.median_7d);
  const depthAtCap = cumulativeDepthAtCap(book, entry.max_unit_copper);
  if (depthAtCap !== null) {
    const status: WatchlistCapStatus =
      depthAtCap >= entry.min_depth ? "would_trigger" : depthAtCap > 0 ? "thin_depth" : "above_cap";
    return { depthAtCap, status, staleCap };
  }
  const status: WatchlistCapStatus =
    catalogItem && catalogItem.min_price > entry.max_unit_copper ? "above_cap" : "no_book";
  return { depthAtCap: null, status, staleCap };
}

/** Suggests a cap 15% below the lower of `low30` and `median_7d` so new targets do not start stale. */
export function suggestedCapCopper(item: Pick<CatalogItem, "min_price" | "low30" | "median_7d">): number {
  const live = item.low30 > 0 ? item.low30 : item.min_price;
  const ref = item.median_7d != null && item.median_7d > 0 ? Math.min(live, item.median_7d) : live;
  return Math.max(1, Math.floor(ref * 0.85));
}

export function suggestedMinDepth(item: Pick<CatalogItem, "is_stackable">): number {
  return item.is_stackable === 1 ? 20 : 1;
}

/** Fast catalog lookup matching exact item_id, name prefix, or substring. */
export function searchCatalog(items: CatalogItem[], query: string, limit = 20): CatalogItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const exactId = /^\d+$/.test(q) ? Number(q) : null;
  const exact: CatalogItem[] = [];
  const prefix: CatalogItem[] = [];
  const contains: CatalogItem[] = [];

  for (const item of items) {
    if (exactId !== null && item.item_id === exactId) {
      exact.push(item);
      continue;
    }
    const name = item.name?.toLowerCase() ?? "";
    const idText = String(item.item_id);
    if (name.startsWith(q) || idText.startsWith(q)) {
      prefix.push(item);
    } else if (name.includes(q)) {
      contains.push(item);
    }
  }
  return [...exact, ...prefix, ...contains].slice(0, limit);
}

export interface ConfigDiffEntry {
  path: string;
  kind: "added" | "removed" | "changed";
  before?: string;
  after?: string;
}

function formatDiffValue(key: string, value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "number" && key.endsWith("_copper")) return formatMoney(value);
  if (typeof value === "string") return `"${value}"`;
  return String(value);
}

function formatWatchlistSummary(entry: WatchlistEntry): string {
  return `cap ${formatMoney(entry.max_unit_copper)}, depth >= ${entry.min_depth}${entry.enabled ? "" : " (paused)"}`;
}

/** Computes a human-readable field diff between loaded and draft configs (ignoring version/updated_at). */
export function diffConfigs(base: EditorAlertConfig, draft: EditorAlertConfig): ConfigDiffEntry[] {
  const diffs: ConfigDiffEntry[] = [];

  for (const key of ["enabled", "cooldown_hours", "retrigger_improve_pct", "min_digest_interval_minutes", "max_alerts_per_digest"] as const) {
    if (base[key] !== draft[key]) {
      diffs.push({ path: key, kind: "changed", before: formatDiffValue(key, base[key]), after: formatDiffValue(key, draft[key]) });
    }
  }

  for (const key of ["enabled", "start", "end", "timezone", "watchlist_bypass_quiet"] as const) {
    if (base.quiet_hours[key] !== draft.quiet_hours[key]) {
      diffs.push({
        path: `quiet_hours.${key}`,
        kind: "changed",
        before: formatDiffValue(key, base.quiet_hours[key]),
        after: formatDiffValue(key, draft.quiet_hours[key]),
      });
    }
  }

  const baseKeep = new Map(base.keep_items.map((item) => [item.item_id, item]));
  const draftKeep = new Map(draft.keep_items.map((item) => [item.item_id, item]));
  for (const item of draft.keep_items) {
    const prev = baseKeep.get(item.item_id);
    if (!prev) {
      diffs.push({ path: `keep_items.#${item.item_id}`, kind: "added", after: item.name });
    } else if (prev.name !== item.name) {
      diffs.push({ path: `keep_items.#${item.item_id}.name`, kind: "changed", before: prev.name, after: item.name });
    }
  }
  for (const item of base.keep_items) {
    if (!draftKeep.has(item.item_id)) {
      diffs.push({ path: `keep_items.#${item.item_id}`, kind: "removed", before: item.name });
    }
  }

  const baseWatch = new Map(base.thresholds.watchlist.map((entry) => [entry.item_id, entry]));
  const draftWatch = new Map(draft.thresholds.watchlist.map((entry) => [entry.item_id, entry]));
  for (const entry of draft.thresholds.watchlist) {
    const prev = baseWatch.get(entry.item_id);
    const label = entry.name ? `${entry.name} (#${entry.item_id})` : `#${entry.item_id}`;
    if (!prev) {
      diffs.push({ path: `watchlist: ${label}`, kind: "added", after: formatWatchlistSummary(entry) });
    } else {
      for (const field of ["name", "max_unit_copper", "min_depth", "enabled"] as const) {
        if (prev[field] !== entry[field]) {
          diffs.push({
            path: `watchlist: ${label}.${field}`,
            kind: "changed",
            before: formatDiffValue(field, prev[field]),
            after: formatDiffValue(field, entry[field]),
          });
        }
      }
    }
  }
  for (const entry of base.thresholds.watchlist) {
    if (!draftWatch.has(entry.item_id)) {
      const label = entry.name ? `${entry.name} (#${entry.item_id})` : `#${entry.item_id}`;
      diffs.push({ path: `watchlist: ${label}`, kind: "removed", before: formatWatchlistSummary(entry) });
    }
  }

  for (const rule of ["big_ticket", "raid_herb_cycle", "micro_reset", "commodity_dip"] as const) {
    const a = base.thresholds[rule];
    const b = draft.thresholds[rule];
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      if (a[key] !== b[key]) {
        diffs.push({
          path: `thresholds.${rule}.${key}`,
          kind: "changed",
          before: formatDiffValue(key, a[key] ?? null),
          after: formatDiffValue(key, b[key] ?? null),
        });
      }
    }
  }

  return diffs;
}

/** Extracts trailing integer item ID from alert keys like `"watchlist:12359"` or `"big_ticket:15758"`. */
export function parseKeyItemId(key: string): number | null {
  const match = /:(\d+)$/.exec(key);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id >= 1 ? id : null;
}

/** Splits a Python rejection string like `"above_cap 23s 10c > 19s 00c"` into its leading gate tag and remainder. */
export function parseGateTag(reason: string): { tag: string | null; rest: string } {
  const match = /^([a-z][a-z0-9_]*)(?:\s+(.*))?$/.exec(reason);
  if (!match) return { tag: null, rest: reason };
  return { tag: match[1]!, rest: match[2] ?? "" };
}
