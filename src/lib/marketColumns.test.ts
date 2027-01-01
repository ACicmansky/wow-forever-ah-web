import { describe, expect, test } from "vitest";
import type { CatalogItem } from "../types/ah";
import {
  DEFAULT_CATALOG_QUERY,
  DEMAND_CONFIDENCES,
  MARKET_COLUMNS,
  MARKET_FILTERS,
  SORT_LABELS,
  TABLE_SORT_KEYS,
  applyPreset,
  applyPresetView,
  demandGate,
  demandSet,
  filterAndSortCatalog,
  hasColumnFilters,
  parseDemandSet,
  resetCatalogFilters,
} from "./market";
import { allFilters, type FilterState } from "./columnFilters";

function makeItem(overrides: Partial<CatalogItem> = {}): CatalogItem {
  return {
    item_id: 1,
    name: "Test Item",
    quality: "COMMON",
    class_id: 7,
    subclass_id: 0,
    sell_price: 0,
    item_level: 0,
    required_level: 0,
    is_stackable: 1,
    is_equippable: 0,
    house_id: 0,
    min_price: 1000,
    low30: 1000,
    median_7d: 1000,
    supply: 50,
    sold_low_day: 25,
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

const ITEMS: CatalogItem[] = [
  makeItem({ item_id: 1, name: "Black Lotus", low30: 100000, min_price: 95000, median_7d: 100000, sell_price: 10, median_24h: 99000, fresh_low: 100000, supply: 100, sold_low_day: 50, dos: 2, relist_noise: 0.5, best_buy_hour: 5, best_buy_pct: -10, best_sell_hour: 19, best_sell_pct: 12 }), // FAIR
  makeItem({ item_id: 2, name: "Thorium Bar", low30: 2000, min_price: 1400, median_7d: 2500, fresh_low: 2000, supply: 5000, sold_low_day: 2000, dos: 1.5, relist_noise: 1.2, best_buy_hour: 23, best_buy_pct: -18, best_sell_hour: 2, best_sell_pct: 22 }), // GREAT BUY, bait min, stale cheap wall
  makeItem({ item_id: 3, name: "Minor Healing Potion", low30: 5, min_price: 5, median_7d: 5, sell_price: 10, fresh_low: 5, supply: 2000, sold_low_day: 1000, dos: null, relist_noise: null, demand_conf: "MED" }), // INSTANT BUY
  makeItem({ item_id: 4, name: "Worn Shortsword", house_id: 111, is_equippable: 1, low30: 100000, min_price: 100000, median_7d: 77000, supply: 3, sold_low_day: 0.5, dos: 6, relist_noise: 3, demand_conf: "LOW", best_buy_hour: 12, best_buy_pct: -5, best_sell_hour: 12, best_sell_pct: 5 }), // OVERPRICED
  makeItem({ item_id: 5, name: null, quality: "RARE", house_id: 111, is_equippable: 1, low30: 0, min_price: 0, median_7d: null, supply: 0, sold_low_day: 0, dos: null, relist_noise: null, demand_conf: "LOW" }), // no verdict, no price
];

const ids = (items: CatalogItem[]) => items.map((i) => i.item_id).sort((a, b) => a - b);
const run = (columns: FilterState, extra: Partial<typeof DEFAULT_CATALOG_QUERY> = {}, nowUtcHour = 5) =>
  // The column filters go last so a URL can carry both a preset and a column filter (both apply).
  ids(filterAndSortCatalog(ITEMS, { ...DEFAULT_CATALOG_QUERY, ...extra, columns }, { starredIds: new Set(), nowUtcHour }));

describe("the Market's column definitions", () => {
  test("one column per sortable header, labels shared with the sort labels, a hover hint and a filter each", () => {
    expect(MARKET_COLUMNS.map((c) => c.key)).toEqual([...TABLE_SORT_KEYS]);
    for (const column of MARKET_COLUMNS) {
      expect(column.label).toBe(SORT_LABELS[column.key]);
      expect(column.hint, column.key).toBeTruthy();
      expect(column.filters?.length, column.key).toBe(1);
      expect(column.filters![0]!.label).toBe(column.label);
    }
    const keys = allFilters(MARKET_COLUMNS).map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
    // The Item and Demand columns keep their state on the query itself, so the URL/column codec skips them.
    expect(keys).toEqual(["search", "verdict", "low30", "min_price", "fresh_low", "med7d", "vs7d", "buy", "sell", "supply", "sold", "dos", "relist", "demand"]); // compact URL keys (the 7d-median column's filter is `med7d`)
    expect(MARKET_FILTERS.map((f) => f.key)).not.toContain("search");
    expect(MARKET_FILTERS.map((f) => f.key)).not.toContain("demand");
  });
});

describe("Market column filters", () => {
  test("verdict: multi-select, none selected = any, `NONE` = no verdict", () => {
    expect(run({ verdict: ["INSTANT BUY"] })).toEqual([3]);
    expect(run({ verdict: ["GREAT BUY"] })).toEqual([2]);
    expect(run({ verdict: ["OVERPRICED"] })).toEqual([4]);
    expect(run({ verdict: ["NONE"] })).toEqual([5]);
    expect(run({ verdict: ["GREAT BUY", "OVERPRICED", "INSTANT BUY"] })).toEqual([2, 3, 4]);
    expect(run({ verdict: [] })).toEqual([1, 2, 3, 4, 5]);
  });

  test("money ranges (WoW copper bounds): Low30, Min, 7d Med; unpriced rows are excluded by any bound", () => {
    expect(run({ low30: { min: null, max: 50000 } })).toEqual([2, 3]); // ≤ 5g
    expect(run({ low30: { min: 2000, max: null } })).toEqual([1, 2, 4]);
    expect(run({ min_price: { min: 10000, max: null } })).toEqual([1, 4]);
    expect(run({ med7d: { min: null, max: 2500 } })).toEqual([2, 3]);
    expect(run({ med7d: { min: null, max: 100000 } })).toEqual([1, 2, 3, 4]); // everything priced; 5 has no baseline → out
    expect(run({ low30: { min: null, max: 0 } })).toEqual([]); // a 0 low30 reads as unpriced (null), so even a 0 max leaves it out
  });

  test("Fresh Low money range (the 24 h fresh floor): a bound drops the rows without a fresh floor — an older snapshot or no fresh listing", () => {
    expect(run({ fresh_low: { min: null, max: 100000 } })).toEqual([1, 2, 3]);
    expect(run({ fresh_low: { min: null, max: 1000 } })).toEqual([3]);
    expect(run({ fresh_low: { min: 2000, max: null } })).toEqual([1, 2]);
    expect(run({ fresh_low: { min: null, max: 0 } })).toEqual([]);
    // Cheapest fresh floor first; the rows without one sort last, by item id (`ids` would re-sort, so read the order raw).
    expect(filterAndSortCatalog(ITEMS, { ...DEFAULT_CATALOG_QUERY, sortBy: "fresh_low", sortDir: "asc" }).map((i) => i.item_id)).toEqual([3, 2, 1, 4, 5]);
    expect(filterAndSortCatalog(ITEMS, { ...DEFAULT_CATALOG_QUERY, sortBy: "fresh_low", sortDir: "desc" }).map((i) => i.item_id)).toEqual([1, 2, 3, 4, 5]);
  });

  test("percent range on vs 7d: discounts with a negative max, spikes with a positive min", () => {
    expect(run({ vs7d: { min: null, max: -15 } })).toEqual([2]);
    expect(run({ vs7d: { min: 20, max: null } })).toEqual([4]);
    expect(run({ vs7d: { min: -100, max: null } })).toEqual([1, 2, 3, 4]); // no baseline → out
    expect(run({ vs7d: { min: -7.9, max: 7.9 } })).toEqual([1, 3]); // the FAIR band, whatever the verdict (the potion is an INSTANT BUY at 0 %)
  });

  test("timing: Active now (UTC windows wrap midnight), Has timing, and the optional delta % bounds", () => {
    expect(run({ buy: { activeNow: true, hasTiming: false, min: null, max: null } }, {}, 5)).toEqual([1]);
    expect(run({ buy: { activeNow: true, hasTiming: false, min: null, max: null } }, {}, 0)).toEqual([2]); // 23:00–02:00 is open at 00:00
    expect(run({ sell: { activeNow: true, hasTiming: false, min: null, max: null } }, {}, 4)).toEqual([2]); // 02:00–05:00
    expect(run({ sell: { activeNow: true, hasTiming: false, min: null, max: null } }, {}, 5)).toEqual([]); // closed at 05:00
    expect(run({ buy: { activeNow: false, hasTiming: true, min: null, max: null } })).toEqual([1, 2, 4]);
    expect(run({ buy: { activeNow: false, hasTiming: false, min: null, max: -15 } })).toEqual([2]);
    expect(run({ sell: { activeNow: false, hasTiming: false, min: 20, max: null } })).toEqual([2]);
    expect(run({ buy: { activeNow: true, hasTiming: true, min: -20, max: -15 } }, {}, 0)).toEqual([2]);
    expect(run({ buy: { activeNow: true, hasTiming: false, min: -20, max: -15 } }, {}, 5)).toEqual([]); // open window (05:00) but only −10 %
  });

  test("numeric ranges: integer Supply, decimal Sold/day, DoS and Relist — null values drop out once a bound is set", () => {
    expect(run({ supply: { min: 1000, max: null } })).toEqual([2, 3]);
    expect(run({ supply: { min: null, max: 3 } })).toEqual([4, 5]);
    expect(run({ sold: { min: 500, max: null } })).toEqual([2, 3]);
    expect(run({ sold: { min: null, max: 0.5 } })).toEqual([4, 5]);
    expect(run({ dos: { min: 2, max: null } })).toEqual([1, 4]); // null DoS (no confident sales) is out
    expect(run({ dos: { min: 0, max: 6 } })).toEqual([1, 2, 4]);
    expect(run({ relist: { min: null, max: 1 } })).toEqual([1]);
    expect(run({ relist: { min: 2, max: null } })).toEqual([4]);
    expect(run({ dos: { min: 5, max: 1 } })).toEqual([]); // min above max: an empty set, never an error
  });

  test("filters combine with AND and with the search box", () => {
    expect(run({ verdict: ["GREAT BUY", "INSTANT BUY"], low30: { min: null, max: 50000 } }, { search: "thorium" })).toEqual([2]);
    expect(run({}, { demand: ["LOW"] })).toEqual([4, 5]);
  });
});

describe("demand: one set for the segmented bar, the header checkboxes, the presets, and the URL", () => {
  test("the named gates map to confidence sets and back", () => {
    expect(DEMAND_CONFIDENCES).toEqual(["HIGH", "MED", "LOW"]);
    expect(demandSet("all")).toEqual([]);
    expect(demandSet("HIGH")).toEqual(["HIGH"]);
    expect(demandSet("MED+")).toEqual(["HIGH", "MED"]);
    expect(demandGate([])).toBe("all");
    expect(demandGate(["HIGH"])).toBe("HIGH");
    expect(demandGate(["HIGH", "MED"])).toBe("MED+");
    expect(demandGate(["MED", "HIGH"])).toBe("MED+"); // order does not matter
    expect(demandGate(["LOW"])).toBeNull(); // a combination the three buttons cannot show
    expect(demandGate(["HIGH", "LOW"])).toBeNull();
  });

  test("the URL keeps the three short forms and adds lists for any other checkbox combination", () => {
    expect(parseDemandSet(null)).toEqual([]);
    expect(parseDemandSet("all")).toEqual([]);
    expect(parseDemandSet("HIGH")).toEqual(["HIGH"]);
    expect(parseDemandSet("MED+")).toEqual(["HIGH", "MED"]);
    expect(parseDemandSet("LOW")).toEqual(["LOW"]);
    expect(parseDemandSet("MED")).toEqual(["MED"]);
    expect(parseDemandSet("LOW,HIGH,LOW")).toEqual(["HIGH", "LOW"]); // canonical order, deduped
    expect(parseDemandSet("high")).toEqual([]); // case matters, like the buttons
    expect(parseDemandSet("MED++")).toEqual([]);
    expect(parseDemandSet("HIGH,bogus")).toEqual(["HIGH"]);
  });

  test("filtering by a demand set keeps exactly those confidences", () => {
    expect(run({}, { demand: ["HIGH", "MED"] })).toEqual([1, 2, 3]); // Med+
    expect(run({}, { demand: ["LOW", "HIGH"] })).toEqual([1, 2, 4, 5]);
    expect(run({}, { demand: [] })).toEqual([1, 2, 3, 4, 5]);
  });

  test("presets own demand as before, open clean (no column filters), and a manual column edit leaves the preset", () => {
    expect(applyPreset(DEFAULT_CATALOG_QUERY, "top-drops").demand).toEqual(["HIGH", "MED"]);
    expect(applyPreset({ ...DEFAULT_CATALOG_QUERY, demand: ["LOW"] }, null).demand).toEqual(["LOW"]); // leaving a preset keeps the checkboxes
    const withColumns = { ...DEFAULT_CATALOG_QUERY, columns: { low30: { min: null, max: 5 } } };
    expect(applyPreset(withColumns, null).columns).toEqual(withColumns.columns); // a column edit drops the preset flag, not the filters
    expect(applyPresetView(withColumns, "instant-buys")).toMatchObject({ preset: "instant-buys", demand: [], columns: {} });
    expect(applyPresetView(withColumns, "high-demand")).toMatchObject({ preset: "high-demand", demand: ["HIGH"], columns: {} });
    // A URL may carry both; both apply.
    expect(run({ verdict: ["GREAT BUY"] }, applyPreset(DEFAULT_CATALOG_QUERY, "instant-buys"))).toEqual([]);
  });

  test("Reset filters and the chips' Clear all see the column filters", () => {
    expect(hasColumnFilters({})).toBe(false);
    expect(hasColumnFilters({ low30: { min: null, max: null }, verdict: [] })).toBe(false);
    expect(hasColumnFilters({ low30: { min: null, max: 5 } })).toBe(true);
    expect(resetCatalogFilters({ ...DEFAULT_CATALOG_QUERY, search: "lotus", demand: ["LOW"], columns: { verdict: ["FAIR"] } })).toEqual(DEFAULT_CATALOG_QUERY);
    expect(resetCatalogFilters({ ...DEFAULT_CATALOG_QUERY, sortBy: "low30", sortDir: "asc", columns: { verdict: ["FAIR"] } })).toEqual({ ...DEFAULT_CATALOG_QUERY, sortBy: "low30", sortDir: "asc" });
  });
});
