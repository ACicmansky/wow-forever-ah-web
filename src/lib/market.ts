/**
 * Client market data store (in-memory cached fetches) and pure filtering, sorting,
 * pricing, chart-windowing, and order-book bait-analysis helpers.
 */
import { request } from "./api";
import { catalogItems } from "../types/ah";
import type { Bar, CatalogItem, CatalogPayload, DemandConfidence, ItemShardPayload } from "../types/ah";

export type CatalogKindFilter = "all" | "commodities" | "equipment" | "other";
export type CatalogDemandFilter = "all" | "HIGH" | "MED+";
export type ItemKind = "COM" | "EQP" | "ITM";
export type ChartRange = "24h" | "3d" | "7d";

export type CatalogSortKey =
  | "name"
  | "min_price"
  | "low30"
  | "median_7d"
  | "delta_pct"
  | "supply"
  | "sold_low_day"
  | "dos"
  | "relist_noise"
  | "demand_conf"
  | "best_buy_pct"
  | "best_sell_pct";

export type SortDir = "asc" | "desc";

export interface CatalogQuery {
  search: string;
  kind: CatalogKindFilter;
  demand: CatalogDemandFilter;
  quality: string; // "all" | "POOR" | "COMMON" | "UNCOMMON" | "RARE" | "EPIC" | "LEGENDARY"
  hideRandomSuffix: boolean;
  sortBy: CatalogSortKey;
  sortDir: SortDir;
}

export const DEFAULT_CATALOG_QUERY: CatalogQuery = {
  search: "",
  kind: "all",
  demand: "all",
  quality: "all",
  hideRandomSuffix: true,
  sortBy: "sold_low_day",
  sortDir: "desc",
};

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

const DEMAND_RANK: Record<DemandConfidence, number> = {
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
const shardPromises = new Map<number, Promise<ItemShardPayload>>();

export function shardForItem(itemId: number): number {
  if (!Number.isInteger(itemId) || itemId < 0) throw new RangeError(`Invalid itemId: ${itemId}`);
  return itemId % SHARD_COUNT;
}

/** Fetches `/api/market/catalog` once and caches the unpacked rows in module memory. */
export function fetchCatalog(): Promise<CatalogItem[]> {
  if (catalogPromise) return catalogPromise;
  const pending = request<CatalogPayload>("/api/market/catalog")
    .then((payload) => catalogItems(payload))
    .catch((err: unknown) => {
      if (catalogPromise === pending) catalogPromise = null;
      throw err;
    });
  catalogPromise = pending;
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

/** Clears cached catalog and shard promises (used by tests). */
export function clearMarketCache(): void {
  catalogPromise = null;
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

/** Minimum AH buyout needed to net at least vendor `sell_price` after the 5% AH cut. */
export function vendorAhFloor(sellPrice: number): number {
  if (!Number.isFinite(sellPrice) || sellPrice <= 0) return 0;
  // Exact integer-ratio form of Math.ceil(sellPrice / 0.95) avoids binary float drift on multiples of 19.
  return Math.ceil((sellPrice * 100) / 95);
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

function matchesDemand(item: CatalogItem, demand: CatalogDemandFilter): boolean {
  switch (demand) {
    case "all":
      return true;
    case "HIGH":
      return item.demand_conf === "HIGH";
    case "MED+":
      return item.demand_conf === "HIGH" || item.demand_conf === "MED";
  }
}

function matchesQuality(item: CatalogItem, quality: string): boolean {
  if (quality === "all") return true;
  return item.quality !== null && item.quality.toUpperCase() === quality.toUpperCase();
}

function numericValue(item: CatalogItem, key: Exclude<CatalogSortKey, "name">): number | null {
  switch (key) {
    case "min_price":
      return item.min_price > 0 ? item.min_price : null;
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
  }
}

/** Filters and sorts catalog items without mutating the input array. Null sort values always sort last. */
export function filterAndSortCatalog(items: readonly CatalogItem[], query: Partial<CatalogQuery> = {}): CatalogItem[] {
  const q: CatalogQuery = { ...DEFAULT_CATALOG_QUERY, ...query };
  const rawSearch = q.search.trim().toLowerCase();
  const idSearch = rawSearch.startsWith("#") ? rawSearch.slice(1) : rawSearch;
  const isNumericSearch = idSearch.length > 0 && /^\d+$/.test(idSearch);

  const filtered = items.filter((item) => {
    if (q.hideRandomSuffix && item.is_random_suffix) return false;
    if (!matchesKind(item, q.kind)) return false;
    if (!matchesDemand(item, q.demand)) return false;
    if (!matchesQuality(item, q.quality)) return false;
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
