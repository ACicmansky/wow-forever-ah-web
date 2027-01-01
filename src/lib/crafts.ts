/**
 * The `/crafts` board (KV `crafts`, written by `wow-forever-config` → `tools/ah_crafts.py`): the compact payload
 * joined with catalog rows into typed `CraftRow`s, the honest default view and the rest of the query, and the
 * table's columns. Pure (no DOM, no React); the URL codec lives in `url.ts`.
 *
 * Default view = what a crafter can actually sell: BoP outputs hidden, outputs without an AH sale price hidden,
 * and proven demand (MED or HIGH with at least one confident sale). The demand bar's `All` and the two toggles
 * open the rest up; nothing is ever invented — every unknown in the payload is `-1` and renders as `—`.
 */
import type { CatalogItem, CraftEvalRow, CraftMatSource, CraftsPayload, DemandConfidence } from "../types/ah";
import { activeChips, allFilters, filterRows, isEncoded, sortRows, withoutFilter } from "./columnFilters";
import type { Column, ColumnFilter, EncodedFilter, FilterState, FilterValue, SortDir, SortState } from "./columnFilters";
import { grossSale as netSale, patternSources, scopedSpec, skillColor } from "./leveling";
import { DEMAND_RANK, itemDisplayName } from "./market";
import { formatMoney } from "./money";
import type { CsvCell } from "./export";

/** The payload's "unknown" marker for every numeric field — never `null`, never a real zero. */
export const UNKNOWN = -1;
export const CRAFT_MAT_SOURCES: readonly CraftMatSource[] = ["ah", "vendor", "subcraft"];
export const CRAFT_MAT_SOURCE_LABEL: Record<CraftMatSource, string> = { ah: "AH", vendor: "Vendor", subcraft: "Self-craft" };
export const DEMAND_BY_IDX: readonly DemandConfidence[] = ["LOW", "MED", "HIGH"];
/** Blizzard's `ItemQuality` 0..7, for an output the catalog does not know. */
export const CRAFT_QUALITIES = ["POOR", "COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY", "ARTIFACT", "HEIRLOOM"] as const;
const SOURCE_LABEL: Record<string, string> = { vendor: "Vendor", drop: "Drop", quest: "Quest", trainer: "Trainer", favor: "Favor", craft: "Crafted", fish: "Fishing" };

export interface CraftReagent {
  itemId: number;
  qty: number;
  /** Unit price paid in copper (`UNKNOWN` when the recipe did not price). */
  unitPrice: number;
  /** Where the unit came from; null when unknown or the payload's index is out of range. */
  source: CraftMatSource | null;
  name: string | null;
  icon: string | null;
}

/** One recipe, priced: `recipes[i]` + `eval[i]` + the catalog rows of its output and reagents. */
export interface CraftRow {
  index: number;
  spellId: number;
  outputItemId: number;
  outputQty: number;
  /** The catalog's name for the output (null → `Item #<id>`); the payload carries ids only. */
  name: string | null;
  quality: string | null;
  icon: string | null;
  profession: string; // "" when the index is unknown
  /** Required skill (orange); the yellow / green / gray bands follow, `UNKNOWN` for any. */
  req: number;
  yellow: number;
  green: number;
  gray: number;
  category: string;
  itemLevel: number;
  patternId: number;
  sources: string[];
  spec: string;
  /** `1` BoE / commodity, `0` BoP (ON_ACQUIRE), `-1` unverified custom item. */
  boe: 1 | 0 | -1;
  matCost: number;
  salePrice: number;
  /** Expected forfeited deposit in copper; `UNKNOWN` for an equippable without a vendor sell price. */
  deposit: number;
  netProfit: number;
  marginX10: number;
  demand: DemandConfidence | null;
  soldDayX10: number;
  dosX10: number;
  sellHour: number;
  sellPctX10: number;
  /** Fewest crafts the AH supply of any bought reagent allows; `UNKNOWN` when none is bought on the AH. */
  depthCap: number;
  reagents: CraftReagent[];
}

const NO_EVAL: CraftEvalRow = [UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, []];

/** The tables a `CraftsPayload` carries for its indices; the lookup options of the Profession / Spec / Source filters. */
export type CraftsMeta = Pick<CraftsPayload, "professions" | "specs" | "sources">;
export const NO_CRAFTS_META: CraftsMeta = { professions: [], specs: [], sources: [] };

/**
 * Joins the payload with the catalog (names, icons, quality) by item id — an item the catalog does not carry
 * joins as `null` (rendered `Item #<id>`), never a crash. Inputs are never mutated.
 */
export function buildCraftRows(payload: CraftsPayload, catalog: readonly CatalogItem[]): CraftRow[] {
  const byId = new Map<number, CatalogItem>();
  for (const item of catalog) if (!byId.has(item.item_id)) byId.set(item.item_id, item);
  const meta = payload as CraftsMeta;
  const matSources = payload.mat_sources ?? CRAFT_MAT_SOURCES;
  const table = <T>(values: readonly T[] | undefined, idx: number): T | undefined => (idx >= 0 && values ? values[idx] : undefined);
  return payload.recipes.map((recipe, index) => {
    const [spellId, outputItemId, outputQty, profIdx, req, y, g, gr, catIdx, quality, itemLevel, pairs, patternId, sourceMask, specIdx, boeRaw] = recipe;
    const ev: CraftEvalRow = payload.eval[index] ?? NO_EVAL;
    const out = byId.get(outputItemId);
    const reagents = pairs.map(([itemId, qty], i): CraftReagent => {
      const priced = ev[12].find(([reagentIdx]) => reagentIdx === i);
      const source = priced ? table(matSources, priced[2]) : undefined;
      return { itemId, qty, unitPrice: priced ? priced[1] : UNKNOWN, source: source ?? null, name: byId.get(itemId)?.name ?? null, icon: byId.get(itemId)?.icon ?? null };
    });
    return {
      index,
      spellId,
      outputItemId,
      outputQty,
      name: out?.name ?? null,
      quality: out?.quality ?? (CRAFT_QUALITIES[quality] ?? null),
      icon: out?.icon ?? null,
      profession: table(meta.professions, profIdx) ?? "",
      req,
      yellow: y,
      green: g,
      gray: gr,
      category: table(payload.categories, catIdx) ?? "",
      itemLevel,
      patternId,
      sources: patternSources(sourceMask, patternId, meta.sources),
      spec: table(meta.specs, specIdx) ?? "",
      boe: boeRaw === 0 ? 0 : boeRaw === UNKNOWN ? UNKNOWN : 1,
      matCost: ev[1],
      salePrice: ev[2],
      deposit: ev[3],
      netProfit: ev[4],
      marginX10: ev[5],
      demand: DEMAND_BY_IDX[ev[6]] ?? null,
      soldDayX10: ev[7],
      dosX10: ev[8],
      sellHour: ev[9],
      sellPctX10: ev[10],
      depthCap: ev[11],
      reagents,
    };
  });
}

export const craftName = (row: Pick<CraftRow, "outputItemId" | "name">): string => itemDisplayName({ item_id: row.outputItemId, name: row.name });
const known = (value: number): number | null => (value === UNKNOWN ? null : value);

/** The sale as the exporter counts it: `floor(sale × 0.95)` per unit, times the output quantity. */
export function grossSale(row: CraftRow): number {
  return row.salePrice > 0 ? netSale(row) : UNKNOWN;
}
/** The 5 % AH cut on the gross sale (the part the house keeps). */
export function ahCut(row: CraftRow): number {
  return row.salePrice > 0 ? row.salePrice * row.outputQty - grossSale(row) : UNKNOWN;
}
export const netProfit = (row: CraftRow): number | null => (row.matCost !== UNKNOWN && row.salePrice > 0 ? row.netProfit : null);
export const marginPct = (row: CraftRow): number | null => (row.matCost > 0 && row.salePrice > 0 ? row.marginX10 / 10 : null);
export const soldPerDay = (row: CraftRow): number | null => (row.soldDayX10 === UNKNOWN ? null : row.soldDayX10 / 10);
export const dosDays = (row: CraftRow): number | null => (row.dosX10 === UNKNOWN ? null : row.dosX10 / 10);
export const sellHour = (row: CraftRow): number | null => known(row.sellHour);
export const sellPct = (row: CraftRow): number | null => (row.sellHour !== UNKNOWN && row.sellPctX10 !== UNKNOWN ? row.sellPctX10 / 10 : null);
export const depthCap = (row: CraftRow): number | null => known(row.depthCap);
/** A reagent's line cost (`qty × unit`), `UNKNOWN` when the recipe did not price. */
export const reagentCost = (reagent: CraftReagent): number => (reagent.unitPrice === UNKNOWN ? UNKNOWN : reagent.qty * reagent.unitPrice);

/** Proven demand: MED or HIGH confidence with at least one confident sale — the alert rules' own proof. */
export function hasProvenDemand(row: CraftRow): boolean {
  return row.demand !== null && DEMAND_RANK[row.demand] >= DEMAND_RANK.MED && row.soldDayX10 > 0;
}

/** Whether the recipe crafts `itemId` (its output) or uses it as a reagent. */
export function craftItemRole(row: CraftRow, itemId: number): "output" | "reagent" | null {
  if (row.outputItemId === itemId) return "output";
  return row.reagents.some((reagent) => reagent.itemId === itemId) ? "reagent" : null;
}

/** Every recipe that crafts `itemId`, best net first (unknown last), and every recipe that uses it as a reagent. */
export function craftsForItem(payload: CraftsPayload, catalog: readonly CatalogItem[], itemId: number): { crafted: CraftRow[]; usedIn: CraftRow[] } {
  const rows = buildCraftRows(payload, catalog).filter((row) => craftItemRole(row, itemId) !== null);
  const byNet = (a: CraftRow, b: CraftRow): number => {
    const an = netProfit(a);
    const bn = netProfit(b);
    if (an === null && bn === null) return 0;
    if (an === null) return 1;
    if (bn === null) return -1;
    return bn - an || a.index - b.index;
  };
  return {
    crafted: rows.filter((row) => row.outputItemId === itemId).sort(byNet),
    usedIn: rows.filter((row) => row.outputItemId !== itemId).sort((a, b) => a.index - b.index),
  };
}

/**
 * The difficulty colour of a recipe at a given skill: orange up to `yellow`, yellow up to `green`, green up to
 * `gray`, gray beyond; null below `req` (not craftable yet) or without the bands.
 */
export const skillBand = skillColor;

export const craftSourceLabel = (source: string): string => SOURCE_LABEL[source] ?? source.charAt(0).toUpperCase() + source.slice(1);

// ---------------------------------------------------------------------------
// The query
// ---------------------------------------------------------------------------

export type CraftDemandGate = "high" | "med+" | "all";
export const CRAFT_DEMAND_GATES: readonly CraftDemandGate[] = ["high", "med+", "all"];
export type CraftSortKey =
  | "name"
  | "profession"
  | "skill"
  | "mat_cost"
  | "sale_price"
  | "net_profit"
  | "margin_pct"
  | "demand"
  | "sold_day"
  | "dos"
  | "depth"
  | "sell_hour"
  | "spec"
  | "source"
  | "reagents";
export const CRAFT_SORT_KEYS: readonly CraftSortKey[] = ["name", "profession", "skill", "mat_cost", "sale_price", "net_profit", "margin_pct", "demand", "sold_day", "dos", "depth", "sell_hour", "spec", "source", "reagents"];
/** The direction a column sorts in when first picked. */
export const DEFAULT_CRAFT_SORT_DIR: Record<CraftSortKey, SortDir> = {
  name: "asc",
  profession: "asc",
  skill: "asc",
  mat_cost: "asc",
  sale_price: "asc",
  net_profit: "desc",
  margin_pct: "desc",
  demand: "desc",
  sold_day: "desc",
  dos: "asc",
  depth: "desc",
  sell_hour: "desc",
  spec: "asc",
  source: "asc",
  reagents: "desc",
};

export interface CraftsQuery {
  /** Output item name, item ID, or any reagent name / ID — the search box, shared with the Craft column's funnel. */
  search: string;
  profession: string | null;
  /** The skill interval on `req`: `250`–`300` for a 300/300 crafter. */
  skillMin: number | null;
  skillMax: number | null;
  /** The demand bar: `med+` is the honest default (proven demand); `all` includes the illiquid and unpriced. */
  demand: CraftDemandGate;
  /** Only `net_profit > 0`; off shows break-even and loss-making crafts too. */
  profitableOnly: boolean;
  /** Show BoP outputs (hidden by default: they never sell on the AH). */
  showBop: boolean;
  spec: string | null;
  source: string | null;
  /** `?item=<id>`: the recipes that craft or use that item (the Item Detail badge). */
  item: number | null;
  sortBy: CraftSortKey;
  sortDir: SortDir;
  /** The per-column header filters that ride the URL (money / number / percent / timing). */
  columns: FilterState;
}

export const DEFAULT_CRAFTS_QUERY: CraftsQuery = {
  search: "",
  profession: null,
  skillMin: null,
  skillMax: null,
  demand: "med+",
  profitableOnly: true,
  showBop: false,
  spec: null,
  source: null,
  item: null,
  sortBy: "net_profit",
  sortDir: "desc",
  columns: {},
};

/** `query` with every filter back to its default; the sort stays. */
export function resetCraftsFilters(query: CraftsQuery): CraftsQuery {
  return { ...DEFAULT_CRAFTS_QUERY, sortBy: query.sortBy, sortDir: query.sortDir };
}

/** The honest view, opened up for an item focus that nothing passes: illiquid, unprofitable and BoP included. */
export function openCraftsGates(query: CraftsQuery): CraftsQuery {
  return { ...query, demand: "all", profitableOnly: false, showBop: true };
}

// ---------------------------------------------------------------------------
// The columns
// ---------------------------------------------------------------------------

const text = <T>(key: string, label: string, value: (row: T) => string | null, placeholder?: string): ColumnFilter<T> => ({ key, label, type: "text", value, placeholder });
const money = <T>(key: string, label: string, value: (row: T) => number | null): ColumnFilter<T> => ({ key, label, type: "money", value });
const pct = <T>(key: string, label: string, value: (row: T) => number | null): ColumnFilter<T> => ({ key, label, type: "pct", value });
const count = <T>(key: string, label: string, value: (row: T) => number | null, integer = false, nonNegative = false): ColumnFilter<T> => ({ key, label, type: "number", integer, nonNegative, value });
const of = <T>(value: (row: T) => number | string | null, desc = false) => ({ value, desc });

/** Filter keys that live on the query itself and have a top-level control; the rest ride `query.columns`. */
export const SHARED_CRAFT_FILTERS: readonly string[] = ["search", "profession", "skill", "spec", "source"];

/** The board's columns; the Profession / Specialization / Pattern source filters offer `meta`'s lookup tables (Specialization omits its filter when `meta.specs` is empty). */
export function craftsColumns(meta: CraftsMeta): readonly Column<CraftRow, CraftSortKey>[] {
  const options = (values: readonly string[]) => values.map((value) => ({ value, label: craftSourceLabel(value) }));
  return [
    {
      key: "name",
      label: "Craft",
      primary: true,
      hint: "The recipe's output item. Click to sort; the funnel narrows by name or ID — the same text as the search box, which also matches reagents.",
      sort: of(craftName),
      filters: [text("search", "Craft", (row) => `${craftName(row)} #${row.outputItemId}`, "Search by name or ID")],
    },
    {
      key: "profession",
      label: "Profession",
      hint: "The crafting profession of the recipe.",
      sort: of((row) => row.profession || null),
      filters: [{ key: "profession", label: "Profession", type: "select", options: meta.professions.map((value) => ({ value, label: value })), value: (row) => row.profession || null }],
    },
    {
      key: "skill",
      label: "Skill",
      hint: "The required profession skill (orange). The yellow, green and gray bands are in the tooltip and the expanded row.",
      sort: of((row) => known(row.req)),
      filters: [count("skill", "Skill", (row) => known(row.req), true, true)],
    },
    { key: "mat_cost", label: "Mat Cost", hint: "Total reagent cost — per reagent, the cheapest of the AH going price, a known vendor price (base, no reputation discount), or an in-profession sub-craft.", numeric: true, sort: of((row) => known(row.matCost)), filters: [money("mat_cost", "Mat Cost", (row) => known(row.matCost))] },
    { key: "sale_price", label: "Sale Price", hint: "The conservative sale price: the lower of the going price and the 7-day median, per unit.", numeric: true, sort: of((row) => (row.salePrice > 0 ? row.salePrice : null)), filters: [money("sale_price", "Sale Price", (row) => (row.salePrice > 0 ? row.salePrice : null))] },
    { key: "net_profit", label: "Net Profit", hint: "Sale price × quantity, net of the 5% AH cut, minus reagent cost and the expected deposit on gear.", numeric: true, sort: of(netProfit, true), filters: [money("profit", "Net Profit", netProfit)] },
    { key: "margin_pct", label: "Margin", hint: "Net profit as a share of the reagent cost.", numeric: true, sort: of(marginPct, true), filters: [pct("margin", "Margin", marginPct)] },
    { key: "demand", label: "Demand", hint: "Confidence in the output's price, from real sales: HIGH, MED, or LOW. The bar above narrows by it.", numeric: true, sort: of((row) => (row.demand ? DEMAND_RANK[row.demand] : null), true) },
    { key: "sold_day", label: "Sold/day", hint: "Sales per day at the low price; — without confident sales.", numeric: true, sort: of(soldPerDay, true), filters: [count("sold", "Sold/day", soldPerDay)] },
    { key: "dos", label: "DoS", hint: "Days of supply: how long the output's current stock lasts at the recent sales rate.", numeric: true, sort: of(dosDays), filters: [count("dos", "DoS", dosDays)] },
    { key: "depth", label: "Depth Cap", hint: "Fewest crafts the AH-listed supply of any bought reagent allows; — when nothing is bought off the AH.", numeric: true, sort: of(depthCap, true), filters: [count("depth", "Depth Cap", depthCap, true)] },
    {
      key: "sell_hour",
      label: "Best Sell",
      hint: "The collector's best 3-hour selling window for the output, with its typical premium vs the 7-day median.",
      numeric: true,
      sort: of(sellPct, true),
      filters: [{ key: "sell", label: "Best Sell", type: "timing", hour: sellHour, pct: sellPct }],
    },
    {
      key: "spec",
      label: "Spec",
      hint: "The specialization the recipe needs, if any.",
      sort: of((row) => row.spec || null),
      filters: meta.specs.length > 0 ? [{ key: "spec", label: "Specialization", type: "select", options: meta.specs.map((value) => ({ value, label: value })), value: (row) => row.spec || null }] : undefined,
    },
    { key: "source", label: "Source", hint: "Where the pattern comes from: a vendor, a drop, a quest, the trainer, faction favor, crafted, or fishing. A pattern can have several — the filter keeps any that include the pick.", sort: of((row) => row.sources.join(", ") || null), filters: [{ key: "source", label: "Pattern source", type: "select", options: options(meta.sources), value: (row) => row.sources[0] ?? null }] },
    { key: "reagents", label: "Reagents", hint: "Each reagent's quantity × unit price, tagged AH, Vendor, or Self-craft. Hover for the full breakdown, or expand the row.", numeric: true, sort: of((row) => row.reagents.length, true) },
  ];
}

/** The header filters that ride the URL (`query.columns`): every encoded filter without a top-level control. */
export const CRAFTS_FILTERS: readonly EncodedFilter<CraftRow>[] = allFilters(craftsColumns(NO_CRAFTS_META))
  .filter(isEncoded)
  .filter((filter): filter is EncodedFilter<CraftRow> => !SHARED_CRAFT_FILTERS.includes(filter.key));

/**
 * The filter values of the column headers: the URL-backed ones plus the shared controls (the search box, the
 * Profession / Specialization / Source selectors, the skill interval), in the shape the funnels and chips read.
 */
export function craftFilterState(query: CraftsQuery): FilterState {
  const range = query.skillMin !== null || query.skillMax !== null ? { min: query.skillMin, max: query.skillMax } : undefined;
  return {
    ...query.columns,
    search: query.search.trim() ? query.search : undefined,
    profession: query.profession ? [query.profession] : undefined,
    skill: range,
    spec: query.spec ? [query.spec] : undefined,
    source: query.source ? [query.source] : undefined,
  };
}

/**
 * `query` with one header filter changed: the shared keys edit their own control (a select's checkboxes act
 * as a radio: the single pick replaces the current one), the rest land in `query.columns`. Both `profession`
 * and `spec` edits drop any specialization the active profession does not have (`specsOf` names each
 * profession's; with every profession shown, or without `specsOf`, any specialization stays a meaningful filter).
 */
export function setCraftFilter(query: CraftsQuery, key: string, value: FilterValue | undefined, specsOf?: (profession: string) => readonly string[]): CraftsQuery {
  const replace = (current: string | null, picked: FilterValue | undefined): string | null => {
    const list: readonly string[] = Array.isArray(picked) ? picked : [];
    return list.find((v) => v !== current) ?? list[0] ?? null;
  };
  const wholeSkill = (bound: number | null): number | null => (bound !== null && Number.isSafeInteger(bound) && bound >= 0 ? (bound === 0 ? 0 : bound) : null);
  switch (key) {
    case "search":
      return { ...query, search: typeof value === "string" ? value : "" };
    case "profession": {
      const profession = replace(query.profession, value);
      return { ...query, profession, spec: scopedSpec(query.spec, profession, specsOf) };
    }
    case "spec":
      return { ...query, spec: scopedSpec(replace(query.spec, value), query.profession, specsOf) };
    case "source":
      return { ...query, source: replace(query.source, value) };
    case "skill": {
      const bounds = (value ?? { min: null, max: null }) as { min: number | null; max: number | null };
      return { ...query, skillMin: wholeSkill(bounds.min), skillMax: wholeSkill(bounds.max) };
    }
    default:
      return { ...query, columns: value === undefined ? withoutFilter(query.columns, key) : { ...query.columns, [key]: value } };
  }
}

/** The chips above the table: every active header filter (shared ones included). */
export function craftChips(query: CraftsQuery, meta: CraftsMeta) {
  return activeChips(craftsColumns(meta), craftFilterState(query));
}

// ---------------------------------------------------------------------------
// Filtering and sorting
// ---------------------------------------------------------------------------

/**
 * `rows` that pass the query: the honest gates (BoP, proven demand, profitable only), the item focus, the
 * search (output name, item ID, or any reagent name / ID), then every column filter.
 */
export function filterCrafts(rows: readonly CraftRow[], query: CraftsQuery, meta: CraftsMeta, nowUtcHour = new Date().getUTCHours()): CraftRow[] {
  const raw = query.search.trim().toLowerCase();
  const digits = raw.startsWith("#") ? raw.slice(1) : raw;
  const numeric = digits.length > 0 && /^\d+$/.test(digits) ? digits : null;
  const gated = rows.filter((row) => {
    if (!query.showBop && row.boe === 0) return false;
    if (query.demand !== "all") {
      if (!(row.salePrice > 0)) return false; // untraded: no AH price to sell at
      if (!hasProvenDemand(row)) return false;
      if (query.demand === "high" && row.demand !== "HIGH") return false;
    }
    const net = netProfit(row);
    if (query.profitableOnly && (net === null || net <= 0)) return false;
    if (query.item !== null && craftItemRole(row, query.item) === null) return false;
    if (query.spec && row.spec !== query.spec) return false;
    // A pattern can have several sources; the select engine matches one value, so the pick is applied here.
    if (query.source !== null && !row.sources.includes(query.source)) return false;
    if (raw.length > 0) {
      const name = craftName(row).toLowerCase().includes(raw);
      const id = numeric !== null && String(row.outputItemId).startsWith(numeric);
      const reagent = row.reagents.some((r) => (r.name ?? "").toLowerCase().includes(raw) || (numeric !== null && String(r.itemId).startsWith(numeric)));
      if (!name && !id && !reagent) return false;
    }
    return true;
  });
  return filterRows(gated, craftsColumns(meta), { ...craftFilterState(query), search: undefined, spec: undefined, source: undefined }, { nowUtcHour });
}

/** `rows` sorted by a column (null last, ties keep the exporter's order) — the same array without a sort. */
export function sortCrafts(rows: readonly CraftRow[], meta: CraftsMeta, sort: SortState | null): CraftRow[] {
  return sortRows(rows, craftsColumns(meta), sort);
}

// ---------------------------------------------------------------------------
// CSV export and the single-craft shopping list
// ---------------------------------------------------------------------------

const csvKnown = (value: number): number | null => (value === UNKNOWN ? null : value);
const csvRound1 = (value: number | null): number | null => (value === null ? null : Math.round(value * 10) / 10);
const csvName = (item: { itemId: number; name: string | null }): string => item.name ?? `Item #${item.itemId}`;
const reagentSourceLabel = (reagent: CraftReagent): string => (reagent.source ? CRAFT_MAT_SOURCE_LABEL[reagent.source] : "unpriced");

/** Every table column plus the ids and skill bands a spreadsheet wants; money in whole copper. */
export const CRAFT_CSV_HEADER: readonly string[] = [
  "Spell ID", "Item ID", "Craft", "Profession", "Skill Req", "Yellow", "Green", "Gray", "Specialization", "Pattern Sources", "Pattern ID", "Binding",
  "Output Qty", "Mat Cost (copper)", "Sale Price (copper)", "Deposit (copper)", "Net Profit (copper)", "Margin %", "Demand", "Sold/day", "DoS", "Depth Cap",
  "Best Sell Hour (UTC)", "Best Sell % vs 7d", "Reagents",
];

/** One CSV row per recipe under `CRAFT_CSV_HEADER`: an unknown figure is an empty cell (an unknown deposit on a priced craft says so, as the board's `Deposit ?` does). */
export function craftCsvRows(rows: readonly CraftRow[]): CsvCell[][] {
  return rows.map(
    (row): CsvCell[] => [
      row.spellId === UNKNOWN ? null : row.spellId,
      row.outputItemId || null,
      craftName(row),
      row.profession,
      csvKnown(row.req),
      csvKnown(row.yellow),
      csvKnown(row.green),
      csvKnown(row.gray),
      row.spec || null,
      row.sources.join(", ") || null,
      row.patternId > 0 ? row.patternId : null,
      row.boe === 1 ? "BoE" : row.boe === 0 ? "BoP" : "Unverified",
      row.outputQty,
      csvKnown(row.matCost),
      row.salePrice > 0 ? row.salePrice : null,
      netProfit(row) === null ? null : row.deposit === UNKNOWN ? "unknown" : row.deposit,
      netProfit(row),
      marginPct(row),
      row.demand,
      soldPerDay(row),
      dosDays(row),
      depthCap(row),
      sellHour(row),
      csvRound1(sellPct(row)),
      row.reagents.map((reagent) => `${reagent.qty} × ${csvName(reagent)} (${reagentSourceLabel(reagent)})`).join(", "),
    ],
  );
}

/** One line per reagent of a single craft — its shopping list, copy-ready (per craft). */
export function craftShoppingListText(row: CraftRow): string {
  const title = `${craftName(row)} — ${row.profession || "recipe"}${row.matCost === UNKNOWN ? "" : ` · ${formatMoney(row.matCost)} of reagents a craft`}`;
  if (row.reagents.length === 0) return `${title}\nNo reagents listed.`;
  return [title, ...row.reagents.map((reagent) => `${reagent.qty} × ${csvName(reagent)} — ${reagentSourceLabel(reagent)}`)].join("\n");
}

/** One exact-name search per reagent bought off the AH — Auctionator's shopping-list import shape. */
export function craftAuctionatorLines(row: CraftRow): string {
  return row.reagents
    .filter((reagent) => reagent.source === "ah")
    .map((reagent) => `"${csvName(reagent).replace(/"/g, "")}"`)
    .join("\n");
}

export const CRAFT_REAGENT_CSV_HEADER: readonly string[] = ["Item ID", "Reagent", "Qty", "Unit price (copper)", "Cost (copper)", "Source"];

/** The reagents of one craft as CSV rows under `CRAFT_REAGENT_CSV_HEADER`. */
export function craftReagentCsvRows(row: CraftRow): CsvCell[][] {
  return row.reagents.map((reagent): CsvCell[] => [
    reagent.itemId,
    csvName(reagent),
    reagent.qty,
    csvKnown(reagent.unitPrice),
    reagent.unitPrice === UNKNOWN ? null : reagent.qty * reagent.unitPrice,
    reagent.source ? CRAFT_MAT_SOURCE_LABEL[reagent.source] : null,
  ]);
}
