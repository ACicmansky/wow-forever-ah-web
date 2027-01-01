/**
 * Client market data store (in-memory cached fetches) and pure filtering, sorting,
 * pricing, chart-windowing, and order-book bait-analysis helpers.
 */
import { api, request } from "./api";
import { catalogItems } from "../types/ah";
import type { Bar, CatalogItem, CatalogPayload, CraftsPayload, DealsPayload, DemandConfidence, ItemShardPayload } from "../types/ah";
import { allFilters, isActiveValue, matchesFilter } from "./columnFilters";
import type { Column, ColumnFilter, EncodedFilter, FilterState } from "./columnFilters";
import { exactMedian, inUtcWindow } from "./timing";
import type { CsvCell } from "./export";
import { VERDICT_ORDER, effectivePrice, verdictForItem } from "./verdict";

export type CatalogKindFilter = "all" | "commodities" | "equipment" | "other";
/** The named demand gates: the segmented bar's buttons, each preset's gate, and the URL's canonical `demand` values. */
export type CatalogDemandFilter = "all" | "HIGH" | "MED+";
/** The query's own demand filter: the confidences to keep, in canonical order; empty = any. */
export type DemandSet = readonly DemandConfidence[];
export const DEMAND_CONFIDENCES: readonly DemandConfidence[] = ["HIGH", "MED", "LOW"];
export const CATALOG_QUALITIES = ["POOR", "COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"] as const;
export type ItemKind = "COM" | "EQP" | "ITM";
export type ChartRange = "24h" | "3d" | "7d";

export type CatalogSortKey =
  | "name"
  | "low30"
  | "min_price"
  | "fresh_low" // the 24 h fresh floor: cheapest listing first seen in the last 24 h
  | "median_7d"
  | "delta_pct"
  | "supply"
  | "sold_low_day"
  | "dos"
  | "relist_noise"
  | "demand_conf"
  | "best_buy_pct"
  | "best_sell_pct"
  | "vendor_profit" // sell_price − going price: the Instant Buys ranking, summary-only (no table column)
  | "abs_delta_pct" // |% vs 7d|: the High-Demand Movers ranking, summary-only
  | "verdict"; // the price verdict, best first

export type SortDir = "asc" | "desc";

export type MarketColumnKey = Exclude<CatalogSortKey, "vendor_profit" | "abs_delta_pct">;

/** The sortable table columns of the Market, in display order; `vendor_profit` and `abs_delta_pct` rank presets only. */
export const TABLE_SORT_KEYS: readonly CatalogSortKey[] = [
  "name",
  "verdict",
  "low30",
  "min_price",
  "fresh_low",
  "median_7d",
  "delta_pct",
  "best_buy_pct",
  "best_sell_pct",
  "supply",
  "sold_low_day",
  "dos",
  "relist_noise",
  "demand_conf",
];

export const SORT_LABELS: Record<CatalogSortKey, string> = {
  name: "Item",
  verdict: "Verdict",
  low30: "Low30",
  min_price: "Min",
  fresh_low: "Fresh Low",
  median_7d: "7d Med",
  delta_pct: "vs 7d",
  supply: "Supply",
  sold_low_day: "Sold/day",
  dos: "DoS",
  relist_noise: "Relist",
  demand_conf: "Demand",
  best_buy_pct: "Best Buy",
  best_sell_pct: "Best Sell",
  vendor_profit: "Vendor Profit",
  abs_delta_pct: "Move vs 7d",
};

/** The direction a column sorts in when first picked (deepest discount, highest premium, most sales first). */
export const DEFAULT_SORT_DIR: Record<CatalogSortKey, SortDir> = {
  name: "asc",
  verdict: "asc", // best verdict first
  low30: "asc",
  min_price: "asc",
  fresh_low: "asc",
  median_7d: "asc",
  delta_pct: "asc",
  supply: "desc",
  sold_low_day: "desc",
  dos: "asc",
  relist_noise: "asc",
  demand_conf: "desc",
  best_buy_pct: "asc",
  best_sell_pct: "desc",
  vendor_profit: "desc",
  abs_delta_pct: "desc",
};

/** One-click preset views: each applies its own gate (demand, vendor profit, or live sell window) and ranking. */
export type CatalogPreset = "top-drops" | "instant-buys" | "sell-window" | "high-demand";

export interface CatalogPresetDef {
  id: CatalogPreset;
  label: string;
  /** A lower-case noun phrase describing the view ("proven-demand items … at the biggest discount"); read after "This view lists" or as a tooltip. */
  hint: string;
  demand: CatalogDemandFilter;
  sortKey: CatalogSortKey;
  /** The preset's own gate beyond `demand`; the ranking itself is `sortKey` with its default direction. */
  matches?: (item: CatalogItem, context: CatalogContext) => boolean;
}

/** What a filter pass may need from the page: the starred IDs and the live clock (UTC hour 0..23). */
export interface CatalogContext {
  starredIds: ReadonlySet<number>;
  nowUtcHour: number;
}

export const CATALOG_PRESETS: readonly CatalogPresetDef[] = [
  {
    id: "top-drops",
    label: "Top Drops",
    hint: "proven-demand items (MED+ with sales) at the biggest discount to their 7-day median",
    demand: "MED+",
    sortKey: "delta_pct",
    matches: (item) => item.sold_low_day > 0 && deltaPct(item) !== null,
  },
  {
    id: "instant-buys",
    label: "Instant Buys",
    hint: "items priced below vendor sell price — buy and vendor for a certain profit, ranked by that profit",
    demand: "all",
    sortKey: "vendor_profit",
    matches: (item) => verdictForItem(item) === "INSTANT BUY",
  },
  {
    id: "sell-window",
    label: "Sell Window Now",
    hint: "proven-demand items (MED+) whose best 3-hour selling window is open right now, best premium first",
    demand: "MED+",
    sortKey: "best_sell_pct",
    matches: (item, context) => item.best_sell_hour !== null && inUtcWindow(context.nowUtcHour, item.best_sell_hour),
  },
  {
    id: "high-demand",
    label: "High-Demand Movers",
    hint: "HIGH-confidence demand items, ranked by the biggest price move vs the 7-day median (either direction)",
    demand: "HIGH",
    sortKey: "abs_delta_pct",
    matches: (item) => deltaPct(item) !== null,
  },
];

export function isCatalogPreset(value: unknown): value is CatalogPreset {
  return CATALOG_PRESETS.some((preset) => preset.id === value);
}

export function presetById(id: CatalogPreset | null | undefined): CatalogPresetDef | null {
  return id ? (CATALOG_PRESETS.find((preset) => preset.id === id) ?? null) : null;
}

/** The confidences a named gate keeps. */
export function demandSet(gate: CatalogDemandFilter): DemandSet {
  return gate === "HIGH" ? ["HIGH"] : gate === "MED+" ? ["HIGH", "MED"] : [];
}

/** The named gate a demand set equals, or null for any other combination (LOW only, HIGH + LOW, …). */
export function demandGate(set: DemandSet): CatalogDemandFilter | null {
  if (set.length === 0) return "all";
  if (set.length === 1 && set[0] === "HIGH") return "HIGH";
  if (set.length === 2 && set.includes("HIGH") && set.includes("MED")) return "MED+";
  return null;
}

/** `raw` as a demand set: a named gate (`all` is empty, `HIGH`, `MED+`), a single level, or a comma-joined list (in canonical rank order; unknown tokens ignored). */
export function parseDemandSet(raw: string | null): DemandSet {
  if (raw === null) return [];
  if (raw === "HIGH" || raw === "LOW") return [raw];
  if (raw === "MED+") return ["HIGH", "MED"];
  const wanted = raw.split(",");
  return DEMAND_CONFIDENCES.filter((c) => wanted.includes(c));
}

export interface CatalogQuery {
  search: string;
  kind: CatalogKindFilter;
  demand: DemandSet;
  quality: string; // "all" | "POOR" | "COMMON" | "UNCOMMON" | "RARE" | "EPIC" | "LEGENDARY"
  hideRandomSuffix: boolean;
  sortBy: CatalogSortKey;
  sortDir: SortDir;
  starred: boolean; // only the browser-local starred items
  preset: CatalogPreset | null; // an active preset view, or null
  columns: FilterState; // per-column header filters, keyed by `MARKET_COLUMNS[].filters[].key`
}

export const DEFAULT_CATALOG_QUERY: CatalogQuery = {
  search: "",
  kind: "all",
  demand: [],
  quality: "all",
  hideRandomSuffix: true,
  sortBy: "sold_low_day",
  sortDir: "desc",
  starred: false,
  preset: null,
  columns: {},
};

/** Whether any per-column header filter is active. */
export function hasColumnFilters(columns: FilterState): boolean {
  return Object.values(columns).some(isActiveValue);
}

/**
 * `query` with the preset applied: its demand gate and ranking replace the current ones. A null or unknown
 * preset only drops the preset flag — whatever demand and sort the query already carries stay.
 */
export function applyPreset(query: CatalogQuery, preset: CatalogPreset | null): CatalogQuery {
  const def = presetById(preset);
  if (!def) return { ...query, preset: null };
  return { ...query, demand: demandSet(def.demand), sortBy: def.sortKey, sortDir: DEFAULT_SORT_DIR[def.sortKey], preset: def.id };
}

/** `query` with `preset` applied and every column filter dropped: a preset is a curated view, so it opens clean. */
export function applyPresetView(query: CatalogQuery, preset: CatalogPreset): CatalogQuery {
  return { ...applyPreset(query, preset), columns: {} };
}

/** `query` with the active preset switched off: the demand gate and ranking the preset had set go back to the defaults. */
export function clearPreset(query: CatalogQuery): CatalogQuery {
  return { ...query, demand: DEFAULT_CATALOG_QUERY.demand, sortBy: DEFAULT_CATALOG_QUERY.sortBy, sortDir: DEFAULT_CATALOG_QUERY.sortDir, preset: null };
}

/** Resets filters and any active preset; keeps a non-preset table-column sort, otherwise restores the default sort. */
export function resetCatalogFilters(query: CatalogQuery): CatalogQuery {
  if (query.preset === null && TABLE_SORT_KEYS.includes(query.sortBy)) {
    return { ...DEFAULT_CATALOG_QUERY, sortBy: query.sortBy, sortDir: query.sortDir };
  }
  return { ...DEFAULT_CATALOG_QUERY };
}

const DEMAND_FILTER_OPTIONS = DEMAND_CONFIDENCES.map((value) => ({ value, label: value }));
const money = (key: "low30" | "min_price" | "fresh_low" | "median_7d"): ColumnFilter<CatalogItem> => ({
  key,
  label: SORT_LABELS[key],
  type: "money",
  value: (item) => numericValue(item, key),
});
const number = (key: "supply" | "sold_low_day" | "dos" | "relist_noise", integer = false): ColumnFilter<CatalogItem> => ({
  key,
  label: SORT_LABELS[key],
  type: "number",
  integer,
  value: (item) => numericValue(item, key),
});
const timing = (key: "best_buy_pct" | "best_sell_pct"): ColumnFilter<CatalogItem> => ({
  key: key === "best_buy_pct" ? "buy" : "sell",
  label: SORT_LABELS[key],
  type: "timing",
  hour: (item) => (key === "best_buy_pct" ? item.best_buy_hour : item.best_sell_hour),
  pct: (item) => numericValue(item, key),
});

/**
 * The Market table's columns in display order: every header sorts (`key` is the sort key) and carries a
 * data-typed filter (the Item column shares the search box; the Demand column shares the segmented bar, so
 * neither lives in `CatalogQuery.columns`) plus a hover explanation.
 */
export const MARKET_COLUMNS: readonly Column<CatalogItem, MarketColumnKey>[] = [
  { key: "name", label: SORT_LABELS.name, primary: true, hint: "Item name. Click to sort A→Z; the funnel narrows by name or ID — the same text as the search box.", filters: [{ key: "search", label: SORT_LABELS.name, type: "text", value: itemDisplayName }] },
  {
    key: "verdict",
    label: SORT_LABELS.verdict,
    hint: "Price verdict: INSTANT BUY below the vendor sell price, otherwise the going price vs the 7-day median — GREAT BUY ≤ −15%, GOOD BUY ≤ −8%, FAIR within ±8%, HIGH up to +20%, OVERPRICED above.",
    filters: [
      {
        key: "verdict",
        label: SORT_LABELS.verdict,
        type: "select",
        options: [...VERDICT_ORDER.map((value) => ({ value, label: value })), { value: "NONE", label: "No verdict" }],
        value: (item) => verdictForItem(item) ?? "NONE",
      },
    ],
  },
  { key: "low30", label: SORT_LABELS.low30, hint: "Going price: the depth-weighted low of the live listings — less moved by a single cheap bait listing than Min.", numeric: true, filters: [money("low30")] },
  { key: "min_price", label: SORT_LABELS.min_price, hint: "Cheapest live buyout. Amber when it is over 25% below Low30 — a likely bait listing.", numeric: true, filters: [money("min_price")] },
  {
    key: "fresh_low",
    label: SORT_LABELS.fresh_low,
    hint: "24h fresh floor — cheapest listing first seen in the last 24h, so a stale unsold wall does not read as the clearing price. — when no listing qualified. Amber when it sits 25% or more above Min: the cheap listing is an older one that has not sold.",
    numeric: true,
    filters: [money("fresh_low")],
  },
  { key: "median_7d", label: SORT_LABELS.median_7d, hint: "Median price over the trailing 7 days: the baseline for vs 7d and the verdict.", numeric: true, filters: [{ ...money("median_7d"), key: "med7d" }] },
  { key: "delta_pct", label: SORT_LABELS.delta_pct, hint: "Low30 vs the 7-day median: negative means cheaper than usual.", numeric: true, filters: [{ key: "vs7d", label: SORT_LABELS.delta_pct, type: "pct", value: deltaPct, hint: "Negative means cheaper than usual: Max -10 means at least 10% below the 7-day median." }] },
  { key: "best_buy_pct", label: SORT_LABELS.best_buy_pct, hint: "The 3-hour window (your local time) when this item is historically cheapest, with its typical discount vs the 7-day median.", numeric: true, filters: [timing("best_buy_pct")] },
  { key: "best_sell_pct", label: SORT_LABELS.best_sell_pct, hint: "The 3-hour window (your local time) when this item is historically dearest, with its typical premium vs the 7-day median.", numeric: true, filters: [timing("best_sell_pct")] },
  { key: "supply", label: SORT_LABELS.supply, hint: "Listings for sale right now.", numeric: true, filters: [number("supply", true)] },
  { key: "sold_low_day", label: SORT_LABELS.sold_low_day, hint: "Sales per day at the low price; 0 when unknown.", numeric: true, filters: [{ ...number("sold_low_day"), key: "sold" }] },
  { key: "dos", label: SORT_LABELS.dos, hint: "Days of supply: how long the current stock lasts at the recent sales rate. — without confident sales.", numeric: true, filters: [number("dos")] },
  { key: "relist_noise", label: SORT_LABELS.relist_noise, hint: "Relist noise: relisted quantity ÷ low-price sales. 2× and up suggests churny relisters rather than real demand.", numeric: true, filters: [{ ...number("relist_noise"), key: "relist" }] },
  {
    key: "demand_conf",
    label: SORT_LABELS.demand_conf,
    hint: "Confidence in the price, from real sales: HIGH, MED, or LOW. The checkboxes match the All / High Conf / Med+ bar above.",
    numeric: true,
    filters: [{ key: "demand", label: SORT_LABELS.demand_conf, type: "select", options: DEMAND_FILTER_OPTIONS, value: (item) => item.demand_conf }],
  },
];

/**
 * Every column filter the URL and `CatalogQuery.columns` carry: every Market filter except the Item text
 * filter (which shares the search box, `query.search` / `q`) and the Demand checkboxes (which share the
 * segmented bar, `query.demand` / `demand`).
 */
export const MARKET_FILTERS: readonly EncodedFilter<CatalogItem>[] = allFilters(MARKET_COLUMNS)
  .filter((filter) => filter.key !== "demand" && filter.key !== "search")
  .filter((filter): filter is EncodedFilter<CatalogItem> => filter.type !== "text");

export interface AnalyzedTier {
  unitPrice: number;
  qty: number;
  cumQty: number;
  cumCost: number;
  avgUnitPrice: number;
  isBait: boolean;
  baitReason: string | null;
}

export interface ChartPoint {
  ts: number; // epoch seconds
  min: number;
  low30: number;
  med: number;
  supply: number;
  soldLow: number;
  relist: number;
}

/**
 * Bait heuristics for live order books:
 * 1. Any tier priced strictly below 75% of the item's depth-weighted `low30` price.
 * 2. A thin bottom tier (`qty <= 2`) sitting at least 15% below tier 2 (`unitPrice <= tier2 * 0.85`).
 */
export const BAIT_LOW30_RATIO = 0.75;
export const BAIT_THIN_QTY = 2;
export const BAIT_GAP_PCT = 15;

const SHARD_COUNT = 16;

/** Demand confidence best-first: the Market's Demand column sort and the Deals tables'. */
export const DEMAND_RANK: Record<DemandConfidence, number> = {
  LOW: 1,
  MED: 2,
  HIGH: 3,
};

const RANGE_SECONDS: Record<ChartRange, number> = {
  "24h": 24 * 3600,
  "3d": 3 * 24 * 3600,
  "7d": 7 * 24 * 3600,
};

const nameCollator = new Intl.Collator("en", { sensitivity: "base" });

let catalogPromise: Promise<CatalogItem[]> | null = null;
let loadedIconBaseUrl: string | null = null;
let dealsPromise: Promise<DealsPayload> | null = null;
let craftsPromise: Promise<CraftsPayload> | null = null;
const shardPromises = new Map<number, Promise<ItemShardPayload>>();

export function shardForItem(itemId: number): number {
  if (!Number.isInteger(itemId) || itemId < 0) throw new RangeError(`Invalid itemId: ${itemId}`);
  return itemId % SHARD_COUNT;
}

/** Fetches `/api/market/catalog` once and caches the unpacked rows in module memory. */
export function fetchCatalog(): Promise<CatalogItem[]> {
  if (catalogPromise) return catalogPromise;
  const pending = request<CatalogPayload>("/api/market/catalog")
    .then((payload) => {
      loadedIconBaseUrl = payload.icon_base_url ?? null;
      return catalogItems(payload);
    })
    .catch((err: unknown) => {
      if (catalogPromise === pending) catalogPromise = null;
      throw err;
    });
  catalogPromise = pending;
  return pending;
}

/** The loaded catalog envelope's `icon_base_url`, or null before the catalog loads (or on an older snapshot). */
export function catalogIconBaseUrl(): string | null {
  return loadedIconBaseUrl;
}

/** Fetches the public `deals` board (`/api/market/deals`) once and caches it in module memory. */
export function fetchDeals(): Promise<DealsPayload> {
  if (dealsPromise) return dealsPromise;
  const pending = request<DealsPayload>("/api/market/deals").catch((err: unknown) => {
    if (dealsPromise === pending) dealsPromise = null;
    throw err;
  });
  dealsPromise = pending;
  return pending;
}

/** Fetches the public `crafts` board (`/api/market/crafts`) once and caches it in module memory. */
export function fetchCrafts(): Promise<CraftsPayload> {
  if (craftsPromise) return craftsPromise;
  const pending = api.crafts().catch((err: unknown) => {
    if (craftsPromise === pending) craftsPromise = null;
    throw err;
  });
  craftsPromise = pending;
  return pending;
}

/** Fetches `/api/market/items/${itemId % 16}` and caches each shard payload in module memory. */
export function fetchItemShard(itemId: number): Promise<ItemShardPayload> {
  const shard = shardForItem(itemId);
  const cached = shardPromises.get(shard);
  if (cached) return cached;
  const pending = request<ItemShardPayload>(`/api/market/items/${shard}`).catch((err: unknown) => {
    if (shardPromises.get(shard) === pending) shardPromises.delete(shard);
    throw err;
  });
  shardPromises.set(shard, pending);
  return pending;
}

/** Clears cached catalog, shard, deals, and crafts promises (used by tests). */
export function clearMarketCache(): void {
  catalogPromise = null;
  loadedIconBaseUrl = null;
  dealsPromise = null;
  craftsPromise = null;
  shardPromises.clear();
}

export function itemKind(item: Pick<CatalogItem, "house_id" | "is_equippable">): ItemKind {
  if (item.house_id === 0) return "COM";
  if (item.is_equippable === 1) return "EQP";
  return "ITM";
}

export function itemDisplayName(item: Pick<CatalogItem, "item_id" | "name">): string {
  return item.name && item.name.trim().length > 0 ? item.name : `Item #${item.item_id}`;
}

/** Percentage difference of current `low30` vs 7-day median (`null` when unpriced). */
export function deltaPct(item: Pick<CatalogItem, "low30" | "median_7d">): number | null {
  if (item.median_7d === null || item.median_7d <= 0 || item.low30 <= 0) return null;
  return ((item.low30 - item.median_7d) / item.median_7d) * 100;
}

const DAY_SECONDS = 24 * 3600;

/**
 * The item's exact 24-hour median of `min_price`: the catalog's `median_24h` when it has one, else computed
 * from the shard's priced bars in the trailing 24 h (inclusive) of the newest bar — the exporter's own
 * rule — so older snapshots still get a figure. Null when neither yields a price.
 */
export function trailingMedian24h(median24h: number | null, bars: readonly Bar[], timestamps: readonly number[]): number | null {
  if (median24h !== null && median24h > 0) return median24h;
  const newest = timestamps[timestamps.length - 1];
  if (newest === undefined) return null;
  const cutoff = newest - DAY_SECONDS;
  const prices: number[] = [];
  for (const bar of bars) {
    const ts = timestamps[bar[0]];
    if (ts === undefined || ts < cutoff || bar[1] <= 0) continue;
    prices.push(bar[1]);
  }
  return prices.length > 0 ? exactMedian(prices) : null;
}

/** Minimum AH buyout needed to net at least vendor `sell_price` after the 5% AH cut. */
export function vendorAhFloor(sellPrice: number): number {
  if (!Number.isFinite(sellPrice) || sellPrice <= 0) return 0;
  // Exact integer-ratio form of Math.ceil(sellPrice / 0.95) avoids binary float drift on multiples of 19.
  return Math.ceil((sellPrice * 100) / 95);
}

/** The fresh floor must sit at least this far above Min before the gap reads as a stale cheap wall rather than noise. */
export const STALE_FLOOR_GAP_PCT = 25;

/**
 * How far the 24 h fresh floor sits above Min, as a percentage, when the gap is notable (`STALE_FLOOR_GAP_PCT` or
 * more): the cheapest listing is then an older one that has not sold, not the going clearing price. Null without
 * a fresh floor or a Min (an older snapshot), or when the gap is within the noise.
 */
export function staleFloorGapPct(item: Pick<CatalogItem, "min_price" | "fresh_low">): number | null {
  if (item.fresh_low === null || item.min_price <= 0) return null;
  const pct = ((item.fresh_low - item.min_price) / item.min_price) * 100;
  return pct >= STALE_FLOOR_GAP_PCT ? pct : null;
}

function matchesKind(item: CatalogItem, kind: CatalogKindFilter): boolean {
  switch (kind) {
    case "all":
      return true;
    case "commodities":
      return item.house_id === 0;
    case "equipment":
      return item.is_equippable === 1;
    case "other":
      return item.house_id !== 0 && item.is_equippable === 0;
  }
}

function matchesDemand(item: CatalogItem, demand: DemandSet): boolean {
  return demand.length === 0 || demand.includes(item.demand_conf);
}

function matchesQuality(item: CatalogItem, quality: string): boolean {
  if (quality === "all") return true;
  return item.quality !== null && item.quality.toUpperCase() === quality.toUpperCase();
}

function numericValue(item: CatalogItem, key: Exclude<CatalogSortKey, "name">): number | null {
  switch (key) {
    case "min_price":
      return item.min_price > 0 ? item.min_price : null;
    case "fresh_low":
      return item.fresh_low; // already null for absent / 0 / non-finite
    case "low30":
      return item.low30 > 0 ? item.low30 : null;
    case "median_7d":
      return item.median_7d !== null && item.median_7d > 0 ? item.median_7d : null;
    case "delta_pct":
      return deltaPct(item);
    case "supply":
      return item.supply;
    case "sold_low_day":
      return item.sold_low_day;
    case "dos":
      return item.dos;
    case "relist_noise":
      return item.relist_noise;
    case "demand_conf":
      return DEMAND_RANK[item.demand_conf];
    case "best_buy_pct":
      return item.best_buy_pct;
    case "best_sell_pct":
      return item.best_sell_pct;
    case "vendor_profit":
      return item.sell_price > 0 && effectivePrice(item) > 0 ? item.sell_price - effectivePrice(item) : null;
    case "abs_delta_pct": {
      const pct = deltaPct(item);
      return pct === null ? null : Math.abs(pct);
    }
    case "verdict": {
      const verdict = verdictForItem(item);
      const rank = verdict ? VERDICT_ORDER.indexOf(verdict) : -1;
      return rank >= 0 ? rank : null;
    }
  }
}

/**
 * Filters and sorts catalog items without mutating the input array. Null sort values always sort last.
 * `query.starred` keeps only `context.starredIds`; `query.demand` keeps those confidences; `query.columns`
 * applies the per-column header filters; an active `query.preset` adds the preset's own gate (the demand
 * gate and ranking are already part of the query). Starred filtering without a context matches nothing.
 */
export function filterAndSortCatalog(
  items: readonly CatalogItem[],
  query: Partial<CatalogQuery> = {},
  context: Partial<CatalogContext> = {},
): CatalogItem[] {
  const q: CatalogQuery = { ...DEFAULT_CATALOG_QUERY, ...query };
  const rawSearch = q.search.trim().toLowerCase();
  const idSearch = rawSearch.startsWith("#") ? rawSearch.slice(1) : rawSearch;
  const isNumericSearch = idSearch.length > 0 && /^\d+$/.test(idSearch);
  const starredIds = context.starredIds ?? new Set<number>();
  const nowUtcHour = context.nowUtcHour ?? new Date().getUTCHours();
  const preset = presetById(q.preset);
  const columnFilters = MARKET_FILTERS.filter((filter) => isActiveValue(q.columns[filter.key]));
  const filterContext = { nowUtcHour };

  const filtered = items.filter((item) => {
    if (q.hideRandomSuffix && item.is_random_suffix) return false;
    if (!matchesKind(item, q.kind)) return false;
    if (!matchesDemand(item, q.demand)) return false;
    if (!matchesQuality(item, q.quality)) return false;
    if (q.starred && !starredIds.has(item.item_id)) return false;
    if (preset?.matches && !preset.matches(item, { starredIds, nowUtcHour })) return false;
    if (!columnFilters.every((filter) => matchesFilter(filter, q.columns[filter.key], item, filterContext))) return false;
    if (rawSearch.length > 0) {
      const nameMatch = item.name !== null && item.name.toLowerCase().includes(rawSearch);
      const idMatch = isNumericSearch && String(item.item_id).startsWith(idSearch);
      if (!nameMatch && !idMatch) return false;
    }
    return true;
  });

  const dir = q.sortDir === "asc" ? 1 : -1;
  filtered.sort((a, b) => {
    if (q.sortBy === "name") {
      if (a.name === null && b.name === null) return a.item_id - b.item_id;
      if (a.name === null) return 1;
      if (b.name === null) return -1;
      const cmp = nameCollator.compare(a.name, b.name);
      return cmp !== 0 ? cmp * dir : a.item_id - b.item_id;
    }
    const av = numericValue(a, q.sortBy);
    const bv = numericValue(b, q.sortBy);
    if (av === null && bv === null) return a.item_id - b.item_id;
    if (av === null) return 1;
    if (bv === null) return -1;
    if (av !== bv) return (av - bv) * dir;
    return a.item_id - b.item_id;
  });

  return filtered;
}

/**
 * Enriches price-ascending order-book tiers `[unit_price, qty]` with cumulative depth/cost,
 * running average unit price, and bait-tier flags.
 */
export function analyzeOrderBook(tiers: readonly [number, number][], low30: number): AnalyzedTier[] {
  let cumQty = 0;
  let cumCost = 0;
  const secondTierPrice = tiers.length >= 2 ? tiers[1]![0] : null;

  return tiers.map(([unitPrice, qty], idx) => {
    cumQty += qty;
    cumCost += unitPrice * qty;
    const avgUnitPrice = cumQty > 0 ? Math.round(cumCost / cumQty) : unitPrice;

    const reasons: string[] = [];
    if (low30 > 0 && unitPrice < low30 * BAIT_LOW30_RATIO) {
      reasons.push(`< ${Math.round(BAIT_LOW30_RATIO * 100)}% of low30`);
    }
    if (
      idx === 0 &&
      qty <= BAIT_THIN_QTY &&
      secondTierPrice !== null &&
      secondTierPrice > 0 &&
      (secondTierPrice - unitPrice) * 100 >= secondTierPrice * BAIT_GAP_PCT
    ) {
      const gapPct = Math.round(((secondTierPrice - unitPrice) / secondTierPrice) * 100);
      reasons.push(`thin (${qty}) and ${gapPct}% below tier 2`);
    }

    return {
      unitPrice,
      qty,
      cumQty,
      cumCost,
      avgUnitPrice,
      isBait: reasons.length > 0,
      baitReason: reasons.length > 0 ? reasons.join("; ") : null,
    };
  });
}

/** Resolves shard bars into timestamped points and filters them to the trailing `range` window. */
export function filterBarsByRange(
  bars: readonly Bar[],
  timestamps: readonly number[],
  range: ChartRange,
): ChartPoint[] {
  const points: ChartPoint[] = [];
  for (const bar of bars) {
    const ts = timestamps[bar[0]];
    if (ts === undefined) continue;
    points.push({
      ts,
      min: bar[1],
      low30: bar[2],
      med: bar[3],
      supply: bar[4],
      soldLow: bar[5],
      relist: bar[6],
    });
  }
  if (points.length === 0 || range === "7d") return points;
  const latestTs = points[points.length - 1]!.ts;
  const cutoff = latestTs - RANGE_SECONDS[range];
  return points.filter((p) => p.ts >= cutoff);
}

/** Compact display for daily sales rate (e.g. `22,805`, `115`, `24.5`, `1.88`, `0`). */
export function formatRate(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 100) return Math.round(value).toLocaleString();
  if (value >= 10) return value.toFixed(1);
  return value.toFixed(2);
}

/** Formats signed percentage delta (`-33.2%`, `+9.3%`, `0.0%`). */
export function formatDeltaPct(pct: number): string {
  const rounded = Math.round(pct * 10) / 10;
  if (Object.is(rounded, -0) || rounded === 0) return "0.0%";
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)}%`;
}

/** Formats signed whole-percent delta (`-14%`, `+19%`, `0%`). */
export function formatCompactDeltaPct(pct: number): string {
  const rounded = Math.round(pct);
  if (rounded === 0) return "0%";
  return `${rounded > 0 ? "+" : ""}${rounded}%`;
}

/** The CSS colour hook of an item's quality, e.g. `mkt-q-RARE` (unknown quality → the plain text colour). */
export function qualityClass(quality: string | null): string {
  return `mkt-q-${quality ? quality.toUpperCase() : "UNKNOWN"}`;
}

/** Colour class of a `vs 7d` percentage: good (≤ −0.5 %), high (≥ +25 %), warn (≥ +0.5 %), or flat. */
export function deltaClass(pct: number): string {
  if (pct <= -0.5) return "mkt-delta mkt-delta-good";
  if (pct >= 25) return "mkt-delta mkt-delta-high";
  if (pct >= 0.5) return "mkt-delta mkt-delta-warn";
  return "mkt-delta mkt-delta-flat";
}

// ---------------------------------------------------------------------------
// CSV export: the filtered / sorted table as a spreadsheet-ready document
// ---------------------------------------------------------------------------

const round1 = (value: number): number => Math.round(value * 10) / 10;

/** Every table column plus the ids and facts a spreadsheet wants; money in whole copper, times in UTC hours. */
export const MARKET_CSV_HEADER: readonly string[] = [
  "Item ID", "Item", "Kind", "Quality", "Item Level", "Verdict", "Low30 (copper)", "Min (copper)", "Fresh Low (copper)", "7d Med (copper)", "24h Med (copper)", "vs 7d %",
  "Best Buy Hour (UTC)", "Best Buy % vs 7d", "Best Sell Hour (UTC)", "Best Sell % vs 7d", "Supply", "Sold/day", "DoS", "Relist", "Demand", "Vendor Sell (copper)",
];

/** One CSV row per item under `MARKET_CSV_HEADER` (a missing figure is an empty cell, never a pretend zero). */
export function marketCsvRows(items: readonly CatalogItem[]): CsvCell[][] {
  const pct = (value: number | null): number | null => (value === null ? null : round1(value));
  const money = (value: number | null): number | null => (value !== null && value > 0 ? Math.round(value) : null);
  return items.map(
    (item): CsvCell[] => [
      item.item_id,
      itemDisplayName(item),
      itemKind(item),
      item.quality,
      item.item_level || null,
      verdictForItem(item),
      money(item.low30),
      money(item.min_price),
      money(item.fresh_low),
      money(item.median_7d),
      money(item.median_24h),
      pct(deltaPct(item)),
      item.best_buy_hour,
      pct(item.best_buy_pct),
      item.best_sell_hour,
      pct(item.best_sell_pct),
      item.supply,
      item.sold_low_day,
      item.dos,
      item.relist_noise,
      item.demand_conf,
      money(item.sell_price),
    ],
  );
}
