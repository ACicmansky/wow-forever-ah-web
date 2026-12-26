/**
 * Segment 1 (`wow-forever-config` → `tools/ah_web_export.py`) publishes `schema_version: 1` payloads,
 * gzipped, into Workers KV. These types mirror that exporter; `generated_at` is its ISO-8601 string
 * (epoch seconds are accepted too), `latest_snapshot_ts` / `timestamps` / `last_modified_ts` are epoch seconds,
 * and every price is integer copper.
 */

type GeneratedAt = string | number;

/** Epoch milliseconds for either `generated_at` form (NaN when unparseable). */
export function generatedAtMs(generatedAt: GeneratedAt): number {
  return typeof generatedAt === "number" ? generatedAt * 1000 : Date.parse(generatedAt);
}

/** Newest Blizzard snapshot per `(source, region, ruleset_id, house_id)` scope. */
export interface OpsHouse {
  source: string;
  region: string;
  ruleset_id: number;
  house_id: number;
  snapshot_id: number;
  last_modified_ts: number;
}

/** The collector's `heartbeat.json` as of the export (the cached copy also carries `_asset_updated_at`). */
export interface OpsHeartbeat {
  format_version: number;
  _asset_updated_at?: string;
  /** Optional: the exporter strips internals from the public ops payload when PUBLIC_MARKET=true. */
  repo?: string;
  tag?: string;
  last_run_ts: number;
  last_run_iso: string;
  last_new_snapshot_ts: number;
  last_new_snapshot_iso: string | null;
  last_modified_ts: number;
  status: string;
  consecutive_misses: number;
  consecutive_errors: number;
  last_error?: string | null;
  latest_increment?: string | null;
  release_asset_count: number;
  compacted_days: string[];
  alerts_status: string | null;
}

export interface OpsPayload {
  schema_version: 1;
  generated_at: GeneratedAt;
  latest_snapshot_ts: number | null;
  houses: OpsHouse[];
  item_count: number;
  heartbeat: OpsHeartbeat | null;
  alerts_status: string | null;
  config_version: number | null;
  config_source: string; // "file" | "kv"
}

export const CATALOG_COLS = [
  "item_id",
  "name",
  "quality",
  "class_id",
  "subclass_id",
  "sell_price",
  "item_level",
  "required_level",
  "is_stackable",
  "is_equippable",
  "house_id",
  "min_price",
  "low30",
  "median_7d",
  "supply",
  "sold_low_day",
  "relist_noise",
  "dos",
  "demand_conf",
  "is_random_suffix",
  // Timing columns (trailing, backward compatible): a payload written before them lacks these keys and
  // `catalogItems()` resolves them to null, exactly like a flat or under-sampled item.
  "best_buy_hour", // UTC start hour 0..23 of the best 3-hour buy window
  "best_buy_pct", // % vs the 7d median effective price, 1 decimal
  "best_sell_hour",
  "best_sell_pct",
] as const;

export type CatalogCol = (typeof CATALOG_COLS)[number];

/** `ah_quant.demand_confidence`: real-sales proof behind the price. */
export type DemandConfidence = "HIGH" | "MED" | "LOW";

/** One catalog row; the positional `cols` are resolved by `catalogItems()`. */
export interface CatalogItem {
  item_id: number;
  name: string | null;
  quality: string | null; // e.g. "RARE"
  class_id: number;
  subclass_id: number;
  sell_price: number;
  item_level: number;
  required_level: number;
  is_stackable: 0 | 1;
  is_equippable: 0 | 1;
  house_id: number;
  min_price: number;
  low30: number;
  median_7d: number | null;
  supply: number;
  sold_low_day: number; // sales per day at the low price (0 when unknown)
  relist_noise: number | null; // relisted qty / sold-low; null without confident sales
  dos: number | null; // days of supply; null without confident sales
  demand_conf: DemandConfidence;
  is_random_suffix: boolean;
  best_buy_hour: number | null; // never undefined: absent in an older payload → null
  best_buy_pct: number | null;
  best_sell_hour: number | null;
  best_sell_pct: number | null;
}

export interface CatalogPayload {
  schema_version: 1;
  generated_at: GeneratedAt;
  cols: string[];
  rows: unknown[][];
}

const TIMING_COLS = new Set<string>(["best_buy_hour", "best_buy_pct", "best_sell_hour", "best_sell_pct"]);

/** Typed view of every catalog row (trusted: it comes from our own exporter, so values are not re-validated). */
export function catalogItems(payload: CatalogPayload): CatalogItem[] {
  const index = new Map(payload.cols.map((col, i) => [col, i]));
  return payload.rows.map(
    (row) =>
      Object.fromEntries(
        CATALOG_COLS.map((col) => {
          const value = row[index.get(col) ?? -1];
          return [col, TIMING_COLS.has(col) ? (value ?? null) : value];
        }),
      ) as unknown as CatalogItem,
  );
}

/** `[ts_idx, min, low30, med, supply, sold_low, relist]` — `ts_idx` points into `ItemShardPayload.timestamps`. */
export type Bar = [number, number, number, number, number, number, number];

export const BAR_COLS = ["ts_idx", "min", "low30", "med", "supply", "sold_low", "relist"] as const;

export interface ItemShardPayload {
  schema_version: 1;
  shard: number; // item_id % 16
  generated_at: GeneratedAt;
  timestamps: number[];
  cols: string[];
  bars: Record<string, Bar[]>; // "<item_id>" → bars
  books: Record<string, [number, number][]>; // "<item_id>" → newest order-book ladder [unit_price, qty]
}

/** A fired alert — `_alert_payload` in `tools/ah_alerts.py` plus the rule-specific detail keys. */
export interface AlertCandidate {
  rule: string;
  key: string; // "<rule>:<item_id>"
  itemID: number;
  name: string;
  metric: number | string; // the gated value, e.g. profit copper (float) or a text metric
  direction: string;
  line: string;
  bypassQuiet: boolean;
  [detail: string]: unknown;
}

/** An alert held back by quiet hours, cooldown, or digest spacing. */
export interface SuppressedCandidate {
  key: string;
  reason: string; // "quiet_hours" | "cooldown" | "digest_spacing" | ...
  line: string;
}

export interface RejectedCandidate {
  rule: string;
  name: string;
  reason: string;
}

export interface AlertCandidatesPayload {
  schema_version: 1;
  generated_at: GeneratedAt;
  snapshot_ts: number;
  config_version: number | null;
  config_source: string;
  firing: AlertCandidate[];
  suppressed: SuppressedCandidate[];
  rejected: RejectedCandidate[];
}

export interface WatchlistEntry {
  item_id: number;
  name: string;
  max_unit_copper: number;
  min_depth: number;
  enabled: boolean;
}

export interface QuietHours {
  enabled: boolean;
  timezone: string;
  start: string; // "HH:MM"
  end: string; // "HH:MM"
  watchlist_bypass_quiet: boolean;
}

/** Threshold sets are typed like the shipped defaults: booleans, numbers, or null. */
export type RuleSet = Record<string, boolean | number | null>;

/**
 * KV key `config:alerts`: the shareable subset of `tools/cloud_alerts_config.json` (never `ntfy`,
 * `windows_toast`, `webhook_url`, `sell_exit`, `craft_spike`) plus `version` + `updated_at` + `updated_by`.
 * Validated by `validate_shared_alert_rules` on the Python side.
 */
export interface SharedAlertConfig {
  version: number; // integer; optimistic lock for web edits
  updated_at?: number; // epoch seconds
  updated_by?: string; // who saved this version: "web" or the bot envelope's `actor`
  enabled?: boolean;
  quiet_hours?: QuietHours;
  cooldown_hours?: number;
  retrigger_improve_pct?: number;
  min_digest_interval_minutes?: number;
  max_alerts_per_digest?: number;
  keep_items?: { item_id: number; name: string }[];
  thresholds?: {
    watchlist?: WatchlistEntry[];
    big_ticket?: RuleSet;
    raid_herb_cycle?: RuleSet;
    micro_reset?: RuleSet;
    commodity_dip?: RuleSet;
  };
}
