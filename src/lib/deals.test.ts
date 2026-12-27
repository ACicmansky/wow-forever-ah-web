import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { BuyResellDeal, CraftDeal, DealsPayload, DisenchantDeal } from "../types/ah";
import { activeChips, filterRows, sortRows, type Column, type FilterState } from "./columnFilters";
import { BUY_RESELL_COLUMNS, DISENCHANT_COLUMNS, craftsColumns, formatDealPct } from "./deals";

const FIXTURE = JSON.parse(readFileSync(new URL("../../fixtures/deals.json", import.meta.url), "utf8")) as DealsPayload;
const BUY = FIXTURE.buy_resell as BuyResellDeal[];
const DE = FIXTURE.disenchant as DisenchantDeal[];
const CRAFTS = FIXTURE.crafts as CraftDeal[];
const ids = (rows: { item_id: number }[]) => rows.map((r) => r.item_id);
const output = (rows: CraftDeal[]) => rows.map((r) => r.output_item_id);

describe("formatDealPct", () => {
  test.each([
    [8, "+8%"],
    [0.04, "0%"],
    [-0.04, "0%"],
    [5.7, "+5.7%"],
    [-1.6, "-1.6%"],
    [51.7, "+51.7%"],
  ])("%s → %s", (value, text) => {
    expect(formatDealPct(value)).toBe(text);
  });
});

describe("Deals columns", () => {
  test("every column sorts and filters, with a hover hint", () => {
    for (const columns of [BUY_RESELL_COLUMNS, DISENCHANT_COLUMNS, craftsColumns(CRAFTS)] as readonly (readonly Column<any>[])[]) { // three row types, one loop
      for (const column of columns) {
        expect(column.sort, column.key).toBeTruthy();
        expect(column.hint, column.key).toBeTruthy();
        expect(column.filters?.length, column.key).toBeGreaterThanOrEqual(1); // the breakdown columns narrow by material / reagent too
      }
      const keys = columns.flatMap((c) => c.filters ?? []).map((f) => f.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
    expect(BUY_RESELL_COLUMNS.map((c) => c.label)).toEqual(["Item", "Buy At", "Ref", "Discount", "Net Profit", "Margin", "Demand", "Supply", "Sold/day", "Best Sell"]);
    expect(DISENCHANT_COLUMNS.map((c) => c.label)).toEqual(["Item", "iLvl", "Buy At", "DE Value", "Net Profit", "Margin", "Demand", "Supply", "Materials"]);
    expect(craftsColumns(CRAFTS).map((c) => c.label)).toEqual(["Craft", "Profession", "Mat Cost", "Sale Price", "Net Profit", "Margin", "Demand", "Sold/day", "DoS", "Best Sell", "Reagents"]);
  });

  test("the Profession filter offers the professions present in the rows", () => {
    const profession = craftsColumns(CRAFTS).flatMap((c) => c.filters ?? []).find((f) => f.key === "profession")!;
    expect(profession.type === "select" && profession.options.map((o) => o.value)).toEqual(["Alchemy", "Blacksmithing"]);
    const more = craftsColumns([...CRAFTS, { ...CRAFTS[0]!, profession: "Tailoring" }, { ...CRAFTS[1]!, profession: "Alchemy" }]);
    expect(more.flatMap((c) => c.filters ?? []).find((f) => f.key === "profession")).toMatchObject({ options: [{ value: "Alchemy", label: "Alchemy" }, { value: "Blacksmithing", label: "Blacksmithing" }, { value: "Tailoring", label: "Tailoring" }] });
  });
});

describe("Buy & Resell: filtering and sorting", () => {
  const run = (filters: FilterState, nowUtcHour = 12) => ids(filterRows(BUY, BUY_RESELL_COLUMNS, filters, { nowUtcHour }));

  test("text, money, the reference and its kind, percent, demand, supply, sold/day, and the sell window", () => {
    expect(run({ item: "  lotus " })).toEqual([13468]);
    expect(run({ item: "POTION" })).toEqual([118]);
    expect(run({ item: "nope" })).toEqual([]);
    expect(run({ buy_at: { min: null, max: 10000 } })).toEqual([118]); // ≤ 1g
    expect(run({ buy_at: { min: 100000, max: null } })).toEqual([]); // nothing at ≥ 10g
    expect(run({ ref: { min: 50000, max: null } })).toEqual([13468]);
    expect(run({ ref_kind: ["vendor_floor"] })).toEqual([118]);
    expect(run({ ref_kind: ["median_7d"] })).toEqual([13468]);
    expect(run({ ref_kind: ["vendor_floor", "median_7d"] })).toEqual([13468, 118]); // either kind, in the rows' order
    expect(run({ ref: { min: null, max: 150000 }, ref_kind: ["median_7d"] })).toEqual([13468]); // the 7d-median reference (120000) is under 15g — the Ref popover's two filters AND together
    // The Discount cells read -12% and -33%, so the bounds use that sign: Max -20 = at least 20% off.
    expect(run({ discount: { min: null, max: -20 } })).toEqual([118]);
    expect(run({ discount: { min: -20, max: null } })).toEqual([13468]);
    expect(run({ discount: { min: 1, max: null } })).toEqual([]); // no deal is priced above its reference
    expect(run({ profit: { min: 10000, max: null } })).toEqual([]);
    expect(run({ margin: { min: null, max: 10 } })).toEqual([13468]);
    expect(run({ demand: ["MED"] })).toEqual([118]);
    expect(run({ demand: ["HIGH"] })).toEqual([13468]);
    expect(run({ supply: { min: 1000, max: null } })).toEqual([118]);
    expect(run({ sold: { min: 2000, max: null } })).toEqual([13468]);
    expect(run({ sell: { activeNow: true, hasTiming: false, min: null, max: null } }, 20)).toEqual([13468]); // 19:00–22:00
    expect(run({ sell: { activeNow: true, hasTiming: false, min: null, max: null } }, 16)).toEqual([118]); // 15:00–18:00
    expect(run({ sell: { activeNow: false, hasTiming: true, min: null, max: null } })).toEqual([13468, 118]); // both have a window, in the rows' order
    expect(run({ demand: ["HIGH"], sell: { activeNow: true, hasTiming: false, min: null, max: null } }, 16)).toEqual([]);
  });

  test("sorting: first click per column, both directions, ties keep the collector's ranking", () => {
    const sorted = (key: string, dir: "asc" | "desc") => ids(sortRows(BUY, BUY_RESELL_COLUMNS, { key, dir }));
    expect(sortRows(BUY, BUY_RESELL_COLUMNS, null)).toBe(BUY);
    expect(sorted("item", "asc")).toEqual([13468, 118]); // Black Lotus before Minor Healing Potion
    expect(sorted("item", "desc")).toEqual([118, 13468]);
    expect(sorted("net_profit", "desc")).toEqual([13468, 118]); // 7234c before 2c
    expect(sorted("net_profit", "asc")).toEqual([118, 13468]);
    expect(sorted("margin_pct", "desc")).toEqual([118, 13468]); // 50 % before 8 %
    expect(sorted("discount_pct", "asc")).toEqual([13468, 118]);
    expect(sorted("demand_conf", "desc")).toEqual([13468, 118]); // HIGH before MED
    expect(sorted("best_sell_hour", "desc")).toEqual([118, 13468]); // by premium: +20 % before +18.7 %
    expect(sorted("ref_price", "asc")).toEqual([118, 13468]);
    // A null sorts last whichever way you sort.
    const noWindow = [{ ...BUY[0]!, best_sell_pct: null }, BUY[1]!];
    expect(ids(sortRows(noWindow, BUY_RESELL_COLUMNS, { key: "best_sell_hour", dir: "desc" }))).toEqual([118, 13468]);
    expect(ids(sortRows(noWindow, BUY_RESELL_COLUMNS, { key: "best_sell_hour", dir: "asc" }))).toEqual([118, 13468]);
  });
});

describe("Disenchant Flips: filtering and sorting", () => {
  const run = (filters: FilterState) => ids(filterRows(DE, DISENCHANT_COLUMNS, filters, { nowUtcHour: 12 }));

  test("name (even the generated one), iLvl, money, percent, demand, supply", () => {
    expect(run({ item: "9375" })).toEqual([9375]); // `Item #9375`
    expect(run({ item: "shard" })).toEqual([]); // materials are not part of the item name
    expect(run({ ilvl: { min: 40, max: 40 } })).toEqual([9375]);
    expect(run({ ilvl: { min: 41, max: null } })).toEqual([]);
    expect(run({ buy_at: { min: null, max: 300000 } })).toEqual([]); // 30g 65s 03c is above 30g
    expect(run({ de_value: { min: 460000, max: null } })).toEqual([9375]);
    expect(run({ profit: { min: 150000, max: null } })).toEqual([9375]);
    expect(run({ margin: { min: 50, max: null } })).toEqual([9375]);
    expect(run({ demand: ["HIGH"] })).toEqual([]);
    expect(run({ supply: { min: 2, max: null } })).toEqual([]);
    // The Materials funnel matches a material's name or item ID, case-insensitively.
    expect(run({ mats: "essence" })).toEqual([9375]);
    expect(run({ mats: "14344" })).toEqual([9375]);
    expect(run({ mats: "shard" })).toEqual([9375]);
    expect(run({ mats: "elemental" })).toEqual([]);
    expect(filterRows([], DISENCHANT_COLUMNS, {}, { nowUtcHour: 12 })).toEqual([]);
  });

  test("sorting by iLvl, buy at, DE value, profit, or margin puts the one row first either way", () => {
    for (const key of ["item_level", "buy_price", "de_value", "net_profit", "margin_pct"]) {
      for (const dir of ["asc", "desc"] as const) expect(ids(sortRows(DE, DISENCHANT_COLUMNS, { key, dir }))).toEqual([9375]);
    }
    const two = [DE[0]!, { ...DE[0]!, item_id: 1, item_level: 30, de_value: 500000 }];
    expect(ids(sortRows(two, DISENCHANT_COLUMNS, { key: "de_value", dir: "desc" }))).toEqual([1, 9375]);
    expect(ids(sortRows(two, DISENCHANT_COLUMNS, { key: "item_level", dir: "asc" }))).toEqual([1, 9375]);
  });
});

describe("Known Crafts: filtering and sorting", () => {
  const columns = craftsColumns(CRAFTS);
  const run = (filters: FilterState, nowUtcHour = 12) => output(filterRows(CRAFTS, columns, filters, { nowUtcHour }));

  test("craft name, profession, costs, profit, margin, demand, sold/day, DoS, and the sell window", () => {
    expect(run({ craft: "arcanite" })).toEqual([12361, 15872]);
    expect(run({ craft: "SKELETON" })).toEqual([15872]);
    expect(run({ profession: ["Alchemy"] })).toEqual([12361]);
    expect(run({ profession: ["Blacksmithing"] })).toEqual([15872]);
    expect(run({ mat_cost: { min: null, max: 100000 } })).toEqual([]);
    expect(run({ mat_cost: { min: 139874, max: null } })).toEqual([15872]);
    expect(run({ sale_price: { min: null, max: 130000 } })).toEqual([12361]);
    expect(run({ profit: { min: 10000, max: null } })).toEqual([]);
    expect(run({ margin: { min: null, max: 2 } })).toEqual([15872]);
    expect(run({ demand: ["MED"] })).toEqual([]);
    expect(run({ sold: { min: 50, max: null } })).toEqual([15872]);
    expect(run({ dos: { min: null, max: 0.5 } })).toEqual([15872]);
    expect(run({ sell: { activeNow: true, hasTiming: false, min: null, max: null } }, 17)).toEqual([12361, 15872]); // 15:00–18:00
    expect(run({ sell: { activeNow: true, hasTiming: false, min: null, max: null } }, 18)).toEqual([]);
    expect(run({ profession: ["Blacksmithing"], dos: { min: null, max: 0.5 }, sell: { activeNow: false, hasTiming: true, min: null, max: null } })).toEqual([15872]);
    // The Reagents funnel matches any reagent's name or item ID: Thorium Bar (row 1) and Thorium Ore (row 2) both count.
    expect(run({ mats: "crystal" })).toEqual([12361]);
    expect(run({ mats: "12360" })).toEqual([15872]);
    expect(run({ mats: "THORIUM" })).toEqual([12361, 15872]);
    expect(run({ mats: "elemental" })).toEqual([]);
  });

  test("sorting by name, profession, costs, profit, demand, sales, or DoS", () => {
    const sorted = (key: string, dir: "asc" | "desc") => output(sortRows(CRAFTS, columns, { key, dir }));
    expect(sorted("name", "asc")).toEqual([15872, 12361]); // Arcanite Skeleton Key before Transmute: Arcanite
    expect(sorted("profession", "desc")).toEqual([15872, 12361]);
    expect(sorted("net_profit", "asc")).toEqual([15872, 12361]); // 2288c before 6430c
    expect(sorted("sale_price", "desc")).toEqual([15872, 12361]);
    expect(sorted("sold_low_day", "desc")).toEqual([15872, 12361]); // 114.82 before 42.1
    expect(sorted("dos", "asc")).toEqual([15872, 12361]); // 0.4d before 0.8d
    const noDos = [{ ...CRAFTS[0]!, dos: null }, CRAFTS[1]!];
    expect(output(sortRows(noDos, columns, { key: "dos", dir: "desc" }))).toEqual([15872, 12361]);
  });

  test("the chips read the same way as on Market", () => {
    const state = { profession: ["Blacksmithing"], profit: { min: 10000, max: null }, sell: { activeNow: true, hasTiming: false, min: null, max: null } };
    expect(activeChips(columns, state).map((c) => `${c.filter.label}: ${c.text}`)).toEqual(["Profession: Blacksmithing", "Net Profit: ≥ 1g 00s", "Best Sell: Active now"]);
  });
});
