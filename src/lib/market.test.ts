import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { OrderBookLadder } from "../components/market/OrderBookLadder";
import { PriceHistoryChart } from "../components/market/PriceHistoryChart";
import {
  analyzeOrderBook,
  clearMarketCache,
  deltaPct,
  fetchCatalog,
  fetchDeals,
  fetchItemShard,
  filterAndSortCatalog,
  filterBarsByRange,
  formatCompactDeltaPct,
  formatDeltaPct,
  itemKind,
  shardForItem,
  STALE_FLOOR_GAP_PCT,
  staleFloorGapPct,
  trailingMedian24h,
  vendorAhFloor,
  catalogIconBaseUrl,
  marketCsvRows,
  MARKET_CSV_HEADER,
} from "./market";
import { toCsv } from "./export";
import { CATALOG_COLS, catalogItems } from "../types/ah";
import type { Bar, CatalogItem, CatalogPayload, DealsPayload, ItemShardPayload } from "../types/ah";

function makeItem(overrides: Partial<CatalogItem> = {}): CatalogItem {
  return {
    item_id: 1,
    name: "Test Item",
    quality: "COMMON",
    class_id: 7,
    subclass_id: 0,
    sell_price: 100,
    item_level: 40,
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
    dos: 2.0,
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

const SAMPLE_ITEMS: CatalogItem[] = [
  makeItem({
    item_id: 13468,
    name: "Black Lotus",
    quality: "UNCOMMON",
    house_id: 0,
    is_equippable: 0,
    min_price: 101100,
    low30: 102312,
    median_7d: 153249,
    supply: 874,
    sold_low_day: 2107.92,
    relist_noise: 0.11,
    dos: 0.4,
    demand_conf: "HIGH",
  }),
  makeItem({
    item_id: 12359,
    name: "Thorium Bar",
    quality: "COMMON",
    house_id: 0,
    is_equippable: 0,
    min_price: 2310,
    low30: 2320,
    median_7d: 2123.5,
    supply: 6550,
    sold_low_day: 22804.71,
    relist_noise: 0.23,
    dos: 0.3,
    demand_conf: "HIGH",
  }),
  makeItem({
    item_id: 118,
    name: "Minor Healing Potion",
    quality: "COMMON",
    house_id: 0,
    is_equippable: 0,
    min_price: 5,
    low30: 5,
    median_7d: 5,
    supply: 2689,
    sold_low_day: 1340.55,
    relist_noise: 1.34,
    dos: 1.0,
    demand_conf: "MED",
  }),
  makeItem({
    item_id: 25,
    name: "Worn Shortsword",
    quality: "COMMON",
    house_id: 111,
    is_equippable: 1,
    min_price: 1000,
    low30: 1000,
    median_7d: 1900,
    supply: 10,
    sold_low_day: 1.88,
    relist_noise: 4.0,
    dos: 4.7,
    demand_conf: "LOW",
  }),
  makeItem({
    item_id: 9375,
    name: null,
    quality: "RARE",
    house_id: 111,
    is_equippable: 1,
    min_price: 299999,
    low30: 299999,
    median_7d: null,
    supply: 1,
    sold_low_day: 0,
    relist_noise: null,
    dos: null,
    demand_conf: "LOW",
  }),
  makeItem({
    item_id: 15758,
    name: "Pattern: Devilsaur Gauntlets",
    quality: "RARE",
    house_id: 111,
    is_equippable: 0,
    min_price: 365069,
    low30: 400000,
    median_7d: 560000,
    supply: 4,
    sold_low_day: 1.5,
    relist_noise: 4.42,
    dos: 1.4,
    demand_conf: "MED",
  }),
  makeItem({
    item_id: 14555,
    name: "Alcor's Sunrazor",
    quality: "EPIC",
    house_id: 111,
    is_equippable: 1,
    min_price: 5000000,
    low30: 5000000,
    median_7d: 4500000,
    supply: 2,
    sold_low_day: 0.2,
    relist_noise: 8.5,
    dos: 6.0,
    demand_conf: "LOW",
    is_random_suffix: true,
  }),
  makeItem({
    item_id: 2512,
    name: "Rough Arrow",
    quality: "COMMON",
    house_id: 0,
    is_equippable: 1,
    min_price: 10,
    low30: 12,
    median_7d: 10,
    supply: 2000,
    sold_low_day: 300,
    relist_noise: 0.2,
    dos: 0.8,
    demand_conf: "HIGH",
  }),
];

afterEach(() => {
  clearMarketCache();
  vi.restoreAllMocks();
});

describe("filterAndSortCatalog", () => {
  test("hides random-suffix items by default and shows them when unchecked", () => {
    const hidden = filterAndSortCatalog(SAMPLE_ITEMS);
    expect(hidden.some((i) => i.item_id === 14555)).toBe(false);
    expect(hidden).toHaveLength(SAMPLE_ITEMS.length - 1);

    const shown = filterAndSortCatalog(SAMPLE_ITEMS, { hideRandomSuffix: false });
    expect(shown.some((i) => i.item_id === 14555)).toBe(true);
    expect(shown).toHaveLength(SAMPLE_ITEMS.length);
  });

  test("searches by case-insensitive name substring and exact/prefix item ID", () => {
    const byName = filterAndSortCatalog(SAMPLE_ITEMS, { search: "LOTUS" });
    expect(byName.map((i) => i.item_id)).toEqual([13468]);

    const byExactId = filterAndSortCatalog(SAMPLE_ITEMS, { search: "12359" });
    expect(byExactId.map((i) => i.item_id)).toEqual([12359]);

    const byHashId = filterAndSortCatalog(SAMPLE_ITEMS, { search: "#9375" });
    expect(byHashId.map((i) => i.item_id)).toEqual([9375]);

    const byPrefixId = filterAndSortCatalog(SAMPLE_ITEMS, { search: "15" });
    expect(byPrefixId.map((i) => i.item_id)).toEqual([15758]);
  });

  test("filters by kind (commodities, equipment, other)", () => {
    const com = filterAndSortCatalog(SAMPLE_ITEMS, { kind: "commodities" });
    expect(com.map((i) => i.item_id).sort((a, b) => a - b)).toEqual([118, 2512, 12359, 13468]);

    const eqp = filterAndSortCatalog(SAMPLE_ITEMS, { kind: "equipment" });
    expect(eqp.map((i) => i.item_id).sort((a, b) => a - b)).toEqual([25, 2512, 9375]);

    const other = filterAndSortCatalog(SAMPLE_ITEMS, { kind: "other" });
    expect(other.map((i) => i.item_id)).toEqual([15758]);

    expect(itemKind(SAMPLE_ITEMS[0]!)).toBe("COM");
    expect(itemKind(SAMPLE_ITEMS[3]!)).toBe("EQP");
    expect(itemKind(SAMPLE_ITEMS[5]!)).toBe("ITM");
    expect(itemKind(SAMPLE_ITEMS[7]!)).toBe("COM"); // stackable projectile on commodity house 0
  });

  test("filters by demand confidence and quality", () => {
    const high = filterAndSortCatalog(SAMPLE_ITEMS, { demand: ["HIGH"] });
    expect(high.every((i) => i.demand_conf === "HIGH")).toBe(true);
    expect(high).toHaveLength(3);

    const medPlus = filterAndSortCatalog(SAMPLE_ITEMS, { demand: ["HIGH", "MED"] });
    expect(medPlus.every((i) => i.demand_conf === "HIGH" || i.demand_conf === "MED")).toBe(true);
    expect(medPlus).toHaveLength(5);

    const rare = filterAndSortCatalog(SAMPLE_ITEMS, { quality: "RARE" });
    expect(rare.map((i) => i.item_id).sort((a, b) => a - b)).toEqual([9375, 15758]);

    const withNullQuality = [...SAMPLE_ITEMS, makeItem({ item_id: 5000, quality: null })];
    expect(filterAndSortCatalog(withNullQuality, { quality: "UNKNOWN" })).toEqual([]);
  });

  test("sorts multi-column with nulls always last in both directions and does not mutate input", () => {
    const snapshot = SAMPLE_ITEMS.map((i) => i.item_id);

    const byDosAsc = filterAndSortCatalog(SAMPLE_ITEMS, { sortBy: "dos", sortDir: "asc" });
    expect(byDosAsc[0]!.item_id).toBe(12359); // 0.3d
    expect(byDosAsc[byDosAsc.length - 1]!.item_id).toBe(9375); // null last

    const byDosDesc = filterAndSortCatalog(SAMPLE_ITEMS, { sortBy: "dos", sortDir: "desc" });
    expect(byDosDesc[0]!.item_id).toBe(25); // 4.7d
    expect(byDosDesc[byDosDesc.length - 1]!.item_id).toBe(9375); // null still last

    const byNameAsc = filterAndSortCatalog(SAMPLE_ITEMS, { sortBy: "name", sortDir: "asc" });
    expect(byNameAsc[0]!.item_id).toBe(13468); // Black Lotus
    expect(byNameAsc[byNameAsc.length - 1]!.item_id).toBe(9375); // null name last

    const byNameDesc = filterAndSortCatalog(SAMPLE_ITEMS, { sortBy: "name", sortDir: "desc" });
    expect(byNameDesc[0]!.item_id).toBe(25); // Worn Shortsword
    expect(byNameDesc[byNameDesc.length - 1]!.item_id).toBe(9375); // null name still last

    const byDeltaAsc = filterAndSortCatalog(SAMPLE_ITEMS, { sortBy: "delta_pct", sortDir: "asc" });
    expect(byDeltaAsc[0]!.item_id).toBe(25); // -47.4%
    expect(byDeltaAsc[1]!.item_id).toBe(13468); // -33.2%
    expect(byDeltaAsc[byDeltaAsc.length - 1]!.item_id).toBe(9375); // null median_7d -> null delta last

    const byDemandDesc = filterAndSortCatalog(SAMPLE_ITEMS, { sortBy: "demand_conf", sortDir: "desc" });
    expect(byDemandDesc.slice(0, 3).every((i) => i.demand_conf === "HIGH")).toBe(true);
    expect(byDemandDesc.slice(-2).every((i) => i.demand_conf === "LOW")).toBe(true);

    expect(SAMPLE_ITEMS.map((i) => i.item_id)).toEqual(snapshot);
  });

  test("sorts unpriced rows (min_price/low30/median_7d = 0) last in both directions like null", () => {
    const soldOut = makeItem({
      item_id: 4242,
      name: "Sold Out Flux",
      min_price: 0,
      low30: 0,
      median_7d: 5000,
      supply: 0,
      sold_low_day: 3,
    });
    const zeroMedian = makeItem({
      item_id: 4243,
      name: "Zero Median Flux",
      median_7d: 0,
    });
    const items = [...SAMPLE_ITEMS, soldOut, zeroMedian];

    const byLow30Asc = filterAndSortCatalog(items, { sortBy: "low30", sortDir: "asc" });
    expect(byLow30Asc[0]!.item_id).toBe(118); // 5c Minor Healing Potion is the cheapest real listing
    expect(byLow30Asc[byLow30Asc.length - 1]!.item_id).toBe(4242);

    const byMinAsc = filterAndSortCatalog(items, { sortBy: "min_price", sortDir: "asc" });
    expect(byMinAsc[0]!.item_id).toBe(118);
    expect(byMinAsc[byMinAsc.length - 1]!.item_id).toBe(4242);

    const byLow30Desc = filterAndSortCatalog(items, { sortBy: "low30", sortDir: "desc" });
    expect(byLow30Desc[0]!.item_id).toBe(15758); // 400000c Pattern is the priciest visible low30
    expect(byLow30Desc[byLow30Desc.length - 1]!.item_id).toBe(4242);

    const byMedianAsc = filterAndSortCatalog(items, { sortBy: "median_7d", sortDir: "asc" });
    expect(byMedianAsc[0]!.item_id).toBe(118); // 5c Minor Healing Potion is the lowest real 7d median
    expect(byMedianAsc.slice(-2).map((i) => i.item_id)).toEqual([4243, 9375]);

    const byMedianDesc = filterAndSortCatalog(items, { sortBy: "median_7d", sortDir: "desc" });
    expect(byMedianDesc[0]!.item_id).toBe(15758); // 560000c Pattern is the highest visible 7d median
    expect(byMedianDesc.slice(-2).map((i) => i.item_id)).toEqual([4243, 9375]);
  });
});

describe("vendorAhFloor & delta helpers", () => {
  test.each([
    [0, 0],
    [-10, 0],
    [Number.NaN, 0],
    [1, 2],
    [7, 8],
    [19, 20],
    [95, 100],
    [100, 106],
    [285, 300],
    [600, 632],
    [1000, 1053],
  ])("vendorAhFloor(%s) → %i", (sellPrice, expected) => {
    expect(vendorAhFloor(sellPrice)).toBe(expected);
  });

  test("sorts by best_buy_pct ascending (deepest discount first) and best_sell_pct descending (highest premium first), nulls last either way", () => {
    const items = [
      makeItem({ item_id: 1, best_buy_pct: -8, best_sell_pct: 4 }),
      makeItem({ item_id: 2, best_buy_pct: null, best_sell_pct: null }),
      makeItem({ item_id: 3, best_buy_pct: -21.5, best_sell_pct: 18.2 }),
      makeItem({ item_id: 4, best_buy_pct: 3, best_sell_pct: null }),
    ];
    const order = (sortBy: "best_buy_pct" | "best_sell_pct", sortDir: "asc" | "desc") =>
      filterAndSortCatalog(items, { sortBy, sortDir }).map((item) => item.item_id);
    expect(order("best_buy_pct", "asc")).toEqual([3, 1, 4, 2]);
    expect(order("best_buy_pct", "desc")).toEqual([4, 1, 3, 2]);
    expect(order("best_sell_pct", "desc")).toEqual([3, 1, 2, 4]);
    expect(order("best_sell_pct", "asc")).toEqual([1, 3, 2, 4]);
  });

  test("deltaPct, formatDeltaPct, and formatCompactDeltaPct round before choosing sign", () => {
    expect(deltaPct({ low30: 100, median_7d: null })).toBeNull();
    expect(deltaPct({ low30: 100, median_7d: 0 })).toBeNull();
    expect(deltaPct({ low30: 75, median_7d: 100 })).toBeCloseTo(-25, 5);
    expect(formatDeltaPct(-33.24)).toBe("-33.2%");
    expect(formatDeltaPct(9.26)).toBe("+9.3%");
    expect(formatDeltaPct(0.04)).toBe("0.0%");
    expect(formatDeltaPct(-0.01)).toBe("0.0%");
    expect(formatCompactDeltaPct(0.4)).toBe("0%");
    expect(formatCompactDeltaPct(-0.4)).toBe("0%");
    expect(formatCompactDeltaPct(0)).toBe("0%");
    expect(formatCompactDeltaPct(0.5)).toBe("+1%");
    expect(formatCompactDeltaPct(-0.6)).toBe("-1%");
    expect(formatCompactDeltaPct(-14.2)).toBe("-14%");
    expect(formatCompactDeltaPct(18.5)).toBe("+19%");
  });
});

describe("analyzeOrderBook", () => {
  test("returns empty array for empty book", () => {
    expect(analyzeOrderBook([], 10000)).toEqual([]);
  });

  test("computes cumulative qty, cost, average unit price with no false positives on tight book", () => {
    const result = analyzeOrderBook(
      [
        [149798, 2],
        [149799, 13],
        [149800, 5],
      ],
      149799,
    );

    expect(result).toHaveLength(3);
    expect(result[0]).toMatchObject({
      unitPrice: 149798,
      qty: 2,
      cumQty: 2,
      cumCost: 299596,
      avgUnitPrice: 149798,
      isBait: false,
      baitReason: null,
    });
    expect(result[1]).toMatchObject({
      cumQty: 15,
      cumCost: 299596 + 149799 * 13,
      isBait: false,
    });
    expect(result[2]).toMatchObject({
      cumQty: 20,
      cumCost: 299596 + 149799 * 13 + 149800 * 5,
      isBait: false,
    });
  });

  test("flags 1-unit cheap bait tier (< 75% of low30 and >= 15% below tier 2)", () => {
    const result = analyzeOrderBook(
      [
        [50000, 1],
        [150000, 20],
        [155000, 10],
      ],
      150000,
    );

    expect(result[0]!.isBait).toBe(true);
    expect(result[0]!.baitReason).toContain("75%");
    expect(result[0]!.baitReason).toContain("below tier 2");
    expect(result[1]!.isBait).toBe(false);
    expect(result[2]!.isBait).toBe(false);
  });

  test("flags thin bottom tier (qty <= 2) sitting >= 15% below tier 2 even when low30 is close", () => {
    const result = analyzeOrderBook(
      [
        [8500, 2],
        [10000, 5],
      ],
      9000,
    );
    expect(result[0]!.isBait).toBe(true);
    expect(result[0]!.baitReason).toContain("15% below tier 2");
    expect(result[1]!.isBait).toBe(false);
  });

  test("does not flag a thick bottom tier (qty > 2) near low30 as thin bait", () => {
    const result = analyzeOrderBook(
      [
        [8000, 10],
        [10000, 20],
      ],
      8500,
    );
    expect(result[0]!.isBait).toBe(false);
  });
});

describe("filterBarsByRange", () => {
  const base = 1_797_100_000;
  const timestamps = [
    base, // t = 0h
    base + 4 * 24 * 3600, // t = 4d (within 3d of 7d)
    base + 6 * 24 * 3600, // t = 6d (within 24h of 7d)
    base + 7 * 24 * 3600, // t = 7d
  ];
  const bars: Bar[] = [
    [0, 100, 110, 120, 10, 5, 1],
    [1, 105, 115, 120, 12, 6, 2],
    [2, 110, 120, 125, 15, 7, 3],
    [3, 115, 125, 130, 18, 8, 4],
    [99, 1, 1, 1, 1, 1, 1], // invalid ts_idx ignored safely
  ];

  test("filters 7d, 3d, and 24h windows relative to latest bar", () => {
    expect(filterBarsByRange(bars, timestamps, "7d")).toHaveLength(4);
    expect(filterBarsByRange(bars, timestamps, "3d").map((p) => p.ts)).toEqual(timestamps.slice(1));
    expect(filterBarsByRange(bars, timestamps, "24h").map((p) => p.ts)).toEqual(timestamps.slice(2));
    expect(filterBarsByRange([], timestamps, "24h")).toEqual([]);
  });
});

describe("catalogItems optional trailing columns", () => {
  const row = (tail: unknown[]): unknown[] => [13468, "Black Lotus", "UNCOMMON", 7, 9, 1000, 60, 0, 1, 0, 0, 101100, 102312, 153249, 874, 2107.92, 0.11, 0.4, "HIGH", false, ...tail];
  const payload = (cols: readonly string[], rows: unknown[][]) => catalogItems({ schema_version: 1, generated_at: "2026-12-19T18:44:55Z", cols: [...cols], rows });

  test("CATALOG_COLS is the exporter's 27-column row: 20 core, 4 timing, median_24h, icon, fresh_low", () => {
    expect(CATALOG_COLS).toHaveLength(27);
    expect(CATALOG_COLS.slice(20)).toEqual(["best_buy_hour", "best_buy_pct", "best_sell_hour", "best_sell_pct", "median_24h", "icon", "fresh_low"]);
  });

  test("resolves the four trailing best_* columns plus median_24h, icon, and fresh_low", () => {
    const [item] = payload(CATALOG_COLS, [row([3, -14.2, 15, 18.5, 149000.5, "132889", 102000])]);
    expect(item).toMatchObject({ best_buy_hour: 3, best_buy_pct: -14.2, best_sell_hour: 15, best_sell_pct: 18.5, median_24h: 149000.5, icon: "132889", fresh_low: 102000 });
  });

  test("an older payload without the columns, or with them empty, maps to null — never undefined", () => {
    const older = CATALOG_COLS.slice(0, 20); // a snapshot from before the timing pass
    const timed = CATALOG_COLS.slice(0, 24); // a snapshot from before median_24h / icon
    const preFresh = CATALOG_COLS.slice(0, 26); // a snapshot from before fresh_low
    const sparse = CATALOG_COLS; // declared but absent from the row
    const items = [...payload(older, [row([])]), ...payload(timed, [row([4, -9.1, null, undefined])]), ...payload(preFresh, [row([4, -9.1, null, undefined, null, ""])]), ...payload(sparse, [row([])]), ...payload(sparse, [row([4, -9.1, null, undefined, null, ""] )])];
    expect(items[0]).toMatchObject({ name: "Black Lotus", best_buy_hour: null, best_buy_pct: null, best_sell_hour: null, best_sell_pct: null, median_24h: null, icon: null, fresh_low: null });
    expect(items[1]).toMatchObject({ best_buy_hour: 4, best_buy_pct: -9.1, best_sell_hour: null, best_sell_pct: null, median_24h: null, icon: null, fresh_low: null });
    expect(items[2]).toMatchObject({ icon: "", fresh_low: null }); // the icon column but not fresh_low: an older 26-column snapshot
    expect(items[3]).toMatchObject({ best_buy_hour: null, best_sell_pct: null, median_24h: null, icon: null, fresh_low: null });
    expect(items[4]).toMatchObject({ median_24h: null, icon: "", fresh_low: null }); // "" (no icon) is left for resolveIconUrl to treat as null
    for (const item of items) expect(Object.values(item).includes(undefined)).toBe(false);
  });

  test("fresh_low reads as a price: 0, NaN, null, undefined, and non-numeric cells are null — never a pretend floor", () => {
    const cells = [0, NaN, null, undefined, "", "102000", Infinity, -1];
    const items = payload(CATALOG_COLS, cells.map((cell) => row([3, -14.2, 15, 18.5, 149000.5, "132889", cell])));
    expect(items.map((item) => item.fresh_low)).toEqual([null, null, null, null, null, null, null, null]);
    const priced = payload(CATALOG_COLS, [row([3, -14.2, 15, 18.5, 149000.5, "132889", 0.5])])[0]!;
    expect(priced.fresh_low).toBe(0.5); // a real (fractional copper) floor is kept as-is
  });
});

describe("fetchCatalog & fetchItemShard caching", () => {
  test("shardForItem computes item_id % 16 and rejects negative/non-integer IDs", () => {
    expect(shardForItem(0)).toBe(0);
    expect(shardForItem(15872)).toBe(0);
    expect(shardForItem(12359)).toBe(7);
    expect(() => shardForItem(-1)).toThrow(RangeError);
    expect(() => shardForItem(1.5)).toThrow(RangeError);
  });

  test("caches catalog and shards in memory and evicts failed requests", async () => {
    const catalogPayload: CatalogPayload = {
      schema_version: 1,
      generated_at: "2026-12-19T18:44:55Z",
      cols: [...CATALOG_COLS],
      rows: [
        [12359, "Thorium Bar", "COMMON", 7, 7, 600, 50, 0, 1, 0, 0, 2310, 2320, 2123.5, 6550, 22804.71, 0.23, 0.3, "HIGH", false],
      ],
    };
    const shardPayload: ItemShardPayload = {
      schema_version: 1,
      shard: 7,
      generated_at: "2026-12-19T18:44:55Z",
      timestamps: [1797100677],
      cols: ["ts_idx", "min", "low30", "med", "supply", "sold_low", "relist"],
      bars: { "12359": [[0, 2116, 2125, 2144, 10245, 1880, 129]] },
      books: { "12359": [[2310, 175]] },
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("boom", { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(catalogPayload), { status: 200 }))
      .mockResolvedValueOnce(new Response("missing", { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(shardPayload), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    // First call fails and does not poison the cache.
    await expect(fetchCatalog()).rejects.toThrow("API 500");

    // Retry succeeds and subsequent call hits memory cache.
    const first = await fetchCatalog();
    const second = await fetchCatalog();
    expect(first).toBe(second);
    expect(first[0]!.name).toBe("Thorium Bar");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/market/catalog", undefined);

    // Failed shard request evicts only that shard while keeping the cached catalog intact.
    await expect(fetchItemShard(12359)).rejects.toThrow("API 404");
    expect(await fetchCatalog()).toBe(first);

    // Retry succeeds and two items in the same shard (12359 % 16 === 7 and 7 % 16 === 7) share one cached fetch.
    const s1 = await fetchItemShard(12359);
    const s2 = await fetchItemShard(7);
    expect(s1).toBe(s2);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock).toHaveBeenNthCalledWith(3, "/api/market/items/7", undefined);
    expect(fetchMock).toHaveBeenNthCalledWith(4, "/api/market/items/7", undefined);
  });
});

describe("deals & icon base URL caching", () => {
  afterEach(clearMarketCache);

  test("fetchDeals caches /api/market/deals, evicts a failed request, and clearMarketCache resets it", async () => {
    const payload: DealsPayload = {
      schema_version: 1,
      generated_at: "2026-12-19T18:44:55Z",
      latest_snapshot_ts: 1797703374,
      house_id: 111,
      counts: { buy_resell: 0, disenchant: 0, crafts: 0, recipes: 0 },
      buy_resell: [],
      disenchant: [],
      crafts: [],
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("missing", { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(payload), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(payload), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchDeals()).rejects.toThrow("API 404");
    const first = await fetchDeals(); // the failed request was evicted, so this one fetches again
    expect(await fetchDeals()).toBe(first); // and is then served from the cache
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith("/api/market/deals", undefined);
    clearMarketCache();
    expect(await fetchDeals()).not.toBe(first); // a fresh object from a fresh fetch
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test("fetchCatalog exposes the envelope's icon_base_url (null on an older snapshot or before the load)", async () => {
    expect(catalogIconBaseUrl()).toBeNull();
    const payload = (iconBaseUrl?: string): CatalogPayload => ({
      schema_version: 1,
      generated_at: "2026-12-19T18:44:55Z",
      ...(iconBaseUrl ? { icon_base_url: iconBaseUrl } : {}),
      cols: [...CATALOG_COLS],
      rows: [[13468, "Black Lotus", "UNCOMMON", 7, 9, 1000, 60, 0, 1, 0, 0, 101100, 102312, 153249, 874, 2107.92, 0.11, 0.4, "HIGH", false, 5, -22.1, 19, 18.7, 150000, "132889", 101100]],
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(payload("https://render.worldofwarcraft.com/forever-us/icons/56")), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(payload()), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const [item] = await fetchCatalog();
    expect(catalogIconBaseUrl()).toBe("https://render.worldofwarcraft.com/forever-us/icons/56");
    expect(item).toMatchObject({ item_id: 13468, median_24h: 150000, icon: "132889", best_sell_hour: 19, fresh_low: 101100 });
    clearMarketCache();
    expect(catalogIconBaseUrl()).toBeNull();
    await fetchCatalog();
    expect(catalogIconBaseUrl()).toBeNull();
  });
});

describe("trailingMedian24h", () => {
  const H = 3600;
  const newest = 1_800_000 * H; // an aligned epoch so the 24 h cutoff lands exactly on a bar
  const timestamps = Array.from({ length: 7 * 24 + 1 }, (_, i) => newest - (7 * 24 - i) * H);

  test("prefers the catalog's median_24h and only computes without one", () => {
    const last = timestamps.length - 1;
    expect(trailingMedian24h(2140, [[last, 1, 1, 1, 1, 0, 0]], timestamps)).toBe(2140);
    expect(trailingMedian24h(null, [[last, 1, 1, 1, 1, 0, 0]], timestamps)).toBe(1);
    expect(trailingMedian24h(0, [[last, 500, 500, 500, 1, 0, 0]], timestamps)).toBe(500); // 0 is "unpriced" → compute
  });

  test("is the exact median of min_price over the priced bars of the trailing 24 h (inclusive) of the newest bar", () => {
    const bar = (hoursAgo: number, min: number): Bar => [timestamps.indexOf(newest - hoursAgo * H), min, min * 2, min * 3, 9, 1, 0];
    // Odd count: the middle value.
    const odd = [bar(0, 100), bar(5, 300), bar(23, 200), bar(30, 9999), bar(25, 7777)];
    expect(trailingMedian24h(null, odd, timestamps)).toBe(200);
    // The cutoff is inclusive like the exporter's: the bar exactly 24 h back still counts, 25 h does not.
    expect(trailingMedian24h(null, [bar(0, 100), bar(24, 300), bar(25, 5000)], timestamps)).toBe(200);
    // Even count: the mean of the middle pair, like Python's statistics.median.
    expect(trailingMedian24h(null, [bar(1, 100), bar(2, 300), bar(3, 200), bar(4, 400), bar(40, 5000)], timestamps)).toBe(250);
    // Unpriced bars (min ≤ 0) never count, and the cutoff is against the shard's newest bar — not the item's own.
    expect(trailingMedian24h(null, [bar(1, 0), bar(2, -5), bar(3, 300), bar(25, 1000)], timestamps)).toBe(300);
    expect(trailingMedian24h(2123.5, [], timestamps)).toBe(2123.5);
  });

  test("nothing priced in the window, no bars, or no timestamps → null (never NaN)", () => {
    expect(trailingMedian24h(null, [], timestamps)).toBeNull();
    expect(trailingMedian24h(null, [], [])).toBeNull();
    expect(trailingMedian24h(null, [[0, 0, 0, 0, 1, 0, 0]], [newest])).toBeNull();
    expect(trailingMedian24h(null, [[7, 100, 100, 100, 1, 0, 0]], [])).toBeNull(); // ts_idx outside the timestamps
    expect(trailingMedian24h(null, [[0, 100, 100, 100, 1, 0, 0], [1, 300, 300, 300, 1, 0, 0]], [newest - 48 * H, newest])).toBe(300); // only the newest bar is in window
  });
});

describe("market UI widgets (SSR smoke)", () => {
  test("PriceHistoryChart renders empty, single-point, and multi-point with vendor floor without NaN; the range is controlled", () => {
    const noop = () => {};
    const emptyHtml = renderToStaticMarkup(createElement(PriceHistoryChart, { bars: [], timestamps: [], vendorFloor: 0, range: "7d", onRangeChange: noop }));
    expect(emptyHtml).toContain("No price history bars");

    const singleHtml = renderToStaticMarkup(
      createElement(PriceHistoryChart, {
        bars: [[0, 1000, 1100, 1200, 5, 2, 1]],
        timestamps: [1797700000],
        vendorFloor: 1050,
        range: "7d",
        onRangeChange: noop,
      }),
    );
    expect(singleHtml).not.toContain("NaN");
    expect(singleHtml).toContain("Vendor floor");

    const multiHtml = renderToStaticMarkup(
      createElement(PriceHistoryChart, {
        bars: [
          [0, 1000, 1100, 1200, 10, 4, 2],
          [1, 900, 1150, 1200, 12, 6, 1],
          [2, 1050, 1120, 1180, 9, 3, 5],
        ],
        timestamps: [1797690000, 1797693600, 1797697200],
        vendorFloor: 950,
        range: "24h",
        onRangeChange: noop,
      }),
    );
    expect(multiHtml).not.toContain("NaN");
    expect(multiHtml).toContain("<path");
    expect(multiHtml).toContain("Vendor floor");
    expect(multiHtml).toContain('class="mkt-swatch mkt-swatch-dashed" style="border-color:#5aa9ff"');
    expect(multiHtml).toContain('stroke="#5aa9ff"');
    // The controlled range is the pressed segment, and the aria-label names it.
    expect(multiHtml.match(/aria-pressed="true"[^>]*>24h</)).not.toBeNull();
    expect(multiHtml.match(/aria-pressed="true"[^>]*>7d</)).toBeNull();
    expect(multiHtml).toContain("Price and volume chart (24h, 3 hourly bars)");
  });

  test("OrderBookLadder renders empty state and flags bait tiers", () => {
    const emptyHtml = renderToStaticMarkup(createElement(OrderBookLadder, { tiers: undefined, low30: 10000 }));
    expect(emptyHtml).toContain("No live order book");

    const baitHtml = renderToStaticMarkup(
      createElement(OrderBookLadder, {
        tiers: [
          [50000, 1],
          [150000, 20],
        ],
        low30: 150000,
      }),
    );
    expect(baitHtml).toContain("BAIT");
    expect(baitHtml).toContain("1 likely bait");
    // Prices render as tinted WoW coins: the text still reads like formatMoney.
    expect(baitHtml).toContain('>5g</span> <span class="money-s">00s</span>');
    expect(baitHtml).toContain("money-g");
    expect(baitHtml).toContain("money-c");
  });
});

describe("staleFloorGapPct: the fresh floor well above Min is a stale cheap wall", () => {
  test("null without a fresh floor or a Min (an older snapshot, an unpriced item), or within the noise", () => {
    expect(STALE_FLOOR_GAP_PCT).toBe(25);
    expect(staleFloorGapPct(makeItem({ min_price: 1000, fresh_low: null }))).toBeNull();
    expect(staleFloorGapPct(makeItem({ min_price: 0, fresh_low: 1000 }))).toBeNull();
    expect(staleFloorGapPct(makeItem({ min_price: 1000, fresh_low: 1000 }))).toBeNull(); // every cheap listing is fresh
    expect(staleFloorGapPct(makeItem({ min_price: 1000, fresh_low: 1249 }))).toBeNull(); // +24.9 %: just under the bar
    expect(staleFloorGapPct(makeItem({ min_price: 1000, fresh_low: 1250 }))).toBe(25); // exactly at the bar
  });

  test("the gap as a percentage of Min once it is notable", () => {
    expect(staleFloorGapPct(makeItem({ min_price: 420000, fresh_low: 560000 }))).toBeCloseTo(33.333, 2);
    expect(staleFloorGapPct(makeItem({ min_price: 1700000, fresh_low: 2200000 }))).toBeCloseTo(29.412, 2);
    expect(staleFloorGapPct(makeItem({ min_price: 1, fresh_low: 3 }))).toBe(200);
  });

  test("the fixture carries both a stale wall and a clean floor", () => {
    const items = catalogItems(JSON.parse(readFileSync(new URL("../../fixtures/catalog.json", import.meta.url), "utf8")));
    const byId = (id: number) => items.find((item) => item.item_id === id)!;
    expect(staleFloorGapPct(byId(15063))).not.toBeNull(); // Devilsaur Gauntlets
    expect(staleFloorGapPct(byId(15060))).not.toBeNull(); // Living Leggings
    expect(staleFloorGapPct(byId(12359))).toBeNull(); // Thorium Bar
    expect(staleFloorGapPct(byId(25))).toBeNull(); // Worn Shortsword: no fresh listing at all
    expect(byId(25).fresh_low).toBeNull();
  });
});

describe("marketCsvRows: the table as a spreadsheet document", () => {
  const items = catalogItems(JSON.parse(readFileSync(new URL("../../fixtures/catalog.json", import.meta.url), "utf8")));
  const thorium = items.find((item) => item.item_id === 12359)!;
  const sword = items.find((item) => item.item_id === 25)!;
  const gauntlets = items.find((item) => item.item_id === 15063)!;

  test("one row per item under the header: ids, the verdict, money in whole copper, times in UTC hours, missing figures empty", () => {
    expect(MARKET_CSV_HEADER).toHaveLength(22);
    expect(marketCsvRows([thorium, sword])).toEqual([
      [12359, "Thorium Bar", "COM", "COMMON", 50, "HIGH", 2616, 2605, 2605, 2321, 2311, 12.7, 3, -15.8, 16, 13.9, 7856, 22804.71, 0.3, 0.23, "HIGH", 600],
      [25, "Worn Shortsword", "EQP", "COMMON", 2, "FAIR", 1000, 985, null, 1000, 1000, 0, null, null, null, null, 9, 1.88, 4.7, 4, "LOW", 7], // no fresh listing → an empty Fresh Low cell
    ]);
    // A stale cheap wall: the fresh floor is exported beside the Min it sits above, in whole copper.
    expect(marketCsvRows([gauntlets])[0]!.slice(6, 11)).toEqual([425000, 420000, 560000, 440000, 435000]);
    // An untraded item has empty money cells, never a pretend zero; a nameless one reads as its `Item #id`.
    const dead = makeItem({ low30: 0, min_price: 0, median_7d: null, median_24h: null, sell_price: 0, name: null, item_id: 999 });
    expect(marketCsvRows([dead])[0]).toEqual([999, "Item #999", "COM", "COMMON", 40, null, null, null, null, null, null, null, null, null, null, null, 50, 25, 2, 0.5, "HIGH", null]);
  });

  test("the document is RFC 4180 through and through, and an item name cannot run as a formula", () => {
    const csv = toCsv(MARKET_CSV_HEADER, marketCsvRows([makeItem({ name: '=HYPERLINK("x")', item_id: 7 })]));
    expect(csv.startsWith("Item ID,Item,Kind,Quality,Item Level,Verdict,Low30 (copper),")).toBe(true);
    expect(csv).toContain('7,"\'=HYPERLINK(""x"")"'); // neutralized first, then quoted with its quotes doubled
    expect(csv.endsWith("\r\n")).toBe(true);
  });
});
