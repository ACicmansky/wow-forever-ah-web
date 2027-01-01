import { describe, expect, test } from "vitest";
import { DEFAULT_CATALOG_QUERY, applyPreset, filterAndSortCatalog } from "./market";
import type { CatalogItem } from "../types/ah";
import {
  VERDICT_ORDER,
  describeVerdict,
  effectivePrice,
  verdictClass,
  verdictFor,
  verdictForItem,
  verdictPct,
} from "./verdict";

const item = (overrides: Partial<Pick<CatalogItem, "low30" | "min_price" | "median_7d" | "sell_price">>): Pick<CatalogItem, "low30" | "min_price" | "median_7d" | "sell_price"> => ({
  low30: 1000,
  min_price: 1000,
  median_7d: 1000,
  sell_price: 0,
  ...overrides,
});

describe("verdictFor — the ForeverAHTooltip thresholds, 1:1", () => {
  test.each([
    [850, "GREAT BUY"], // −15.0 % is the inclusive GREAT BUY edge
    [851, "GOOD BUY"],
    [920, "GOOD BUY"], // −8.0 % is the inclusive GOOD BUY edge
    [921, "FAIR"],
    [999, "FAIR"],
    [1000, "FAIR"],
    [1079, "FAIR"], // +8 % is NOT fair: FAIR is strictly below 8
    [1080, "HIGH"],
    [1200, "HIGH"], // +20 % is the inclusive HIGH edge
    [1201, "OVERPRICED"],
    [5000, "OVERPRICED"],
  ] as const)("price %i vs a 7d median of 1000 → %s", (price, expected) => {
    expect(verdictFor(price, 1000, 0)).toBe(expected);
  });

  test("vendor flips outrank the median: strictly below sell_price is INSTANT BUY whatever the median says", () => {
    expect(verdictFor(18, 10, 19)).toBe("INSTANT BUY"); // above the median, still a 1c vendor profit
    expect(verdictFor(99, null, 100)).toBe("INSTANT BUY"); // needs no 7d baseline at all
    expect(verdictFor(19, 10, 19)).toBe("OVERPRICED"); // break-even at vendor price: not profitable
    expect(verdictFor(100, 100, 100)).toBe("FAIR"); // sell_price === price: 0c profit
    expect(verdictFor(104, 1000, 100)).toBe("GREAT BUY"); // buying at 104c and vendoring for 100c loses 4c
    expect(verdictFor(104, 104, 100)).toBe("FAIR");
    expect(verdictFor(105, 105, 100)).toBe("FAIR");
  });

  test("no price, or no 7d baseline and no vendor value, means no verdict", () => {
    expect(verdictFor(0, 1000, 100)).toBeNull(); // an unpriced item is never an instant buy
    expect(verdictFor(1000, null, 0)).toBeNull();
    expect(verdictFor(1000, 0, 0)).toBeNull();
    expect(verdictFor(0, null, 0)).toBeNull();
    expect(verdictFor(-5, 1000, 0)).toBeNull();
  });

  test("INSTANT BUY verdict and the Instant Buys preset match the exact same items across the vendor boundary", () => {
    const row = (id: number, low30: number): CatalogItem =>
      ({
        item_id: id,
        name: `Item ${id}`,
        quality: "COMMON",
        class_id: 7,
        subclass_id: 0,
        sell_price: 100,
        item_level: 0,
        required_level: 0,
        is_stackable: 1,
        is_equippable: 0,
        house_id: 0,
        min_price: low30,
        low30,
        median_7d: 1000,
        supply: 1,
        sold_low_day: 0,
        relist_noise: null,
        dos: null,
        demand_conf: "LOW",
        is_random_suffix: false,
        best_buy_hour: null,
        best_buy_pct: null,
        best_sell_hour: null,
        best_sell_pct: null,
        median_24h: null,
        icon: null,
        fresh_low: null,
      }) as CatalogItem;
    const probe = [row(1, 99), row(2, 100), row(3, 104), row(4, 105), row(5, 106)];
    const badged = probe.filter((r) => verdictForItem(r) === "INSTANT BUY").map((r) => r.item_id);
    const preset = filterAndSortCatalog(probe, applyPreset(DEFAULT_CATALOG_QUERY, "instant-buys")).map((r) => r.item_id);
    expect(badged).toEqual([1]);
    expect(preset).toEqual(badged);
  });

  test("verdictPct is the signed % vs the 7d median, null without a baseline", () => {
    expect(verdictPct(850, 1000)).toBeCloseTo(-15);
    expect(verdictPct(1200, 1000)).toBeCloseTo(20);
    expect(verdictPct(1000, null)).toBeNull();
    expect(verdictPct(0, 1000)).toBeNull();
  });

  test("verdictForItem reads the going price (low30, else min_price) and the row's vendor sell price", () => {
    expect(verdictForItem(item({ low30: 0, min_price: 500, sell_price: 600, median_7d: null }))).toBe("INSTANT BUY");
    expect(verdictForItem(item({ low30: 900, min_price: 100, sell_price: 0 }))).toBe("GOOD BUY"); // low30 is the going price, not the bait min
    expect(verdictForItem(item({ low30: 0, min_price: 0 }))).toBeNull();
    expect(effectivePrice(item({ low30: 0, min_price: 450 }))).toBe(450);
    expect(effectivePrice(item({ low30: 0, min_price: 0 }))).toBe(0);
  });

  test("the Market's Verdict column sorts best-first and leaves verdictless rows last", () => {
    const full = (id: number, overrides: Partial<CatalogItem>): CatalogItem =>
      ({
        item_id: id,
        name: `Item ${id}`,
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
        supply: 1,
        sold_low_day: 1,
        relist_noise: 0,
        dos: 1,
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
      }) as CatalogItem;
    const items = [
      full(1, { low30: 1500 }), // OVERPRICED
      full(2, { low30: 800 }), // GREAT BUY
      full(3, { low30: 0, min_price: 0 }), // none
      full(4, { low30: 1000, sell_price: 1200 }), // INSTANT BUY (1000 < 1200)
      full(5, { low30: 1100 }), // HIGH
    ];
    const ids = (rows: { item_id: number }[]) => rows.map((r) => r.item_id);
    expect(ids(filterAndSortCatalog(items, { sortBy: "verdict", sortDir: "asc" }))).toEqual([4, 2, 5, 1, 3]);
    expect(ids(filterAndSortCatalog(items, { sortBy: "verdict", sortDir: "desc" }))).toEqual([1, 5, 2, 4, 3]); // nulls stay last
  });
});

describe("verdict presentation", () => {
  test("describeVerdict is one plain-English line, with the 24h median when known", () => {
    expect(describeVerdict("GREAT BUY", 82000, 100000, 0, 2140)).toBe("Great buy — 18% below the 7d median (24h median 21s 40c).");
    expect(describeVerdict("GOOD BUY", 92000, 100000, 0)).toBe("Good buy — 8% below the 7d median.");
    expect(describeVerdict("FAIR", 100000, 100000, 0)).toBe("Fairly priced — at the 7d median.");
    expect(describeVerdict("FAIR", 107000, 100000, 0, null)).toBe("Fairly priced — +7% vs the 7d median.");
    expect(describeVerdict("FAIR", 97000, 100000, 0, undefined)).toBe("Fairly priced — -3% vs the 7d median.");
    expect(describeVerdict("HIGH", 110000, 100000, 0)).toBe("Priced high — 10% above the 7d median.");
    expect(describeVerdict("OVERPRICED", 150000, 100000, 0)).toBe("Overpriced — 50% above the 7d median.");
    expect(describeVerdict("INSTANT BUY", 500, null, 600, 480)).toBe("Instant buy — vendors pay 6s for a 5s listing (24h median 4s 80c).");
    expect(describeVerdict("INSTANT BUY", 500, null, 600, 0)).toBe("Instant buy — vendors pay 6s for a 5s listing.");
  });

  test("percentages round to whole numbers like the addon's FormatPct, never -0", () => {
    expect(describeVerdict("GOOD BUY", 91500, 100000, 0)).toBe("Good buy — 9% below the 7d median."); // 8.5 rounds up
    expect(describeVerdict("FAIR", 100400, 100000, 0)).toBe("Fairly priced — at the 7d median."); // 0.4 rounds to 0
  });

  test("class names and ordering", () => {
    expect(verdictClass("GREAT BUY")).toBe("mkt-verdict mkt-verdict-great-buy");
    expect(verdictClass("INSTANT BUY")).toBe("mkt-verdict mkt-verdict-instant-buy");
    expect(VERDICT_ORDER[0]).toBe("INSTANT BUY");
    expect(VERDICT_ORDER).toHaveLength(6);
  });
});
