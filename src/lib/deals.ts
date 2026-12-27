/**
 * The Deals board's tables: the sortable, filterable columns of Buy & Resell, Disenchant Flips, and Known
 * Crafts. Pure definitions — the page owns the sort and filter state and runs `filterRows` / `sortRows`.
 */
import type { BuyResellDeal, CraftDeal, DemandConfidence, DisenchantDeal } from "../types/ah";
import type { Column, ColumnFilter, ColumnSort } from "./columnFilters";
import { DEMAND_CONFIDENCES, DEMAND_RANK, itemDisplayName } from "./market";

const DEMAND_OPTIONS = DEMAND_CONFIDENCES.map((value) => ({ value, label: value }));

/** A margin / discount percentage as the Deals tables show it: one decimal, signed when positive, bare `0%` at zero. */
export function formatDealPct(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  if (rounded === 0) return "0%";
  return `${rounded > 0 ? "+" : ""}${Number(rounded.toFixed(1))}%`;
}

const text = <T>(key: string, label: string, value: (row: T) => string | null): ColumnFilter<T> => ({ key, label, type: "text", value });
const money = <T>(key: string, label: string, value: (row: T) => number): ColumnFilter<T> => ({ key, label, type: "money", value });
const pct = <T>(key: string, label: string, value: (row: T) => number, hint?: string): ColumnFilter<T> => ({ key, label, type: "pct", value, hint });
const count = <T>(key: string, label: string, value: (row: T) => number | null, integer = false): ColumnFilter<T> => ({ key, label, type: "number", integer, value });
const demand = <T>(value: (row: T) => DemandConfidence): ColumnFilter<T> => ({ key: "demand", label: "Demand", type: "select", options: DEMAND_OPTIONS, value });
const sellWindow = <T>(hour: (row: T) => number | null): ColumnFilter<T> => ({ key: "sell", label: "Best Sell", type: "timing", hour });
const of = <T, V extends number | string | null>(value: (row: T) => V, desc = false): ColumnSort<T> => ({ value, desc });
const byName = <T extends { item_id: number; name: string | null }>(row: T) => itemDisplayName(row);
/** The deal's materials or reagents as one haystack of `Name #id` — so the text filter matches a name or an item ID. */
const matsText = <T extends { mats: readonly { item_id: number; name: string | null }[] }>(key: string, label: string): ColumnFilter<T> => ({
  key,
  label,
  type: "text",
  placeholder: "Search by name or ID",
  value: (row) => row.mats.map((mat) => `${itemDisplayName(mat)} #${mat.item_id}`).join(" | "),
});

const DEMAND_COLUMN = { label: "Demand", hint: "Confidence in the price, from real sales: HIGH, MED, or LOW." };
const NET_PROFIT_HINT = "Reference minus buy price, net of the 5% AH cut (vendor exits have no cut).";
const DE_PROFIT_HINT = "Expected disenchant value minus the buy price (the value is already net of the 5% AH cut).";
const SELL_HINT = "The collector's best 3-hour selling window on your clock, with its premium vs the 7-day median.";
const CRAFT_SELL_HINT = "The collector's best 3-hour selling window for the craft, on your clock.";

export type BuyResellColumnKey =
  | "item"
  | "buy_price"
  | "ref_price"
  | "discount_pct"
  | "net_profit"
  | "margin_pct"
  | "demand_conf"
  | "supply"
  | "sold_low_day"
  | "best_sell_hour";

export const BUY_RESELL_COLUMNS: readonly Column<BuyResellDeal, BuyResellColumnKey>[] = [
  { key: "item", label: "Item", primary: true, hint: "The item. Click to sort; the funnel narrows by name.", sort: of(byName), filters: [text("item", "Item", byName)] },
  { key: "buy_price", label: "Buy At", hint: "The price to buy at right now.", numeric: true, sort: of((d) => d.buy_price), filters: [money("buy_at", "Buy At", (d) => d.buy_price)] },
  {
    key: "ref_price",
    label: "Ref",
    hint: "The exit the deal assumes: the vendor AH floor (certain) or the 7-day median (a resale).",
    numeric: true,
    sort: of((d) => d.ref_price),
    filters: [
      money("ref", "Ref", (d) => d.ref_price),
      {
        key: "ref_kind",
        label: "Ref",
        type: "select",
        options: [
          { value: "vendor_floor", label: "Vendor Floor" },
          { value: "median_7d", label: "7d Median" },
        ],
        value: (d) => d.ref_kind,
      },
    ],
  },
  {
    key: "discount_pct",
    label: "Discount",
    hint: "How far below the reference the buy price is — negative like the cells, so Max -20 means at least 20% off.",
    numeric: true,
    sort: of((d) => d.discount_pct, true),
    filters: [pct("discount", "Discount", (d) => -d.discount_pct, "Negative like the cells: Max -20 means at least 20% off, Min -10 means no more than 10% off.")], // the sign the cells show
  },
  { key: "net_profit", label: "Net Profit", hint: NET_PROFIT_HINT, numeric: true, sort: of((d) => d.net_profit, true), filters: [money("profit", "Net Profit", (d) => d.net_profit)] },
  { key: "margin_pct", label: "Margin", hint: "Net profit as a share of the buy price.", numeric: true, sort: of((d) => d.margin_pct, true), filters: [pct("margin", "Margin", (d) => d.margin_pct)] },
  { key: "demand_conf", ...DEMAND_COLUMN, numeric: true, sort: of((d) => DEMAND_RANK[d.demand_conf], true), filters: [demand((d) => d.demand_conf)] },
  { key: "supply", label: "Supply", hint: "Listings for sale right now.", numeric: true, sort: of((d) => d.supply), filters: [count("supply", "Supply", (d) => d.supply, true)] },
  { key: "sold_low_day", label: "Sold/day", hint: "Sales per day at the low price.", numeric: true, sort: of((d) => d.sold_low_day, true), filters: [count("sold", "Sold/day", (d) => d.sold_low_day)] },
  { key: "best_sell_hour", label: "Best Sell", hint: SELL_HINT, numeric: true, sort: of((d) => d.best_sell_pct, true), filters: [sellWindow((d) => d.best_sell_hour)] },
];

export type DisenchantColumnKey =
  | "item"
  | "item_level"
  | "buy_price"
  | "de_value"
  | "net_profit"
  | "margin_pct"
  | "demand_conf"
  | "supply"
  | "mats";

export const DISENCHANT_COLUMNS: readonly Column<DisenchantDeal, DisenchantColumnKey>[] = [
  { key: "item", label: "Item", primary: true, hint: "The item. Click to sort; the funnel narrows by name.", sort: of(byName), filters: [text("item", "Item", byName)] },
  { key: "item_level", label: "iLvl", hint: "Item level — disenchant loot scales with it.", numeric: true, sort: of((d) => d.item_level), filters: [count("ilvl", "iLvl", (d) => d.item_level, true)] },
  { key: "buy_price", label: "Buy At", hint: "The price to buy at right now.", numeric: true, sort: of((d) => d.buy_price), filters: [money("buy_at", "Buy At", (d) => d.buy_price)] },
  { key: "de_value", label: "DE Value", hint: "Expected disenchant loot value, net of the 5% AH cut.", numeric: true, sort: of((d) => d.de_value), filters: [money("de_value", "DE Value", (d) => d.de_value)] },
  { key: "net_profit", label: "Net Profit", hint: DE_PROFIT_HINT, numeric: true, sort: of((d) => d.net_profit, true), filters: [money("profit", "Net Profit", (d) => d.net_profit)] },
  { key: "margin_pct", label: "Margin", hint: "Net profit as a share of the buy price.", numeric: true, sort: of((d) => d.margin_pct, true), filters: [pct("margin", "Margin", (d) => d.margin_pct)] },
  { key: "demand_conf", ...DEMAND_COLUMN, numeric: true, sort: of((d) => DEMAND_RANK[d.demand_conf], true), filters: [demand((d) => d.demand_conf)] },
  { key: "supply", label: "Supply", hint: "Listings for sale right now.", numeric: true, sort: of((d) => d.supply), filters: [count("supply", "Supply", (d) => d.supply, true)] },
  { key: "mats", label: "Materials", hint: "Each material's chance × average quantity × unit price. The funnel narrows by material name or ID.", sort: of((d) => d.mats.length, true), filters: [matsText("mats", "Materials")] },
];

export type CraftColumnKey =
  | "name"
  | "profession"
  | "mat_cost"
  | "sale_price"
  | "net_profit"
  | "margin_pct"
  | "demand_conf"
  | "sold_low_day"
  | "dos"
  | "best_sell_hour"
  | "mats";

/** Known Crafts columns; the Profession filter offers the professions present in `rows`. */
export function craftsColumns(rows: readonly CraftDeal[]): readonly Column<CraftDeal, CraftColumnKey>[] {
  const name = (d: CraftDeal) => itemDisplayName({ item_id: d.output_item_id, name: d.name });
  const professions = [...new Set(rows.map((d) => d.profession))].sort();
  return [
    { key: "name", label: "Craft", primary: true, hint: "The recipe's output item. Click to sort; the funnel narrows by name.", sort: of(name), filters: [text("craft", "Craft", name)] },
    {
      key: "profession",
      label: "Profession",
      hint: "The crafting profession of the recipe.",
      sort: of((d) => d.profession),
      filters: [{ key: "profession", label: "Profession", type: "select" as const, options: professions.map((value) => ({ value, label: value })), value: (d: CraftDeal) => d.profession }],
    },
    { key: "mat_cost", label: "Mat Cost", hint: "Total reagent cost — per reagent, the cheaper of the AH or a subcraft.", numeric: true, sort: of((d) => d.mat_cost), filters: [money("mat_cost", "Mat Cost", (d) => d.mat_cost)] },
    { key: "sale_price", label: "Sale Price", hint: "The conservative sale price the craft assumes.", numeric: true, sort: of((d) => d.sale_price), filters: [money("sale_price", "Sale Price", (d) => d.sale_price)] },
    { key: "net_profit", label: "Net Profit", hint: "Sale price minus reagent cost, net of the 5% AH cut.", numeric: true, sort: of((d) => d.net_profit, true), filters: [money("profit", "Net Profit", (d) => d.net_profit)] },
    { key: "margin_pct", label: "Margin", hint: "Net profit as a share of the reagent cost.", numeric: true, sort: of((d) => d.margin_pct, true), filters: [pct("margin", "Margin", (d) => d.margin_pct)] },
    { key: "demand_conf", ...DEMAND_COLUMN, numeric: true, sort: of((d) => DEMAND_RANK[d.demand_conf], true), filters: [demand((d) => d.demand_conf)] },
    { key: "sold_low_day", label: "Sold/day", hint: "Sales per day at the low price.", numeric: true, sort: of((d) => d.sold_low_day, true), filters: [count("sold", "Sold/day", (d) => d.sold_low_day)] },
    { key: "dos", label: "DoS", hint: "Days of supply: how long the current stock lasts at the recent sales rate.", numeric: true, sort: of((d) => d.dos), filters: [count("dos", "DoS", (d) => d.dos)] },
    { key: "best_sell_hour", label: "Best Sell", hint: CRAFT_SELL_HINT, numeric: true, sort: of((d) => d.best_sell_hour), filters: [sellWindow((d) => d.best_sell_hour)] },
    { key: "mats", label: "Reagents", hint: "Each reagent's quantity × unit price; (subcraft) when cheaper to craft than to buy. The funnel narrows by reagent name or ID.", sort: of((d) => d.mats.length, true), filters: [matsText("mats", "Reagents")] },
  ];
}
