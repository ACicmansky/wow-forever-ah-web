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

export interface PublicOpsPayload {
  schema_version: 1;
  generated_at: GeneratedAt;
  latest_snapshot_ts: number | null;
  houses: OpsHouse[];
  item_count: number;
}

export interface OpsPayload extends PublicOpsPayload {
  heartbeat?: OpsHeartbeat | null;
  alerts_status?: string | null;
  config_version?: number | null;
  config_source?: string; // "file" | "kv"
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
  // Optional trailing 24 h reference + Blizzard icon (same tail rule): an older snapshot lacks both.
  "median_24h", // exact median of min_price over the trailing 24 h priced bars; null without one
  "icon", // Blizzard render CDN stem ("132889") or full render.worldofwarcraft.com URL; null until backfilled
  // Optional trailing stale-aware floor (same tail rule): the newest bar's cheapest unit buyout over only the
  // listings first seen within the last 24 h, so stale unsold walls do not read as the clearing price. null when
  // no listing qualified; `min_price` and `low30` still include older listings.
  "fresh_low",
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
  median_24h: number | null; // absent (older snapshot) or unpriced → null
  icon: string | null; // resolve with `resolveIconUrl` (src/lib/icons.ts); "" (no icon) → null there
  fresh_low: number | null; // absent (older snapshot), 0, or no fresh listing → null; otherwise ≥ min_price
}

export interface CatalogPayload {
  schema_version: 1;
  generated_at: GeneratedAt;
  /** `https://render.worldofwarcraft.com/forever-{region}/icons/56` — optional: older snapshots omit it. */
  icon_base_url?: string;
  cols: string[];
  rows: unknown[][];
}

const OPTIONAL_COLS = new Set<string>([
  "best_buy_hour",
  "best_buy_pct",
  "best_sell_hour",
  "best_sell_pct",
  "median_24h",
  "icon",
]); // `fresh_low` is optional too, but normalised by `freshLow` below (0 and non-finite cells also read as null)

/** A `fresh_low` cell as a price: absent (older snapshot), 0 (none qualified), or non-finite all read as null — never a pretend floor. */
const freshLow = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);

/** Typed view of every catalog row (trusted: it comes from our own exporter, so values are not re-validated). */
export function catalogItems(payload: CatalogPayload): CatalogItem[] {
  const index = new Map(payload.cols.map((col, i) => [col, i]));
  return payload.rows.map(
    (row) =>
      Object.fromEntries(
        CATALOG_COLS.map((col) => {
          const value = row[index.get(col) ?? -1];
          return [col, col === "fresh_low" ? freshLow(value) : OPTIONAL_COLS.has(col) ? (value ?? null) : value];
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

/** One row of the public `deals` board: the item, its Blizzard icon, the going (buy) price, and liquidity context. */
interface DealBase {
  item_id: number;
  name: string | null;
  quality: string | null;
  icon: string | null;
  buy_price: number;
  supply: number;
  demand_conf: DemandConfidence;
}

/** Buy under a reference, exit there: vendor the item (`vendor_floor`, certain) or resell at the 7-day median (`median_7d`). */
export interface BuyResellDeal extends DealBase {
  ref_price: number; // copper: the vendor AH floor or the 7d median
  ref_kind: "vendor_floor" | "median_7d";
  discount_pct: number; // (ref − buy) / ref, 1 decimal
  net_profit: number; // copper after the 5% AH cut (vendor exits have no cut)
  margin_pct: number; // net / buy, 1 decimal
  sold_low_day: number;
  dos: number | null;
  relist_noise: number | null;
  best_buy_hour: number | null;
  best_buy_pct: number | null;
  best_sell_hour: number | null;
  best_sell_pct: number | null;
  is_instant_buy: boolean;
}

export interface DisenchantMat {
  item_id: number;
  name: string | null;
  chance: number; // 0..1
  avg_qty: number;
  unit_price: number;
  expected_value: number; // gross: chance × avg_qty × unit_price (de_value = floor(sum × 0.95))
}

/** An Uncommon / Rare weapon or armor whose expected disenchant loot beats its price. */
export interface DisenchantDeal extends DealBase {
  item_level: number;
  de_value: number;
  net_profit: number;
  margin_pct: number;
  mats: DisenchantMat[];
}

export interface CraftMat {
  item_id: number;
  name: string | null;
  qty: number;
  unit_price: number;
  source: "ah" | "subcraft"; // subcraft = cheaper to make from the recipe pool than to buy
}

/**
 * A known recipe whose output, sold conservatively, clears its reagent cost (and deposit on gear). The optional
 * `boe` / `deposit` ride along since the `crafts` exporter (`tools/ah_crafts.py`) took over the math:
 * `boe` `1` BoE / commodity, `0` BoP, `-1` unverified custom item; `deposit` copper, `-1` unknown.
 */
export interface CraftDeal {
  boe?: 1 | 0 | -1;
  deposit?: number;
  recipe_id: string;
  output_item_id: number;
  name: string;
  quality: string | null;
  icon: string | null;
  profession: string;
  mat_cost: number;
  sale_price: number;
  net_profit: number;
  margin_pct: number;
  sold_low_day: number;
  dos: number | null;
  demand_conf: DemandConfidence;
  best_sell_hour: number | null;
  mats: CraftMat[];
}

/** KV key `deals`: the public Buy & Resell / Disenchant / Crafts boards over the catalog rows. */
export interface DealsPayload {
  schema_version: 1;
  generated_at: GeneratedAt;
  latest_snapshot_ts: number;
  house_id: number;
  counts: { buy_resell: number; disenchant: number; crafts: number; recipes: number };
  buy_resell: BuyResellDeal[];
  disenchant: DisenchantDeal[];
  crafts: CraftDeal[];
}

/** Where a reagent was priced: the AH going price, a known vendor price, or a cheaper in-profession sub-craft. */
export type CraftMatSource = "ah" | "vendor" | "subcraft";

/**
 * `recipes[i]` of KV key `crafts` (`tools/ah_crafts.py`):
 * `[spell_id, output_item_id, output_qty, prof_idx, req, y, g, gr, cat_idx, quality, item_level, [[reagent_id, qty], ...],
 * pattern_id, source_mask, spec_idx, boe]` — indices into the payload's `professions` / `categories` / `specs`, the
 * skill bands (`req` orange, then yellow / green / gray at `y` / `g` / `gr`), a bit per `sources` kind
 * (`source_mask = 0` with `pattern_id = -1` encodes a standard trainer-taught recipe; see `patternSources` in
 * `src/lib/leveling.ts`), and `boe` `1` BoE / commodity, `0` BoP, `-1` unverified. Every unknown is `-1`, never `null`.
 */
export type CraftRecipeRow = [
  spell_id: number,
  output_item_id: number,
  output_qty: number,
  prof_idx: number,
  req: number,
  y: number,
  g: number,
  gr: number,
  cat_idx: number,
  quality: number,
  item_level: number,
  reagents: [reagent_id: number, qty: number][],
  pattern_id: number,
  source_mask: number,
  spec_idx: number,
  boe: 1 | 0 | -1,
];

/**
 * `eval[i]` of KV key `crafts`, aligned 1:1 with `recipes`:
 * `[spell_id, mat_cost, sale_price, deposit, net_profit, margin_x10, demand_idx, sold_day_x10, dos_x10, sell_hour,
 * sell_pct_x10, depth_cap, [[reagent_idx, unit_price, mat_source_idx], ...]]` — `-1` for every unknown (a recipe
 * whose reagents do not all price is `[spell_id, -1 × 11, []]`). `demand_idx` `0` LOW · `1` MED · `2` HIGH; the
 * `_x10` fields are tenths; `reagent_idx` points into `recipes[i].reagents`, `mat_source_idx` into `mat_sources`.
 */
export type CraftEvalRow = [
  spell_id: number,
  mat_cost: number,
  sale_price: number,
  deposit: number,
  net_profit: number,
  margin_x10: number,
  demand_idx: number,
  sold_day_x10: number,
  dos_x10: number,
  sell_hour: number,
  sell_pct_x10: number,
  depth_cap: number,
  reagents: [reagent_idx: number, unit_price: number, mat_source_idx: number][],
];

/**
 * KV key `crafts`: every tracked recipe priced once against the catalog (profitable or not), compact arrays,
 * `-1` for every unknown. Item names / icons / supply are joined client-side from `catalog` by item id.
 */
export interface CraftsPayload {
  schema_version: 1;
  generated_at: GeneratedAt;
  latest_snapshot_ts: number;
  house_id: number;
  catalog_hash: string;
  professions: string[];
  categories: string[];
  specs: string[];
  sources: string[]; // `vendor`, `drop`, `quest`, `trainer`, `favor`, `craft`, `fish` — bit `1 << i` of `source_mask`
  mat_sources: CraftMatSource[]; // `ah`, `vendor`, `subcraft`
  vendor_prices: Record<string, number>; // "<item_id>" → base vendor price in copper (no reputation discount)
  recipes: CraftRecipeRow[];
  eval: CraftEvalRow[];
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
