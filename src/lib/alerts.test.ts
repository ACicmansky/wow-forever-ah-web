import { describe, expect, test } from "vitest";
import {
  createDefaultAlertConfig,
  cumulativeDepthAtCap,
  diffConfigs,
  evaluateWatchlistTarget,
  isStaleCap,
  parseGateTag,
  parseKeyItemId,
  searchCatalog,
  suggestedCapCopper,
  suggestedMinDepth,
} from "./alerts";
import { shardForItem } from "./market";
import type { CatalogItem } from "../types/ah";

function sampleItem(overrides: Partial<CatalogItem> = {}): CatalogItem {
  return {
    item_id: 15872,
    name: "Arcanite Skeleton Key",
    quality: "UNCOMMON",
    class_id: 0,
    subclass_id: 8,
    sell_price: 625,
    item_level: 55,
    required_level: 0,
    is_stackable: 1,
    is_equippable: 0,
    house_id: 0,
    min_price: 149798,
    low30: 149799,
    median_7d: 115548.5,
    supply: 40,
    sold_low_day: 114.82,
    relist_noise: 0.2,
    dos: 0.4,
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

describe("watchlist live ladder depth and cap evaluation", () => {
  const ladder: [number, number][] = [
    [149798, 2],
    [149799, 13],
    [149800, 5],
    [149999, 15],
    [159998, 5],
  ];

  test("cumulativeDepthAtCap sums every ladder tier at or below cap", () => {
    expect(cumulativeDepthAtCap(ladder, 105000)).toBe(0);
    expect(cumulativeDepthAtCap(ladder, 149798)).toBe(2);
    expect(cumulativeDepthAtCap(ladder, 149800)).toBe(20);
    expect(cumulativeDepthAtCap(ladder, 150000)).toBe(35);
    expect(cumulativeDepthAtCap(ladder, 200000)).toBe(40);
    expect(cumulativeDepthAtCap([], 150000)).toBe(0);
    expect(cumulativeDepthAtCap(undefined, 150000)).toBeNull();
  });

  test("evaluateWatchlistTarget distinguishes WOULD TRIGGER, Thin depth, Above cap, and No book", () => {
    const keyItem = sampleItem();

    // Depth 20 >= min_depth 20 -> WOULD TRIGGER
    expect(
      evaluateWatchlistTarget({ max_unit_copper: 149800, min_depth: 20 }, keyItem, ladder),
    ).toEqual({ depthAtCap: 20, status: "would_trigger", staleCap: true });

    // Depth 2 at 149798 < min_depth 5 -> Thin depth
    expect(
      evaluateWatchlistTarget({ max_unit_copper: 149798, min_depth: 5 }, keyItem, ladder),
    ).toEqual({ depthAtCap: 2, status: "thin_depth", staleCap: true });

    // Zero depth at <= 105000 -> Above cap (and cap < median_7d so not stale)
    expect(
      evaluateWatchlistTarget({ max_unit_copper: 105000, min_depth: 2 }, keyItem, ladder),
    ).toEqual({ depthAtCap: 0, status: "above_cap", staleCap: false });

    // Missing order book, but catalog min_price > cap still proves Above cap
    expect(
      evaluateWatchlistTarget({ max_unit_copper: 105000, min_depth: 2 }, keyItem, undefined),
    ).toEqual({ depthAtCap: null, status: "above_cap", staleCap: false });

    // Missing order book and min_price <= cap -> No book
    expect(
      evaluateWatchlistTarget({ max_unit_copper: 150000, min_depth: 2 }, keyItem, undefined),
    ).toEqual({ depthAtCap: null, status: "no_book", staleCap: true });
  });

  test("isStaleCap flags caps at or above 7d median and ignores missing medians", () => {
    expect(isStaleCap(115549, 115548.5)).toBe(true);
    expect(isStaleCap(115548.5, 115548.5)).toBe(true);
    expect(isStaleCap(115548, 115548.5)).toBe(false);
    expect(isStaleCap(100000, null)).toBe(false);
    expect(isStaleCap(100000, undefined)).toBe(false);
    expect(isStaleCap(100000, 0)).toBe(false);
  });

  test("suggestedCapCopper stays below both low30 and median_7d; suggestedMinDepth and shardForItem work", () => {
    const keyItem = sampleItem({ low30: 149799, median_7d: 115548.5 });
    const cap = suggestedCapCopper(keyItem);
    expect(cap).toBe(Math.floor(115548.5 * 0.85));
    expect(isStaleCap(cap, keyItem.median_7d)).toBe(false);

    const lotus = sampleItem({ item_id: 13468, low30: 102312, median_7d: 153249 });
    expect(suggestedCapCopper(lotus)).toBe(Math.floor(102312 * 0.85));

    expect(suggestedMinDepth({ is_stackable: 1 })).toBe(20);
    expect(suggestedMinDepth({ is_stackable: 0 })).toBe(1);
    expect(shardForItem(15872)).toBe(0);
    expect(shardForItem(12359)).toBe(7);
  });
});

describe("catalog search, diffing, and inspector helpers", () => {
  test("searchCatalog prioritizes exact ID, then prefix, then substring", () => {
    const items = [
      sampleItem({ item_id: 12359, name: "Thorium Bar" }),
      sampleItem({ item_id: 12360, name: "Arcanite Bar" }),
      sampleItem({ item_id: 15872, name: "Arcanite Skeleton Key" }),
    ];
    expect(searchCatalog(items, "12359").map((i) => i.item_id)).toEqual([12359]);
    expect(searchCatalog(items, "arcanite").map((i) => i.item_id)).toEqual([12360, 15872]);
    expect(searchCatalog(items, "bar").map((i) => i.item_id)).toEqual([12359, 12360]);
    expect(searchCatalog(items, "   ")).toEqual([]);
  });

  test("diffConfigs ignores version/updated_at and summarizes watchlist and threshold edits", () => {
    const base = createDefaultAlertConfig();
    base.version = 3;
    base.updated_at = 1000;
    base.thresholds.watchlist = [
      { item_id: 15872, name: "Arcanite Skeleton Key", max_unit_copper: 105000, min_depth: 2, enabled: true },
    ];

    const draft = structuredClone(base);
    draft.version = 9;
    draft.updated_at = 9999;
    expect(diffConfigs(base, draft)).toEqual([]);

    draft.thresholds.watchlist[0]!.max_unit_copper = 95000;
    draft.thresholds.watchlist.push({
      item_id: 12359,
      name: "Thorium Bar",
      max_unit_copper: 1900,
      min_depth: 100,
      enabled: true,
    });
    draft.thresholds.big_ticket.min_profit_copper = 75000;

    const diffs = diffConfigs(base, draft);
    expect(diffs).toEqual([
      {
        path: "watchlist: Arcanite Skeleton Key (#15872).max_unit_copper",
        kind: "changed",
        before: "10g 50s",
        after: "9g 50s",
      },
      {
        path: "watchlist: Thorium Bar (#12359)",
        kind: "added",
        after: "cap 19s, depth >= 100",
      },
      {
        path: "thresholds.big_ticket.min_profit_copper",
        kind: "changed",
        before: "5g 00s",
        after: "7g 50s",
      },
    ]);
  });

  test("parseKeyItemId and parseGateTag parse collector alert strings cleanly", () => {
    expect(parseKeyItemId("watchlist:12359")).toBe(12359);
    expect(parseKeyItemId("big_ticket:15758")).toBe(15758);
    expect(parseKeyItemId("invalid")).toBeNull();

    expect(parseGateTag("above_cap 23s 10c > 19s 00c")).toEqual({ tag: "above_cap", rest: "23s 10c > 19s 00c" });
    expect(parseGateTag("bait_bar 0.88 > 0.75")).toEqual({ tag: "bait_bar", rest: "0.88 > 0.75" });
    expect(parseGateTag("3 equippable gear listing(s) excluded")).toEqual({
      tag: null,
      rest: "3 equippable gear listing(s) excluded",
    });
  });
});
