import { describe, expect, test } from "vitest";
import type { CatalogItem } from "../types/ah";
import { inUtcWindow } from "./timing";
import {
  CATALOG_PRESETS,
  DEFAULT_CATALOG_QUERY,
  DEFAULT_SORT_DIR,
  TABLE_SORT_KEYS,
  applyPreset,
  clearPreset,
  filterAndSortCatalog,
  isCatalogPreset,
  presetById,
  resetCatalogFilters,
} from "./market";

function makeItem(overrides: Partial<CatalogItem> = {}): CatalogItem {
  return {
    item_id: 1,
    name: "Test Item",
    quality: "COMMON",
    class_id: 7,
    subclass_id: 0,
    sell_price: 100,
    item_level: 0,
    required_level: 0,
    is_stackable: 1,
    is_equippable: 0,
    house_id: 0,
    min_price: 1000,
    low30: 1000,
    median_7d: 1000,
    supply: 50,
    sold_low_day: 10,
    relist_noise: 0.5,
    dos: 2,
    demand_conf: "HIGH",
    is_random_suffix: false,
    best_buy_hour: null,
    best_buy_pct: null,
    best_sell_hour: null,
    best_sell_pct: null,
    median_24h: null,
    icon: null,
    fresh_low: null,
    ...overrides,
  };
}

const ids = (items: CatalogItem[]) => items.map((i) => i.item_id);
const noStars = { starredIds: new Set<number>() };

describe("inUtcWindow", () => {
  test("a 3-hour window covers its start hour and the two after it, wrapping midnight", () => {
    expect([20, 21, 22, 23, 0, 1, 2].filter((now) => inUtcWindow(now, 22))).toEqual([22, 23, 0]); // 22:00–01:00
    expect([0, 1, 2, 3, 23].filter((now) => inUtcWindow(now, 0))).toEqual([0, 1, 2]);
    expect([23, 0, 1].filter((now) => inUtcWindow(now, 1))).toEqual([1]); // only 1 of these lies in 01:00–04:00
    expect(inUtcWindow(5, 5)).toBe(true);
    for (const bad of [-1, 24, 1.5, Number.NaN]) expect(inUtcWindow(1, bad)).toBe(false);
  });
});

describe("preset views", () => {
  test("the four presets: demand gate + own ranking, applied onto a query", () => {
    expect(CATALOG_PRESETS.map((p) => p.id)).toEqual(["top-drops", "instant-buys", "sell-window", "high-demand"]);
    expect(applyPreset(DEFAULT_CATALOG_QUERY, "top-drops")).toMatchObject({ preset: "top-drops", demand: ["HIGH", "MED"], sortBy: "delta_pct", sortDir: "asc" });
    expect(applyPreset(DEFAULT_CATALOG_QUERY, "instant-buys")).toMatchObject({ preset: "instant-buys", demand: [], sortBy: "vendor_profit", sortDir: "desc" });
    expect(applyPreset(DEFAULT_CATALOG_QUERY, "sell-window")).toMatchObject({ preset: "sell-window", demand: ["HIGH", "MED"], sortBy: "best_sell_pct", sortDir: "desc" });
    expect(applyPreset(DEFAULT_CATALOG_QUERY, "high-demand")).toMatchObject({ preset: "high-demand", demand: ["HIGH"], sortBy: "abs_delta_pct", sortDir: "desc" });
    for (const preset of CATALOG_PRESETS) expect(DEFAULT_SORT_DIR[preset.sortKey], preset.id).toBe(applyPreset(DEFAULT_CATALOG_QUERY, preset.id).sortDir);
    // The preset-only rankings have labels but no table column.
    expect(TABLE_SORT_KEYS).not.toContain("vendor_profit");
    expect(TABLE_SORT_KEYS).not.toContain("abs_delta_pct");
  });

  test("clearing a preset restores the default demand and ranking but keeps the other filters", () => {
    const active = applyPreset({ ...DEFAULT_CATALOG_QUERY, search: "lotus", kind: "commodities", quality: "RARE", starred: true }, "sell-window");
    const cleared = clearPreset(active);
    expect(cleared).toEqual({ ...DEFAULT_CATALOG_QUERY, search: "lotus", kind: "commodities", quality: "RARE", starred: true });
    expect(cleared.preset).toBeNull();
    // A null or unknown preset only drops the flag: the demand and sort already in the query stay.
    expect(applyPreset(active, null)).toEqual({ ...active, preset: null });
    expect(applyPreset(active, "nope" as never)).toEqual({ ...active, preset: null });
    expect(applyPreset({ ...DEFAULT_CATALOG_QUERY, sortBy: "name" }, null)).toEqual({ ...DEFAULT_CATALOG_QUERY, sortBy: "name" });
  });

  test("resetCatalogFilters drops active presets and preset-only sorts while keeping a manual table sort", () => {
    for (const preset of CATALOG_PRESETS) {
      const active = applyPreset({ ...DEFAULT_CATALOG_QUERY, search: "lotus", kind: "commodities", quality: "RARE", starred: true }, preset.id);
      expect(resetCatalogFilters(active), preset.id).toEqual(DEFAULT_CATALOG_QUERY);
    }
    expect(resetCatalogFilters({ ...DEFAULT_CATALOG_QUERY, sortBy: "vendor_profit", sortDir: "desc" })).toEqual(DEFAULT_CATALOG_QUERY);
    expect(resetCatalogFilters({ ...DEFAULT_CATALOG_QUERY, sortBy: "abs_delta_pct", sortDir: "desc" })).toEqual(DEFAULT_CATALOG_QUERY);
    expect(
      resetCatalogFilters({ ...DEFAULT_CATALOG_QUERY, search: "lotus", demand: ["HIGH"], sortBy: "low30", sortDir: "asc" }),
    ).toEqual({ ...DEFAULT_CATALOG_QUERY, sortBy: "low30", sortDir: "asc" });
  });

  test("presetById / isCatalogPreset", () => {
    expect(presetById(null)).toBeNull();
    expect(presetById(undefined)).toBeNull();
    expect(presetById("nope" as never)).toBeNull();
    expect(presetById("instant-buys")?.label).toBe("Instant Buys");
    expect(isCatalogPreset("high-demand")).toBe(true);
    for (const bad of [null, undefined, "", "Top Drops", "topdrops", 1]) expect(isCatalogPreset(bad)).toBe(false);
  });

  test("Top Drops: MED+ demand with at least one sale, biggest discount to the 7d median first", () => {
    const items = [
      makeItem({ item_id: 1, demand_conf: "HIGH", low30: 700, median_7d: 1000 }), // −30 %
      makeItem({ item_id: 2, demand_conf: "MED", low30: 850, median_7d: 1000 }), // −15 %
      makeItem({ item_id: 3, demand_conf: "HIGH", low30: 900, median_7d: 1000, sold_low_day: 0 }), // no sale: not a drop
      makeItem({ item_id: 4, demand_conf: "LOW", low30: 100, median_7d: 1000 }), // junk-priced but unproven
      makeItem({ item_id: 5, demand_conf: "HIGH", low30: 100, median_7d: null }), // no baseline: no % to rank by
      makeItem({ item_id: 6, demand_conf: "MED", low30: 50, median_7d: 10, sold_low_day: 3 }), // +400 %: ranks last, still listed
    ];
    expect(ids(filterAndSortCatalog(items, applyPreset(DEFAULT_CATALOG_QUERY, "top-drops")))).toEqual([1, 2, 6]);
    // 1c junk never tops it: an item priced at 1c with no sales stays out even with HIGH demand.
    expect(ids(filterAndSortCatalog([items[2]!, makeItem({ item_id: 9, low30: 1, min_price: 1, median_7d: 100000, sold_low_day: 0 })], applyPreset(DEFAULT_CATALOG_QUERY, "top-drops")))).toEqual([]);
  });

  test("Instant Buys: priced strictly below vendor sell price, ranked by vendor profit — no demand gate", () => {
    const items = [
      makeItem({ item_id: 1, demand_conf: "LOW", low30: 106, min_price: 106 }), // above sell_price → out
      makeItem({ item_id: 2, demand_conf: "LOW", low30: 99, min_price: 99 }), // profit 1
      makeItem({ item_id: 3, demand_conf: "HIGH", low30: 104, min_price: 104 }), // above sell_price (loss of 4c) → out
      makeItem({ item_id: 4, demand_conf: "MED", low30: 50, min_price: 50 }), // profit 50
      makeItem({ item_id: 5, demand_conf: "HIGH", low30: 10, min_price: 10, sell_price: 0 }), // no vendor value → out
      makeItem({ item_id: 6, demand_conf: "HIGH", low30: 0, min_price: 20 }), // min is the going price → profit 80
      makeItem({ item_id: 7, demand_conf: "LOW", low30: 0, min_price: 0 }), // unpriced → out
      makeItem({ item_id: 8, demand_conf: "LOW", low30: 100, min_price: 100 }), // exactly the vendor price: no profit → out
    ];
    expect(ids(filterAndSortCatalog(items, applyPreset(DEFAULT_CATALOG_QUERY, "instant-buys")))).toEqual([6, 4, 2]);
    expect(filterAndSortCatalog([items[0]!, items[2]!, items[7]!], applyPreset(DEFAULT_CATALOG_QUERY, "instant-buys"))).toEqual([]);
  });

  test("Sell Window Now: MED+ items whose best sell window covers the live UTC hour, best premium first — wraps midnight", () => {
    const items = [
      makeItem({ item_id: 1, demand_conf: "HIGH", best_sell_hour: 22, best_sell_pct: 18.7 }), // 22:00–01:00
      makeItem({ item_id: 2, demand_conf: "MED", best_sell_hour: 5, best_sell_pct: 11.5 }), // 05:00–08:00
      makeItem({ item_id: 3, demand_conf: "HIGH", best_sell_hour: 23, best_sell_pct: 25 }), // 23:00–02:00
      makeItem({ item_id: 4, demand_conf: "LOW", best_sell_hour: 22, best_sell_pct: 40 }), // unproven demand → out
      makeItem({ item_id: 5, demand_conf: "HIGH", best_sell_hour: null, best_sell_pct: null }), // no window → out
    ];
    const query = applyPreset(DEFAULT_CATALOG_QUERY, "sell-window");
    expect(ids(filterAndSortCatalog(items, query, { nowUtcHour: 23 }))).toEqual([3, 1]); // both windows cover 23:00
    expect(ids(filterAndSortCatalog(items, query, { nowUtcHour: 0 }))).toEqual([3, 1]); // 00:00 is inside 22:00–01:00 and 23:00–02:00
    expect(ids(filterAndSortCatalog(items, query, { nowUtcHour: 1 }))).toEqual([3]); // 01:00 closes the 22:00 window
    expect(ids(filterAndSortCatalog(items, query, { nowUtcHour: 7 }))).toEqual([2]);
    expect(filterAndSortCatalog(items, query, { nowUtcHour: 12 })).toEqual([]);
    // Without an injected hour the live clock is used; a window pinned to that hour is found.
    const now = new Date().getUTCHours();
    expect(ids(filterAndSortCatalog([makeItem({ item_id: 9, demand_conf: "HIGH", best_sell_hour: now, best_sell_pct: 1 })], query))).toEqual([9]);
  });

  test("High-Demand Movers: HIGH demand only, biggest absolute move vs 7d either way", () => {
    const items = [
      makeItem({ item_id: 1, demand_conf: "HIGH", low30: 1200 }), // +20 %
      makeItem({ item_id: 2, demand_conf: "HIGH", low30: 500 }), // −50 %
      makeItem({ item_id: 3, demand_conf: "MED", low30: 10 }), // biggest move but only MED → out
      makeItem({ item_id: 4, demand_conf: "HIGH", low30: 1000 }), // flat
      makeItem({ item_id: 5, demand_conf: "HIGH", low30: 2000, median_7d: null }), // no baseline → out
    ];
    expect(ids(filterAndSortCatalog(items, applyPreset(DEFAULT_CATALOG_QUERY, "high-demand")))).toEqual([2, 1, 4]);
  });

  test("a preset combines with the ordinary filters, and without its `preset` flag the same sort is just a sort", () => {
    const items = [makeItem({ item_id: 1, low30: 900 }), makeItem({ item_id: 2, low30: 800 }), makeItem({ item_id: 3, low30: 700 })];
    expect(ids(filterAndSortCatalog(items, { sortBy: "vendor_profit", sortDir: "desc" }))).toEqual([3, 2, 1]); // no gate without the preset
    expect(ids(filterAndSortCatalog(items, { ...applyPreset(DEFAULT_CATALOG_QUERY, "instant-buys"), search: "zzz" }))).toEqual([]);
    expect(ids(filterAndSortCatalog(items, { ...applyPreset(DEFAULT_CATALOG_QUERY, "high-demand"), sortBy: "name", sortDir: "asc", preset: null }))).toEqual([1, 2, 3]);
  });

  test("Starred: only the browser-local starred IDs, and nothing without them", () => {
    const items = [makeItem({ item_id: 1 }), makeItem({ item_id: 2 }), makeItem({ item_id: 3 })];
    expect(filterAndSortCatalog(items, { starred: true })).toEqual([]); // no starred set → no rows
    expect(ids(filterAndSortCatalog(items, { starred: true }, noStars))).toEqual([]);
    expect(ids(filterAndSortCatalog(items, { starred: true }, { starredIds: new Set([3, 1, 999]) }))).toEqual([1, 3]);
    expect(ids(filterAndSortCatalog(items, { starred: false }, { starredIds: new Set([3]) }))).toEqual([1, 2, 3]);
    expect(ids(filterAndSortCatalog(items, { starred: true, search: "2" }, { starredIds: new Set([2, 3]) }))).toEqual([2]);
  });
});
