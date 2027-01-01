/**
 * Shareable URL state: the Market's search, filters, per-column filters, sort, starred / preset view and page,
 * the Item Detail chart range, the Deals tab, the whole `/crafts` board view, and the `/leveling` planner's query
 * all live in `location.search`, so a copied URL reopens the same view. Defaults are omitted (the bare `/` is the
 * default Market) and anything invalid or unknown falls back to its default instead of failing.
 */
import {
  CATALOG_QUALITIES,
  DEFAULT_CATALOG_QUERY,
  DEFAULT_SORT_DIR,
  DEMAND_CONFIDENCES,
  MARKET_FILTERS,
  SORT_LABELS,
  applyPreset,
  isCatalogPreset,
  parseDemandSet,
  presetById,
  demandGate,
  type CatalogKindFilter,
  type CatalogQuery,
  type CatalogSortKey,
  type ChartRange,
  type SortDir,
} from "./market";
import { filterParamKeys, parseFilterState, writeFilterState } from "./columnFilters";
import { CRAFTS_FILTERS, CRAFT_DEMAND_GATES, CRAFT_SORT_KEYS, DEFAULT_CRAFTS_QUERY, DEFAULT_CRAFT_SORT_DIR } from "./crafts";
import type { CraftsMeta, CraftsQuery } from "./crafts";
import { DEFAULT_LEVELING_QUERY, LEVELING_MODES, clampSkillPoint, type LevelingQuery } from "./leveling";

const KINDS: readonly CatalogKindFilter[] = ["all", "commodities", "equipment", "other"];
const QUALITIES: ReadonlySet<string> = new Set(CATALOG_QUALITIES);
const RANGES: readonly ChartRange[] = ["24h", "3d", "7d"];
const DIRECTIONS: readonly SortDir[] = ["asc", "desc"];
const MARKET_KEYS = new Set(["q", "kind", "demand", "quality", "random", "starred", "preset", "sort", "dir", "page", ...MARKET_FILTERS.flatMap(filterParamKeys)]);

export const DEALS_TABS = ["buy_resell", "disenchant", "crafts"] as const;
export type DealsTab = (typeof DEALS_TABS)[number];
export const DEFAULT_DEALS_TAB: DealsTab = "buy_resell";

/** The Market page's whole shareable state: the query plus the page. */
export interface MarketUrlState {
  query: CatalogQuery;
  page: number;
}

function one<T extends string>(params: URLSearchParams, key: string, allowed: readonly T[], fallback: T): T {
  const value = params.get(key);
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/**
 * The Market state encoded in a query string, or null when it carries no Market key at all (the bare `/`),
 * so the page can fall back to its session-remembered state. An active preset re-applies its own demand
 * gate and ranking, which the URL therefore leaves out.
 */
export function parseMarketQuery(search: string): MarketUrlState | null {
  const params = new URLSearchParams(search);
  if (![...params.keys()].some((key) => MARKET_KEYS.has(key))) return null;
  const sortBy = one(params, "sort", Object.keys(SORT_LABELS) as CatalogSortKey[], DEFAULT_CATALOG_QUERY.sortBy);
  const rawQuality = params.get("quality")?.toUpperCase();
  const rawPage = Number(params.get("page"));
  const query: CatalogQuery = {
    search: params.get("q") ?? "",
    kind: one(params, "kind", KINDS, "all"),
    demand: parseDemandSet(params.get("demand")),
    quality: rawQuality && QUALITIES.has(rawQuality) ? rawQuality : "all",
    hideRandomSuffix: params.get("random") !== "0", // hiding random-suffix greens is the default
    sortBy,
    sortDir: one(params, "dir", DIRECTIONS, DEFAULT_SORT_DIR[sortBy]),
    starred: params.get("starred") === "1",
    preset: null,
    columns: parseFilterState(params, MARKET_FILTERS),
  };
  const preset = params.get("preset");
  return { query: applyPreset(query, isCatalogPreset(preset) ? preset : null), page: Number.isSafeInteger(rawPage) && rawPage > 1 ? rawPage : 1 };
}

/** The canonical `?…` for a Market state (empty string for the default view); `parseMarketQuery` reads it back. */
export function marketSearch({ query, page }: MarketUrlState): string {
  const params = new URLSearchParams();
  const preset = presetById(query.preset);
  const presetDir = preset ? DEFAULT_SORT_DIR[preset.sortKey] : null;
  if (query.search) params.set("q", query.search);
  if (query.kind !== "all") params.set("kind", query.kind);
  // A named demand gate keeps its short form (and is left out when it is the preset's own); any other
  // checkbox combination is written as a comma-joined list in rank order, so the URL is canonical whatever
  // the checkbox order.
  const gate = demandGate(query.demand);
  if (gate === null) params.set("demand", DEMAND_CONFIDENCES.filter((c) => query.demand.includes(c)).join(","));
  else if (gate !== "all" && gate !== preset?.demand) params.set("demand", gate);
  if (query.quality !== "all") params.set("quality", query.quality);
  if (!query.hideRandomSuffix) params.set("random", "0");
  if (query.starred) params.set("starred", "1");
  if (query.preset) params.set("preset", query.preset);
  if (query.sortBy !== DEFAULT_CATALOG_QUERY.sortBy && query.sortBy !== preset?.sortKey) params.set("sort", query.sortBy);
  if (query.sortDir !== DEFAULT_SORT_DIR[query.sortBy] && query.sortDir !== presetDir) params.set("dir", query.sortDir);
  writeFilterState(params, MARKET_FILTERS, query.columns);
  if (page > 1) params.set("page", String(page));
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** `search` with `key` set to `value`, or removed when `value` is null; other parameters are kept. */
export function withParam(search: string, key: string, value: string | null): string {
  const params = new URLSearchParams(search);
  if (value === null) params.delete(key);
  else params.set(key, value);
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** The Item Detail chart range in the URL (`?range=24h`); the default `7d` when absent or invalid. */
export function parseChartRange(search: string): ChartRange {
  return one(new URLSearchParams(search), "range", RANGES, "7d");
}

/** `path` with `?range=` updated (`7d` is the default and omitted); other parameters are kept. */
export function chartRangePath(path: string, search: string, range: ChartRange): string {
  return `${path || "/"}${withParam(search, "range", range === "7d" ? null : range)}`;
}

/** `/deals` or `/deals?tab=<tab>`; the default tab needs no parameter. */
export function dealsPath(tab: DealsTab): string {
  return tab === DEFAULT_DEALS_TAB ? "/deals" : `/deals?tab=${encodeURIComponent(tab)}`;
}

/** The Deals tab in the URL; the default when absent or unknown. */
export function parseDealsTab(search: string): DealsTab {
  return one(new URLSearchParams(search), "tab", DEALS_TABS, DEFAULT_DEALS_TAB);
}

const CRAFTS_KEYS = new Set(["q", "prof", "skill_min", "skill_max", "demand", "profit", "bop", "spec", "src", "item", "sort", "dir", ...CRAFTS_FILTERS.flatMap(filterParamKeys)]);

const wholeNumber = (raw: string | null): number | null => (raw !== null && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null);
const positive = (raw: string | null): number | null => {
  const value = wholeNumber(raw);
  return value !== null && value > 0 ? value : null;
};

/** `spec` when it is one of `profession`'s specializations; any profession (null) keeps any, and so does a caller without `specsOf`. */
const scopedSpec = (spec: string | null, profession: string | null, specsOf: ((profession: string) => readonly string[]) | undefined): string | null =>
  spec === null || profession === null || specsOf === undefined || specsOf(profession).includes(spec) ? spec : null;

/**
 * The `/crafts` board's state encoded in a query string, or null when it carries no crafts key at all (the bare
 * `/crafts`), so the page can fall back to its defaults. `meta` is the payload's own lookup tables: a profession,
 * specialization, or source the payload does not list is ignored like any other junk value; with `specsOf` (each
 * profession's specializations), a `spec=` the picked `prof=` does not have is dropped the same way.
 */
export function parseCraftsQuery(search: string, meta: CraftsMeta, specsOf?: (profession: string) => readonly string[]): CraftsQuery | null {
  const params = new URLSearchParams(search);
  if (![...params.keys()].some((key) => CRAFTS_KEYS.has(key))) return null;
  const picked = (raw: string | null, allowed: readonly string[]): string | null => (raw !== null && allowed.includes(raw) ? raw : null);
  const sortBy = one(params, "sort", CRAFT_SORT_KEYS, DEFAULT_CRAFTS_QUERY.sortBy);
  const profession = picked(params.get("prof"), meta.professions);
  return {
    search: params.get("q") ?? "",
    profession,
    skillMin: wholeNumber(params.get("skill_min")),
    skillMax: wholeNumber(params.get("skill_max")),
    demand: one(params, "demand", CRAFT_DEMAND_GATES, DEFAULT_CRAFTS_QUERY.demand),
    profitableOnly: params.get("profit") !== "0", // only switching it off is written
    showBop: params.get("bop") === "1",
    spec: scopedSpec(picked(params.get("spec"), meta.specs), profession, specsOf),
    source: picked(params.get("src"), meta.sources),
    item: positive(params.get("item")),
    sortBy,
    sortDir: one(params, "dir", DIRECTIONS, DEFAULT_CRAFT_SORT_DIR[sortBy]),
    columns: parseFilterState(params, CRAFTS_FILTERS),
  };
}

/** The canonical `?…` for a `/crafts` state (empty string for the default view); `parseCraftsQuery` reads it back. */
export function craftsSearch(query: CraftsQuery): string {
  const params = new URLSearchParams();
  if (query.search) params.set("q", query.search);
  if (query.profession) params.set("prof", query.profession);
  if (query.skillMin !== null) params.set("skill_min", String(query.skillMin));
  if (query.skillMax !== null) params.set("skill_max", String(query.skillMax));
  if (query.demand !== DEFAULT_CRAFTS_QUERY.demand) params.set("demand", query.demand);
  if (!query.profitableOnly) params.set("profit", "0");
  if (query.showBop) params.set("bop", "1");
  if (query.spec) params.set("spec", query.spec);
  if (query.source) params.set("src", query.source);
  if (query.item !== null) params.set("item", String(query.item));
  if (query.sortBy !== DEFAULT_CRAFTS_QUERY.sortBy) params.set("sort", query.sortBy);
  if (query.sortDir !== DEFAULT_CRAFT_SORT_DIR[query.sortBy]) params.set("dir", query.sortDir);
  writeFilterState(params, CRAFTS_FILTERS, query.columns);
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** `/crafts?item=<id>`: the Item Detail's Craftable badge lands on the recipes that craft or use the item. */
export function craftsItemPath(itemId: number): string {
  return `/crafts?item=${itemId}`;
}

const LEVELING_KEYS = new Set(["prof", "from", "to", "mode", "src", "spec", "nobop", "cd", "skip"]);

const uniqueList = (raw: string | null, allowed: readonly string[]): string[] =>
  raw === null ? [] : raw.split(",").filter((value, i, all) => allowed.includes(value) && all.indexOf(value) === i);

/**
 * The `/leveling` planner's query encoded in a query string, or null when it carries no leveling key at all (the
 * bare `/leveling`), so the page can fall back to its defaults. `meta` is the payload's own lookup tables: a
 * profession, specialization, or pattern source it does not list is ignored like any other junk value, and the
 * profession falls back to `defaultProfession` (what the bare URL plans); with `specsOf` (each profession's
 * specializations), a `spec=` the profession does not have is dropped the same way. Skill bounds are clamped to
 * `[1, MAX_SKILL_POINT]` without swapping; the planner runs low → high.
 */
export function parseLevelingQuery(search: string, meta: CraftsMeta, defaultProfession: string, specsOf?: (profession: string) => readonly string[]): LevelingQuery | null {
  const params = new URLSearchParams(search);
  if (![...params.keys()].some((key) => LEVELING_KEYS.has(key))) return null;
  const picked = (raw: string | null, allowed: readonly string[]): string | null => (raw !== null && allowed.includes(raw) ? raw : null);
  const skillBound = (raw: string | null, fallback: number): number => {
    const value = wholeNumber(raw);
    return value === null ? fallback : clampSkillPoint(value, fallback);
  };
  const profession = picked(params.get("prof"), meta.professions) ?? defaultProfession;
  return {
    profession,
    from: skillBound(params.get("from"), DEFAULT_LEVELING_QUERY.from),
    to: skillBound(params.get("to"), DEFAULT_LEVELING_QUERY.to),
    mode: one(params, "mode", LEVELING_MODES, DEFAULT_LEVELING_QUERY.mode),
    sources: uniqueList(params.get("src"), meta.sources),
    spec: scopedSpec(picked(params.get("spec"), meta.specs), profession, specsOf),
    excludeBop: params.get("nobop") === "1",
    includeCooldowns: params.get("cd") === "1",
    skip: [...new Set((params.get("skip") ?? "").split(",").map(wholeNumber).filter((value): value is number => value !== null))],
  };
}

/** The canonical `?…` for a `/leveling` query (empty string for the default plan); `parseLevelingQuery` reads it back. */
export function levelingSearch(query: LevelingQuery, meta: CraftsMeta, defaultProfession: string): string {
  const params = new URLSearchParams();
  if (query.profession && query.profession !== defaultProfession) params.set("prof", query.profession);
  if (query.from !== DEFAULT_LEVELING_QUERY.from) params.set("from", String(query.from));
  if (query.to !== DEFAULT_LEVELING_QUERY.to) params.set("to", String(query.to));
  if (query.mode !== DEFAULT_LEVELING_QUERY.mode) params.set("mode", query.mode);
  // The allowed pattern sources in the payload's own order, whatever the order they were ticked in.
  if (query.sources.length > 0) params.set("src", meta.sources.filter((source) => query.sources.includes(source)).join(","));
  if (query.spec) params.set("spec", query.spec);
  if (query.excludeBop) params.set("nobop", "1");
  if (query.includeCooldowns) params.set("cd", "1");
  if (query.skip.length > 0) params.set("skip", [...query.skip].sort((a, b) => a - b).join(","));
  const text = params.toString();
  return text ? `?${text}` : "";
}
