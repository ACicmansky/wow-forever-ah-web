/**
 * The read-only tools behind `POST /api/market/mcp` — a stateless Streamable-HTTP MCP server (JSON-RPC 2.0)
 * over the live `catalog`, `crafts`, and `deals` KV keys. Parsed payloads are cached per isolate for 60s (the
 * Worker's only parsed KV reads besides `ops`), scanned in place, and materialized only for the rows returned.
 * Money is integer copper; every `*_copper` field rides with a `g/s/c` string. No writes, no external calls.
 * `plan_leveling` shares its solver with the web page (`src/lib/leveling.ts`), so both answer the same way.
 */
import { InvalidKvPayload, readGzipJson } from "./kv";
import type { CatalogPayload, CraftEvalRow, CraftsPayload, DealsPayload, DemandConfidence } from "../../src/types/ah";
import { formatMoney } from "../../src/lib/money";
import { DEFAULT_ICON_BASE_URL, resolveIconUrl } from "../../src/lib/icons";
import { describeVerdict, verdictFor, verdictPct, type Verdict } from "../../src/lib/verdict";
import { DEFAULT_LEVEL_FROM, DEFAULT_LEVEL_TO, EXCLUSION_LABEL, LEVELING_MODES, MAX_SKILL_POINT, levelingRecipes, needOf, planLeveling as solveLeveling, specsForProfession, type LevelingMode, type LevelingStep, type ShoppingItem } from "../../src/lib/leveling";
import { WOW_CLASSES, parseWowClass, type WowClass } from "../../src/lib/classLeveling";

export type Json = Record<string, unknown>;
type CatalogRow = unknown[];
type Index = ReadonlyMap<string, number>;
type KV = KVNamespace;

export interface CallToolResult {
  content: { type: "text"; text: string }[];
  isError: boolean;
}

/** A `tools/call` whose arguments fail validation — the route answers JSON-RPC `-32602`. */
export class McpParamsError extends Error {}

export const PROTOCOL_VERSION = "2025-06-18";
/** What `initialize` echoes back: the 2025-06-18 semantics this server implements, plus the previous stable revision. */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [PROTOCOL_VERSION, "2025-03-26"];
export const SERVER_INFO = { name: "wow-forever-ah", version: "1.0.0" };
export const INSTRUCTIONS =
  "Live WoW Forever auction house prices, profitable crafts, and deals. Prices are integer copper " +
  "(10000 = 1 gold); every *_copper field also has a g/s/c string. Start with search_items to find an item id, " +
  "then get_item_price for its detail. top_crafts ranks recipes by net profit; plan_leveling finds the cheapest " +
  "skill-up path for a profession with its shopping list; find_deals lists the current buy-resell, disenchant, " +
  "and craft deals. Data refreshes hourly; generated_at is the snapshot time. Read-only.";

const UNKNOWN = -1; // the crafts payload's "unknown" marker: never null, never a real zero
const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 20;
const MAX_FILTER_LEN = 60;
const MAX_LIST_LEN = 32;
const MAX_SKILL = 9999;
const KV_CACHE_TTL_MS = 60_000;
const DEMAND_LEVELS = ["HIGH", "MED", "LOW"] as const satisfies readonly DemandConfidence[];
const DEMAND_GATES = ["HIGH", "MED", "ALL"] as const;
const ITEM_KINDS = ["commodity", "equipment", "other"] as const;
/** The three boards of the `deals` payload, by key. */
const DEAL_KINDS = ["buy_resell", "disenchant", "crafts"] as const;
const DEMAND_BY_IDX: readonly (DemandConfidence | undefined)[] = ["LOW", "MED", "HIGH"];
const DEMAND_RANK: Record<DemandConfidence, number> = { LOW: 1, MED: 2, HIGH: 3 };
const NO_EVAL: CraftEvalRow = [UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, []];

type ItemKind = (typeof ITEM_KINDS)[number];
type DealKind = (typeof DEAL_KINDS)[number];

// ---------------------------------------------------------------------------
// Argument validation (hand-written to match each inputSchema; no dependencies)
// ---------------------------------------------------------------------------

/**
 * Reads one tool's arguments. Each reader method returns a placeholder once a problem has been found, so a tool
 * declares its fields in one pass and `finish()` reports the first problem as the rejection message.
 */
class ArgReader {
  private problem: string | null = null;
  private readonly args: Json;

  constructor(raw: unknown, allowed: readonly string[]) {
    this.args = isRecord(raw) ? raw : {};
    if (!isRecord(raw)) this.problem = "arguments must be a JSON object";
    else {
      const extra = Object.keys(this.args).filter((key) => !allowed.includes(key));
      if (extra.length > 0) {
        this.problem = `unknown argument${extra.length > 1 ? "s" : ""} ${extra.map((key) => `"${key}"`).join(", ")}; allowed: ${allowed.join(", ")}`;
      }
    }
  }

  private reject(message: string): void {
    if (this.problem === null) this.problem = message;
  }

  string(key: string, max: number, required: true): string;
  string(key: string, max: number, required: false): string | undefined;
  string(key: string, max: number, required: boolean): string | undefined {
    const value = this.args[key];
    if (value === undefined) {
      if (required) this.reject(`${key} is required`);
      return required ? "" : undefined;
    }
    if (typeof value !== "string") this.reject(`${key} must be a string`);
    else if (value.trim().length === 0) this.reject(`${key} must not be empty`);
    else if (value.length > max) this.reject(`${key} must be at most ${max} characters`);
    else return value.trim();
    return required ? "" : undefined;
  }

  /** An optional integer in `[min, max]`: the default when absent, undefined without one. */
  int(key: string, min: number, max: number, fallback: number): number;
  int(key: string, min: number, max: number): number | undefined;
  int(key: string, min: number, max: number, fallback?: number): number | undefined {
    return this.read(key, min, max) ?? fallback;
  }

  requiredInt(key: string, min: number, max: number): number {
    if (this.args[key] === undefined) this.reject(`${key} is required`);
    return this.read(key, min, max) ?? 0;
  }

  private read(key: string, min: number, max: number): number | undefined {
    const value = this.args[key];
    if (value === undefined) return undefined; // absent: only the caller knows whether that is a problem
    if (typeof value !== "number" || !Number.isInteger(value)) this.reject(`${key} must be an integer`);
    else if (value < min || value > max) this.reject(`${key} must be between ${min} and ${max}`);
    else return value;
    return undefined;
  }

  number(key: string): number | undefined {
    const value = this.args[key];
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      this.reject(`${key} must be a finite number`);
      return undefined;
    }
    return value;
  }

  boolean(key: string, fallback: boolean): boolean {
    const value = this.args[key];
    if (value === undefined) return fallback;
    if (typeof value !== "boolean") {
      this.reject(`${key} must be a boolean`);
      return fallback;
    }
    return value;
  }

  /** An optional list of distinct strings, each 1..`maxItemLen` characters, at most 32 of them; undefined without one. */
  stringList(key: string, maxItemLen: number): string[] | undefined {
    const value = this.args[key];
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_LIST_LEN) {
      this.reject(`${key} must be an array of 1..${MAX_LIST_LEN} strings`);
      return undefined;
    }
    const out: string[] = [];
    for (const entry of value) {
      if (typeof entry !== "string" || entry.trim().length === 0 || entry.length > maxItemLen) {
        this.reject(`${key} entries must be strings of 1..${maxItemLen} characters`);
        return undefined;
      }
      if (!out.includes(entry.trim())) out.push(entry.trim());
    }
    return out;
  }

  /** An optional list of distinct integers in `[min, max]`, at most 32 of them; undefined without one. */
  intList(key: string, min: number, max: number): number[] | undefined {
    const value = this.args[key];
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_LIST_LEN) {
      this.reject(`${key} must be an array of 1..${MAX_LIST_LEN} integers`);
      return undefined;
    }
    const out: number[] = [];
    for (const entry of value) {
      if (typeof entry !== "number" || !Number.isInteger(entry) || entry < min || entry > max) {
        this.reject(`${key} entries must be integers between ${min} and ${max}`);
        return undefined;
      }
      if (!out.includes(entry)) out.push(entry);
    }
    return out;
  }

  pick<T extends string>(key: string, values: readonly T[]): T | undefined {
    const value = this.args[key];
    if (value === undefined) return undefined;
    const hit = values.find((candidate) => candidate === value);
    if (hit === undefined) this.reject(`${key} must be one of: ${values.join(", ")}`);
    return hit;
  }

  finish<A>(parsed: A): Parsed<A> {
    return this.problem === null ? { ok: true, value: parsed } : { ok: false, message: this.problem };
  }
}

// ---------------------------------------------------------------------------
// Catalog helpers
// ---------------------------------------------------------------------------

const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const isRow = (value: unknown): value is CatalogRow => Array.isArray(value);
const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const nullableNum = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const known = (value: number): number | null => (value === UNKNOWN ? null : value);
const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const fmt = (copper: number | null): string | null => (copper === null ? null : formatMoney(copper));
const round1 = (value: number | null): number | null => (value === null ? null : Math.round(value * 10) / 10);
/** `commodity` = a trade good sold in stacks (`house_id` 0), `equipment` = equippable, `other` = the rest. */
const kindOf = (houseId: unknown, equippable: unknown): ItemKind => (houseId === 0 ? "commodity" : equippable === 1 ? "equipment" : "other");

/** Column positions of a catalog payload; `at` reads a row positionally so a missing (older-payload) column is undefined, never a crash. */
const colIndex = (payload: { cols: string[] }): Index => new Map(payload.cols.map((col, i) => [col, i]));
const at = (row: CatalogRow, ix: Index, col: string): unknown => row[ix.get(col) ?? -1];

const notPublished = (key: string): CallToolResult =>
  fail(`dataset not yet published: KV key "${key}" is missing (the hourly export has not run yet)`);
const ok = (value: unknown): CallToolResult => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }], isError: false });
const fail = (message: string): CallToolResult => ({ content: [{ type: "text", text: message }], isError: true });

const kvCache = new WeakMap<KV, Map<string, { value: unknown; expiresAt: number }>>();
const hasArrays = (value: unknown, keys: readonly string[]): boolean =>
  isRecord(value) && keys.every((key) => Array.isArray(value[key]));

async function readCached<T>(kv: KV, key: string, requiredArrays: readonly string[]): Promise<T | null> {
  const now = Date.now();
  const initial = kvCache.get(kv);
  const hit = initial?.get(key);
  if (hit && hit.expiresAt > now) return hit.value as T;
  initial?.delete(key);
  const value = await readGzipJson(kv, key);
  if (value === null) return null;
  if (!hasArrays(value, requiredArrays)) throw new InvalidKvPayload(key);
  let entries = kvCache.get(kv);
  if (!entries) {
    entries = new Map();
    kvCache.set(kv, entries);
  }
  entries.set(key, { value, expiresAt: now + KV_CACHE_TTL_MS });
  return value as T;
}

const loadCatalog = (kv: KV) => readCached<CatalogPayload>(kv, "catalog", ["cols", "rows"]);
const loadCrafts = (kv: KV) =>
  readCached<CraftsPayload>(kv, "crafts", ["recipes", "eval", "professions", "specs", "categories", "mat_sources"]);
const loadDeals = (kv: KV) => readCached<DealsPayload>(kv, "deals", ["buy_resell", "disenchant", "crafts"]);

interface PriceFields {
  min_copper: number;
  min: string;
  low30_copper: number;
  low30: string;
  median_7d_copper: number | null;
  median_7d: string | null;
  /** The 24 h fresh floor: null on an older snapshot without the column, when no fresh listing qualified, or on a 0 cell. */
  fresh_low_copper: number | null;
  fresh_low: string | null;
}

/** The going price (`low30`, else `min`) with its 7-day baseline and 24 h fresh floor, in copper and `g/s/c`. */
function priceFields(row: CatalogRow, ix: Index): PriceFields {
  const min = num(at(row, ix, "min_price"));
  const low30 = num(at(row, ix, "low30"));
  const med = nullableNum(at(row, ix, "median_7d"));
  const fresh = nullableNum(at(row, ix, "fresh_low"));
  const freshLow = fresh !== null && fresh > 0 ? fresh : null;
  return {
    min_copper: min,
    min: formatMoney(min),
    low30_copper: low30,
    low30: formatMoney(low30),
    median_7d_copper: med,
    median_7d: fmt(med),
    fresh_low_copper: freshLow,
    fresh_low: fmt(freshLow),
  };
}

/** The effective going price and its verdict inputs for one catalog row. */
function verdictInputs(row: CatalogRow, ix: Index): { price: number; med: number | null; sell: number } {
  const min = num(at(row, ix, "min_price"));
  const low30 = num(at(row, ix, "low30"));
  return { price: low30 > 0 ? low30 : min > 0 ? min : 0, med: nullableNum(at(row, ix, "median_7d")), sell: num(at(row, ix, "sell_price")) };
}

/** `{ hour_utc, pct_vs_7d }` of a best 3-hour buy / sell window, or null without one. */
function timing(row: CatalogRow, ix: Index, col: "best_buy" | "best_sell"): Json | null {
  const hour = nullableNum(at(row, ix, `${col}_hour`));
  return hour === null ? null : { hour_utc: hour, pct_vs_7d: nullableNum(at(row, ix, `${col}_pct`)) };
}

/** Names, quality, and icon URLs of the given items straight from the catalog rows (an unknown id is simply absent). */
function catalogNames(
  payload: { cols: string[]; rows: unknown[][]; icon_base_url?: string },
  ids: ReadonlySet<number>,
): Map<number, { name: string | null; quality: string | null; icon_url: string | null }> {
  const ix = colIndex(payload);
  const base = payload.icon_base_url ?? DEFAULT_ICON_BASE_URL;
  const out = new Map<number, { name: string | null; quality: string | null; icon_url: string | null }>();
  for (const row of payload.rows) {
    if (!isRow(row)) continue;
    const id = at(row, ix, "item_id");
    if (typeof id !== "number" || out.has(id) || !ids.has(id)) continue;
    out.set(id, { name: text(at(row, ix, "name")), quality: text(at(row, ix, "quality")), icon_url: resolveIconUrl(text(at(row, ix, "icon")), base) });
  }
  return out;
}

/** The net profit the crafts board counts: only a priced recipe with a sale price has one; `-1` is unknown. */
function netProfitOf(ev: CraftEvalRow): number | null {
  return ev[1] !== UNKNOWN && ev[2] > 0 ? ev[4] : null;
}
/** Whether a recipe crafts `itemId` or spends it as a reagent. */
function craftRole(recipe: CraftsPayload["recipes"][number], itemId: number): "output" | "reagent" | null {
  if (recipe[1] === itemId) return "output";
  return recipe[11].some(([reagentId]) => reagentId === itemId) ? "reagent" : null;
}
/** The one table entry equal to `wanted` ignoring case and surrounding space, or undefined. */
function foldMatch(table: readonly string[], wanted: string): string | undefined {
  const needle = wanted.trim().toLowerCase();
  return table.find((entry) => typeof entry === "string" && entry.toLowerCase() === needle);
}
/**
 * Resolves an optional `spec` argument (ignoring case) against the payload's specs, scoped to `profession` when one
 * is given so every failure lists only specializations accepted for that request.
 */
function resolveSpec(
  crafts: CraftsPayload,
  wanted: string | undefined,
  profession?: string,
): { ok: true; spec: string | undefined } | { ok: false; error: CallToolResult } {
  if (wanted === undefined) return { ok: true, spec: undefined };
  if (profession === undefined) {
    const spec = foldMatch(crafts.specs, wanted);
    return spec !== undefined
      ? { ok: true, spec }
      : { ok: false, error: fail(`Unknown spec "${wanted}". Available: ${crafts.specs.join(", ") || "none"}.`) };
  }
  const own = specsForProfession(crafts, profession);
  const spec = foldMatch(own, wanted);
  if (spec !== undefined) return { ok: true, spec };
  const other = foldMatch(crafts.specs, wanted);
  const hint = own.length > 0 ? `Available: ${own.join(", ")}.` : `${profession} has none.`;
  return {
    ok: false,
    error: fail(other === undefined ? `Unknown spec "${wanted}". ${hint}` : `Spec "${other}" is not one of ${profession}'s specializations. ${hint}`),
  };
}

// ---------------------------------------------------------------------------
// search_items
// ---------------------------------------------------------------------------

interface SearchArgs {
  q: string;
  demand?: DemandConfidence;
  kind?: ItemKind;
  limit: number;
}

async function searchItems(args: SearchArgs, kv: KV): Promise<CallToolResult> {
  const payload = await loadCatalog(kv);
  if (!payload) return notPublished("catalog");
  const ix = colIndex(payload);
  const idI = ix.get("item_id") ?? -1;
  const nameI = ix.get("name") ?? -1;
  const demandI = ix.get("demand_conf") ?? -1;
  const houseI = ix.get("house_id") ?? -1;
  const equipI = ix.get("is_equippable") ?? -1;
  const soldI = ix.get("sold_low_day") ?? -1;
  const rows = payload.rows;
  const needle = args.q.toLowerCase();
  const exactId = /^\d{1,15}$/.test(needle) ? Number(needle) : null;
  // Matches by relevance: exact item id, then names starting with the query, then names containing it.
  const tiers: number[][] = [[], [], []];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!isRow(row)) continue;
    if (args.demand !== undefined && row[demandI] !== args.demand) continue;
    if (args.kind !== undefined && kindOf(row[houseI], row[equipI]) !== args.kind) continue;
    if (exactId !== null && row[idI] === exactId) {
      tiers[0]!.push(i);
      continue;
    }
    const name = row[nameI];
    if (typeof name !== "string") continue;
    const haystack = name.toLowerCase();
    if (haystack.startsWith(needle)) tiers[1]!.push(i);
    else if (haystack.includes(needle)) tiers[2]!.push(i);
  }
  // Within a tier: most traded first, then by item id, so the order never depends on the catalog's own.
  const order = (a: number, b: number): number => num(rows[b]![soldI]) - num(rows[a]![soldI]) || num(rows[a]![idI]) - num(rows[b]![idI]);
  for (const tier of tiers) tier.sort(order);
  const items: Json[] = [];
  let total = 0;
  for (const tier of tiers) {
    total += tier.length;
    for (const i of tier) {
      if (items.length >= args.limit) break;
      const row = rows[i]!;
      const { price, med, sell } = verdictInputs(row, ix);
      items.push({
        item_id: num(at(row, ix, "item_id")),
        name: text(at(row, ix, "name")),
        quality: text(at(row, ix, "quality")),
        kind: kindOf(at(row, ix, "house_id"), at(row, ix, "is_equippable")),
        demand_conf: at(row, ix, "demand_conf"),
        ...priceFields(row, ix),
        vs_7d_pct: round1(verdictPct(price, med)),
        verdict: verdictFor(price, med, sell),
        supply: num(at(row, ix, "supply")),
        sold_per_day: num(at(row, ix, "sold_low_day")),
      });
    }
  }
  return ok({ generated_at: payload.generated_at, total, items });
}

// ---------------------------------------------------------------------------
// get_item_price
// ---------------------------------------------------------------------------

/** One recipe's identity, shared by both halves of an item's craft role. */
interface RoleEntry {
  spell_id: number;
  profession: string | null;
  skill_req: number | null;
}

/** How `item_id` sits in the recipes: the spells that craft it, and (best profit first, capped at 20) the ones that spend it. */
async function craftRoles(kv: KV, catalog: CatalogPayload, itemId: number): Promise<Json | null> {
  const crafts = await loadCrafts(kv);
  if (!crafts) return null;
  const craftedBy: (RoleEntry & { net: number | null })[] = [];
  const usedIn: (RoleEntry & { output_item_id: number; net: number | null })[] = [];
  const outputIds = new Set<number>();
  crafts.recipes.forEach((recipe, i) => {
    const net = netProfitOf(crafts.eval[i] ?? NO_EVAL);
    const base = { spell_id: recipe[0], profession: crafts.professions[recipe[3]] ?? null, skill_req: known(recipe[4]) };
    if (recipe[1] === itemId) {
      craftedBy.push({ ...base, net });
      return;
    }
    if (craftRole(recipe, itemId) === "reagent") {
      usedIn.push({ ...base, output_item_id: recipe[1], net });
      outputIds.add(recipe[1]);
    }
  });
  if (craftedBy.length === 0 && usedIn.length === 0) return null;
  // Best net profit first, unknown profits last (the order of the board's own item focus).
  const byNet = (a: { net: number | null }, b: { net: number | null }): number => {
    if (a.net === null && b.net === null) return 0;
    if (a.net === null) return 1;
    if (b.net === null) return -1;
    return b.net - a.net;
  };
  const names = catalogNames(catalog, outputIds);
  return {
    crafted_by: craftedBy
      .sort(byNet)
      .map(({ net, ...entry }) => ({ ...entry, net_profit_copper: net, net_profit: fmt(net) })),
    used_in: usedIn
      .sort(byNet)
      .slice(0, 20)
      .map(({ net, ...entry }) => ({ ...entry, output_name: names.get(entry.output_item_id)?.name ?? null, net_profit_copper: net, net_profit: fmt(net) })),
    used_in_total: usedIn.length,
  };
}

async function getItemPrice(args: { item_id: number }, kv: KV): Promise<CallToolResult> {
  const payload = await loadCatalog(kv);
  if (!payload) return notPublished("catalog");
  const ix = colIndex(payload);
  const idI = ix.get("item_id") ?? -1;
  const row = payload.rows.find((candidate) => isRow(candidate) && candidate[idI] === args.item_id);
  if (!row) return fail(`Item ${args.item_id} is not in the catalog. Use search_items to find an item id.`);
  const med24 = nullableNum(at(row, ix, "median_24h"));
  const { price, med, sell } = verdictInputs(row, ix);
  const verdict: Verdict | null = verdictFor(price, med, sell);
  return ok({
    item_id: args.item_id,
    name: text(at(row, ix, "name")),
    quality: text(at(row, ix, "quality")),
    item_level: num(at(row, ix, "item_level")),
    required_level: num(at(row, ix, "required_level")),
    kind: kindOf(at(row, ix, "house_id"), at(row, ix, "is_equippable")),
    price: {
      ...priceFields(row, ix),
      median_24h_copper: med24,
      median_24h: fmt(med24),
      vendor_sell_copper: sell,
      vendor_sell: formatMoney(sell),
      vs_7d_pct: round1(verdictPct(price, med)),
    },
    verdict,
    verdict_text: verdict === null ? null : describeVerdict(verdict, price, med, sell, med24),
    demand_conf: at(row, ix, "demand_conf"),
    supply: num(at(row, ix, "supply")),
    sold_per_day: num(at(row, ix, "sold_low_day")),
    days_of_supply: nullableNum(at(row, ix, "dos")),
    relist_noise: nullableNum(at(row, ix, "relist_noise")),
    best_buy: timing(row, ix, "best_buy"),
    best_sell: timing(row, ix, "best_sell"),
    icon_url: resolveIconUrl(text(at(row, ix, "icon")), payload.icon_base_url ?? DEFAULT_ICON_BASE_URL),
    crafts: await craftRoles(kv, payload, args.item_id),
    generated_at: payload.generated_at,
  });
}

// ---------------------------------------------------------------------------
// top_crafts
// ---------------------------------------------------------------------------

interface TopCraftsArgs {
  profession?: string;
  min_skill?: number;
  max_skill?: number;
  min_demand: (typeof DEMAND_GATES)[number];
  min_net_copper?: number;
  include_bop: boolean;
  spec?: string;
  item_id?: number;
  limit: number;
}

async function topCrafts(args: TopCraftsArgs, kv: KV): Promise<CallToolResult> {
  const [crafts, catalog] = await Promise.all([loadCrafts(kv), loadCatalog(kv)]);
  if (!crafts) return notPublished("crafts");
  if (!catalog) return notPublished("catalog");
  // A pick must name a table entry (ignoring case); an unknown one is a usage error, so the options are listed back.
  const profession = args.profession === undefined ? undefined : foldMatch(crafts.professions, args.profession);
  if (args.profession !== undefined && profession === undefined) {
    return fail(`Unknown profession "${args.profession}". Available: ${crafts.professions.join(", ") || "none"}.`);
  }
  const resolvedSpec = resolveSpec(crafts, args.spec, profession);
  if (!resolvedSpec.ok) return resolvedSpec.error;
  const { spec } = resolvedSpec;
  const matches: number[] = [];
  crafts.recipes.forEach((recipe, i) => {
    const ev = crafts.eval[i] ?? NO_EVAL;
    if (args.item_id !== undefined && craftRole(recipe, args.item_id) === null) return;
    if (profession !== undefined && crafts.professions[recipe[3]] !== profession) return;
    if (spec !== undefined && crafts.specs[recipe[14]] !== spec) return;
    if (args.min_skill !== undefined || args.max_skill !== undefined) {
      const req = recipe[4];
      if (req === UNKNOWN || req < (args.min_skill ?? 0) || req > (args.max_skill ?? Infinity)) return;
    }
    if (!args.include_bop && recipe[15] === 0) return;
    if (args.min_demand !== "ALL") {
      // The honest gate: a sale price, and MED / HIGH demand backed by at least one confident sale.
      const demand = DEMAND_BY_IDX[ev[6]];
      if (!(ev[2] > 0) || !demand || DEMAND_RANK[demand] < DEMAND_RANK.MED || !(ev[7] > 0)) return;
      if (args.min_demand === "HIGH" && demand !== "HIGH") return;
    }
    const net = netProfitOf(ev);
    if (args.min_net_copper !== undefined && (net === null || net < args.min_net_copper)) return;
    matches.push(i);
  });
  // Net profit descending, unknown profits last, ties in the exporter's order.
  const nets = crafts.eval.map((ev) => netProfitOf(ev ?? NO_EVAL));
  matches.sort((a, b) => {
    const an = nets[a] ?? null;
    const bn = nets[b] ?? null;
    if (an === null && bn === null) return a - b;
    if (an === null) return 1;
    if (bn === null) return -1;
    return bn - an || a - b;
  });
  const top = matches.slice(0, args.limit);
  const ids = new Set<number>();
  for (const i of top) {
    ids.add(crafts.recipes[i]![1]);
    for (const [reagentId] of crafts.recipes[i]![11]) ids.add(reagentId);
  }
  const names = catalogNames(catalog, ids);
  const tenths = (value: number): number | null => (value === UNKNOWN ? null : value / 10);
  return ok({
    generated_at: crafts.generated_at,
    total: matches.length,
    crafts: top.map((i) => {
      const recipe = crafts.recipes[i]!;
      const ev = crafts.eval[i] ?? NO_EVAL;
      const out = names.get(recipe[1]);
      const net = netProfitOf(ev);
      return {
        ...(args.item_id === undefined ? {} : { role: craftRole(recipe, args.item_id) }),
        spell_id: recipe[0],
        output_item_id: recipe[1],
        output_qty: recipe[2],
        name: out?.name ?? null,
        quality: out?.quality ?? null,
        icon_url: out?.icon_url ?? null,
        profession: crafts.professions[recipe[3]] ?? null,
        spec: crafts.specs[recipe[14]] || null,
        category: crafts.categories[recipe[8]] || null,
        skill: { req: known(recipe[4]), yellow: known(recipe[5]), green: known(recipe[6]), gray: known(recipe[7]) },
        boe: recipe[15] === 1 ? true : recipe[15] === 0 ? false : null,
        deposit_copper: known(ev[3]),
        deposit: fmt(known(ev[3])),
        mat_cost_copper: known(ev[1]),
        mat_cost: fmt(known(ev[1])),
        sale_price_copper: known(ev[2]),
        sale_price: fmt(known(ev[2])),
        net_profit_copper: net,
        net_profit: fmt(net),
        margin_pct: ev[1] > 0 && ev[2] > 0 ? tenths(ev[5]) : null,
        sold_per_day: tenths(ev[7]),
        days_of_supply: tenths(ev[8]),
        demand_conf: DEMAND_BY_IDX[ev[6]] ?? null,
        best_sell: ev[9] === UNKNOWN ? null : { hour_utc: ev[9], pct_vs_7d: tenths(ev[10]) },
        depth_cap: known(ev[11]),
        reagents: recipe[11].map(([reagentId, qty], j) => {
          const priced = ev[12].find(([reagentIdx]) => reagentIdx === j);
          const unit = priced === undefined ? UNKNOWN : priced[1];
          return {
            item_id: reagentId,
            name: names.get(reagentId)?.name ?? null,
            qty,
            unit_price_copper: known(unit),
            unit_price: fmt(known(unit)),
            source: priced === undefined ? null : (crafts.mat_sources[priced[2]] ?? null),
          };
        }),
      };
    }),
  });
}

// ---------------------------------------------------------------------------
// plan_leveling
// ---------------------------------------------------------------------------

interface PlanLevelingArgs {
  profession: string;
  from: number;
  to: number;
  mode: LevelingMode;
  sources?: string[];
  spec?: string;
  class?: string;
  exclude_bop: boolean;
  include_cooldowns: boolean;
  exclude_item_ids?: number[];
}

const copper = (value: number): number => Math.round(value);
const pct = (chance: number): number => Math.round(chance * 1000) / 10;
const itemName = (name: string | null, id: number): string => (name && name.trim().length > 0 ? name : `Item #${id}`);

/** One step of the plan: the recipe, the skill points it gains, the expected crafts, and the money (whole copper). */
function stepJson(step: LevelingStep): Json {
  const { recipe } = step;
  return {
    from: step.from,
    to: step.to,
    spell_id: recipe.spellId === UNKNOWN ? null : recipe.spellId,
    output_item_id: recipe.outputItemId,
    output_qty: recipe.outputQty,
    name: itemName(recipe.name, recipe.outputItemId),
    icon_url: recipe.icon,
    profession: recipe.profession || null,
    spec: recipe.spec || null,
    class_tier: step.classTier,
    skill: { req: known(recipe.req), yellow: known(recipe.yellow), green: known(recipe.green), gray: known(recipe.gray) },
    colors: [...step.colors],
    skill_up_pct: { at_from: pct(step.chanceStart), at_last_point: pct(step.chanceEnd) },
    expected_crafts: round1(step.crafts),
    mat_cost_copper: copper(step.matCost),
    mat_cost: formatMoney(copper(step.matCost)),
    resale_copper: copper(step.resale),
    resale: formatMoney(copper(step.resale)),
    deposit_copper: copper(step.deposit),
    deposit: formatMoney(copper(step.deposit)),
    net_copper: copper(step.net),
    net: formatMoney(copper(step.net)),
    boe: recipe.boe === 1 ? true : recipe.boe === 0 ? false : null,
    pattern_sources: recipe.sources,
    reagents: recipe.reagents.map((reagent) => ({
      item_id: reagent.itemId,
      name: itemName(reagent.name, reagent.itemId),
      qty: reagent.qty,
      unit_price_copper: known(reagent.unitPrice),
      unit_price: fmt(known(reagent.unitPrice)),
      source: reagent.source,
    })),
  };
}

/** One shopping-list line: what to buy, rounded up from the expected quantity, at what unit price, costing what. */
function lineJson(item: ShoppingItem): Json {
  return {
    item_id: item.itemId,
    name: item.name,
    need: needOf(item.qty),
    expected_qty: round1(item.qty),
    unit_price_copper: known(item.unitPrice),
    unit_price: fmt(known(item.unitPrice)),
    cost_copper: copper(item.cost),
    cost: formatMoney(copper(item.cost)),
    source: item.source,
  };
}

async function planLeveling(args: PlanLevelingArgs, kv: KV): Promise<CallToolResult> {
  const [crafts, catalog] = await Promise.all([loadCrafts(kv), loadCatalog(kv)]);
  if (!crafts) return notPublished("crafts");
  if (!catalog) return notPublished("catalog");
  // A pick must name a table entry (ignoring case); an unknown one is a usage error, so the options are listed back.
  const profession = foldMatch(crafts.professions, args.profession);
  if (profession === undefined) return fail(`Unknown profession "${args.profession}". Available: ${crafts.professions.join(", ") || "none"}.`);
  const resolvedSpec = resolveSpec(crafts, args.spec, profession);
  if (!resolvedSpec.ok) return resolvedSpec.error;
  const { spec } = resolvedSpec;
  const wowClass: WowClass | null = args.class === undefined ? null : parseWowClass(args.class);
  if (args.class !== undefined && wowClass === null) return fail(`Unknown class "${args.class}". Available: ${WOW_CLASSES.join(", ")}.`);
  const sourceTable = crafts.sources ?? [];
  const sources: string[] = [];
  for (const wanted of args.sources ?? []) {
    const hit = foldMatch(sourceTable, wanted);
    if (hit === undefined) return fail(`Unknown pattern source "${wanted}". Available: ${sourceTable.join(", ") || "none"}.`);
    sources.push(hit);
  }
  // Names and icons of every output and reagent in one catalog pass, joined the way the boards do it.
  const ids = new Set<number>();
  for (const recipe of crafts.recipes) {
    if (recipe[1] > 0) ids.add(recipe[1]);
    for (const [reagentId] of recipe[11]) if (reagentId > 0) ids.add(reagentId);
  }
  const names = catalogNames(catalog, ids);
  const recipes = levelingRecipes(crafts, (itemId) => names.get(itemId)?.name ?? null, (itemId) => names.get(itemId)?.icon_url ?? null);
  const excludedIds = new Set(args.exclude_item_ids ?? []);
  const plan = solveLeveling(recipes, {
    profession,
    from: args.from,
    to: args.to,
    mode: args.mode,
    sources,
    spec: spec ?? null,
    excludeBop: args.exclude_bop,
    includeCooldowns: args.include_cooldowns,
    wowClass,
    skip: recipes.filter((recipe) => excludedIds.has(recipe.outputItemId)).map((recipe) => recipe.index),
  });
  return ok({
    generated_at: crafts.generated_at,
    profession,
    from: plan.from,
    to: plan.to,
    mode: plan.mode,
    class: plan.wowClass,
    skill_points_gained: plan.steps.reduce((sum, step) => sum + step.to - step.from, 0),
    steps: plan.steps.map(stepJson),
    // Half-open like the steps: a gap `{ from: 170, to: 275 }` covers skill 170 through 274.
    gaps: plan.gaps.map((gap) => ({ from: gap.from, to: gap.to })),
    totals: {
      expected_crafts: round1(plan.totals.crafts),
      mat_cost_copper: copper(plan.totals.matCost),
      mat_cost: formatMoney(copper(plan.totals.matCost)),
      resale_copper: copper(plan.totals.resale),
      resale: formatMoney(copper(plan.totals.resale)),
      deposit_copper: copper(plan.totals.deposit),
      deposit: formatMoney(copper(plan.totals.deposit)),
      net_copper: copper(plan.totals.net),
      net: formatMoney(copper(plan.totals.net)),
    },
    shopping_list: {
      ah: plan.shopping.ah.map(lineJson),
      vendor: plan.shopping.vendor.map(lineJson),
      subcraft: plan.shopping.subcraft.map(lineJson),
    },
    patterns_needed: plan.patterns.map((recipe) => ({
      spell_id: recipe.spellId === UNKNOWN ? null : recipe.spellId,
      output_item_id: recipe.outputItemId,
      name: itemName(recipe.name, recipe.outputItemId),
      pattern_id: recipe.patternId > 0 ? recipe.patternId : null,
      sources: recipe.sources,
      spec: recipe.spec || null,
    })),
    recipes_usable: plan.eligible,
    // How many of the profession's recipes each rule left out, in the solver's own words.
    left_out: (Object.keys(plan.excluded) as (keyof typeof plan.excluded)[]).filter((reason) => plan.excluded[reason] > 0).map((reason) => `${plan.excluded[reason]} ${EXCLUSION_LABEL[reason]}`),
  });
}

// ---------------------------------------------------------------------------
// find_deals
// ---------------------------------------------------------------------------

interface DealsArgs {
  kind?: DealKind;
  limit: number;
}

async function findDeals(args: DealsArgs, kv: KV): Promise<CallToolResult> {
  const deals = await loadDeals(kv);
  if (!deals) return notPublished("deals");
  // The exporter's rows as they are, best net profit first.
  const top = (rows: readonly { net_profit: number }[]): { net_profit: number }[] => rows.slice().sort((a, b) => b.net_profit - a.net_profit).slice(0, args.limit);
  if (args.kind !== undefined) {
    const rows = deals[args.kind];
    return ok({ generated_at: deals.generated_at, latest_snapshot_ts: deals.latest_snapshot_ts, kind: args.kind, total: rows.length, deals: top(rows) });
  }
  return ok({
    generated_at: deals.generated_at,
    latest_snapshot_ts: deals.latest_snapshot_ts,
    counts: deals.counts,
    buy_resell: top(deals.buy_resell),
    disenchant: top(deals.disenchant),
    crafts: top(deals.crafts),
  });
}

// ---------------------------------------------------------------------------
// The tool list
// ---------------------------------------------------------------------------

type Parsed<A> = { ok: true; value: A } | { ok: false; message: string };

interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Json;
  annotations: { readOnlyHint: true };
  /** Validates `arguments` (throwing `McpParamsError` with the first problem) and runs the tool. */
  call: (raw: unknown, kv: KV) => Promise<CallToolResult>;
}

/** Ties a tool's schema to its typed parser and handler: `call` only reaches `run` with validated arguments. */
function tool<A>(spec: { name: string; description: string; inputSchema: Json; parse: (raw: unknown) => Parsed<A>; run: (args: A, kv: KV) => Promise<CallToolResult> }): ToolSpec {
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema,
    annotations: { readOnlyHint: true },
    call: (raw, kv) => {
      const parsed = spec.parse(raw);
      return parsed.ok ? spec.run(parsed.value, kv) : Promise.reject(new McpParamsError(parsed.message));
    },
  };
}

const LIMIT_SCHEMA = { type: "integer", minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT, description: `Rows to return (1..${MAX_LIMIT}).` };
const COPPER = "Amounts are integer copper (10000 = 1 gold); *_copper fields come with a g/s/c string.";
const STRING = (description: string) => ({ type: "string", description });
const ENUM = <T extends string>(values: readonly T[], description: string) => ({ type: "string", enum: [...values], description });

const TOOLS: readonly ToolSpec[] = [
  tool<SearchArgs>({
    name: "search_items",
    description: "Search the live auction house catalog by item name (case-insensitive substring) or exact numeric item id. "
      + "Hits carry the going price (min, low30), the 24-hour fresh floor (fresh_low: the cheapest listing first seen in the last 24 h, so a stale unsold wall does not read as the clearing price; null when none or on an older snapshot), "
      + "the 7-day median, demand confidence (HIGH / MED / LOW), supply, sold per day, and the price verdict. "
      + "Ranked by exact id, then name prefix, then substring — most traded first within each. " + COPPER,
    inputSchema: {
      type: "object",
      properties: {
        q: { ...STRING("Item name fragment (any case) or an exact numeric item id."), minLength: 1, maxLength: 100 },
        demand: ENUM(DEMAND_LEVELS, "Keep only this demand confidence."),
        kind: ENUM(ITEM_KINDS, "commodity = a trade good sold in stacks; equipment = equippable; other = the rest."),
        limit: LIMIT_SCHEMA,
      },
      required: ["q"],
      additionalProperties: false,
    },
    parse: (raw) => {
      const r = new ArgReader(raw, ["q", "demand", "kind", "limit"]);
      return r.finish({
        q: r.string("q", 100, true),
        demand: r.pick("demand", DEMAND_LEVELS),
        kind: r.pick("kind", ITEM_KINDS),
        limit: r.int("limit", 1, MAX_LIMIT, DEFAULT_LIMIT),
      });
    },
    run: (args, kv) => searchItems(args, kv),
  }),
  tool<{ item_id: number }>({
    name: "get_item_price",
    description: "Full live price card for one item id: copper and g/s/c prices (min, low30, the 24-hour fresh floor fresh_low — the cheapest listing first seen in the last 24 h, "
      + "null when none or on an older snapshot — 7-day and 24-hour medians, vendor sell price), "
      + "the price verdict with its plain-English line, demand confidence, supply, sold per day, days of supply, the best UTC buy / sell windows, "
      + "the icon URL, and its crafting role (recipes that craft it or spend it as a reagent) once the crafts data is published. "
      + "Use search_items first when the id is unknown. " + COPPER,
    inputSchema: {
      type: "object",
      properties: { item_id: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: "The exact item id." } },
      required: ["item_id"],
      additionalProperties: false,
    },
    parse: (raw) => {
      const r = new ArgReader(raw, ["item_id"]);
      return r.finish({ item_id: r.requiredInt("item_id", 1, Number.MAX_SAFE_INTEGER) });
    },
    run: (args, kv) => getItemPrice(args, kv),
  }),
  tool<TopCraftsArgs>({
    name: "top_crafts",
    description: "The most profitable recipes of the live crafts board, net profit descending. By default BoP outputs are hidden and a craft "
      + "needs MED / HIGH demand with at least one confident sale (sold/day > 0; open that up with include_bop or min_demand \"ALL\"). Each craft carries the "
      + "output (name joined from the catalog), skill bands, BoP flag, deposit (null when unknown), mat cost / sale price / net profit, margin, "
      + "sold per day, and the reagent breakdown with unit price and source (ah, vendor, subcraft). Unknown values are null. " + COPPER,
    inputSchema: {
      type: "object",
      properties: {
        profession: { ...STRING("Profession as the board names it, e.g. \"Leatherworking\" (case-insensitive)."), minLength: 1, maxLength: MAX_FILTER_LEN },
        min_skill: { type: "integer", minimum: 0, maximum: MAX_SKILL, description: "Lowest required skill (orange) to keep." },
        max_skill: { type: "integer", minimum: 0, maximum: MAX_SKILL, description: "Highest required skill (orange) to keep." },
        min_demand: ENUM(DEMAND_GATES, "HIGH = only HIGH demand; MED = MED or HIGH (default); ALL = no demand gate."),
        min_net_copper: { type: "number", description: "Keep only crafts with at least this net profit in copper." },
        include_bop: { type: "boolean", description: "Also return bind-on-pickup outputs (hidden by default).", default: false },
        spec: { ...STRING("Specialization as the board names it, e.g. \"Elemental Leatherworking\" (case-insensitive)."), minLength: 1, maxLength: MAX_FILTER_LEN },
        item_id: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: "Only the recipes that craft this item or spend it as a reagent (role is set on each)." },
        limit: LIMIT_SCHEMA,
      },
      additionalProperties: false,
    },
    parse: (raw) => {
      const r = new ArgReader(raw, ["profession", "min_skill", "max_skill", "min_demand", "min_net_copper", "include_bop", "spec", "item_id", "limit"]);
      return r.finish({
        profession: r.string("profession", MAX_FILTER_LEN, false),
        min_skill: r.int("min_skill", 0, MAX_SKILL),
        max_skill: r.int("max_skill", 0, MAX_SKILL),
        min_demand: r.pick("min_demand", DEMAND_GATES) ?? "MED",
        min_net_copper: r.number("min_net_copper"),
        include_bop: r.boolean("include_bop", false),
        spec: r.string("spec", MAX_FILTER_LEN, false),
        item_id: r.int("item_id", 1, Number.MAX_SAFE_INTEGER),
        limit: r.int("limit", 1, MAX_LIMIT, DEFAULT_LIMIT),
      });
    },
    run: (args, kv) => topCrafts(args, kv),
  }),
  tool<PlanLevelingArgs>({
    name: "plan_leveling",
    description: "The cheapest skill-up path for one profession over a skill range (default 1–300), from the same solver as the site's Leveling "
      + "planner: each step names the recipe, the skill points it gains, the expected crafts (orange 100 %, yellow and green falling), and the money; "
      + "then the aggregated shopping list split into Auction House, vendor, and subcraft lines, the patterns to pick up, and the skill points no "
      + "eligible recipe can gain (gaps). mode \"net\" (default) credits an output's resale when it has an AH price and proven demand; \"mat_cost\" "
      + "pays every craft's full reagent cost. An optional class (one of the nine WoW Forever classes) prefers crafts that class actually uses while "
      + "leveling — each step then carries class_tier \"core\" or \"useful\" — as a ranking preference only: within 25 % of the cheapest craft "
      + "at each skill point, for one or two copies of a piece of gear, with every price and total kept plain and nothing made ineligible. "
      + "Steps and gaps are half-open (from inclusive, to exclusive). " + COPPER,
    inputSchema: {
      type: "object",
      properties: {
        profession: { ...STRING("Profession as the board names it, e.g. \"Leatherworking\" (case-insensitive)."), minLength: 1, maxLength: MAX_FILTER_LEN },
        from: { type: "integer", minimum: 1, maximum: MAX_SKILL_POINT, default: DEFAULT_LEVEL_FROM, description: "First skill point to gain (default 1)." },
        to: { type: "integer", minimum: 1, maximum: MAX_SKILL_POINT, default: DEFAULT_LEVEL_TO, description: "Skill to reach (default 300); the plan runs between the lower and the higher of from / to." },
        mode: ENUM(LEVELING_MODES, "net = count what the output sells for (default); mat_cost = pay every craft's full reagent cost."),
        sources: { type: "array", items: { type: "string", minLength: 1, maxLength: MAX_FILTER_LEN }, minItems: 1, maxItems: MAX_LIST_LEN, description: "Only these pattern sources, as the board names them (e.g. [\"trainer\", \"drop\"]); omit for any." },
        spec: { ...STRING("A specialization the crafter holds, as the board names it (case-insensitive); recipes needing another one are left out."), minLength: 1, maxLength: MAX_FILTER_LEN },
        class: { ...STRING(`The character's class, one of ${WOW_CLASSES.join(", ")} (case-insensitive): its core and useful leveling crafts are preferred within a 25 % cost tolerance.`), minLength: 1, maxLength: MAX_FILTER_LEN },
        exclude_bop: { type: "boolean", description: "Leave out bind-on-pickup outputs (kept by default).", default: false },
        include_cooldowns: { type: "boolean", description: "Also consider transmutations (left out by default: a plan needing twenty is twenty days).", default: false },
        exclude_item_ids: { type: "array", items: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER }, minItems: 1, maxItems: MAX_LIST_LEN, description: "Plan around the recipes crafting these output item ids." },
      },
      required: ["profession"],
      additionalProperties: false,
    },
    parse: (raw) => {
      const r = new ArgReader(raw, ["profession", "from", "to", "mode", "sources", "spec", "class", "exclude_bop", "include_cooldowns", "exclude_item_ids"]);
      return r.finish({
        profession: r.string("profession", MAX_FILTER_LEN, true),
        from: r.int("from", 1, MAX_SKILL_POINT, DEFAULT_LEVEL_FROM),
        to: r.int("to", 1, MAX_SKILL_POINT, DEFAULT_LEVEL_TO),
        mode: r.pick("mode", LEVELING_MODES) ?? "net",
        sources: r.stringList("sources", MAX_FILTER_LEN),
        spec: r.string("spec", MAX_FILTER_LEN, false),
        class: r.string("class", MAX_FILTER_LEN, false),
        exclude_bop: r.boolean("exclude_bop", false),
        include_cooldowns: r.boolean("include_cooldowns", false),
        exclude_item_ids: r.intList("exclude_item_ids", 1, Number.MAX_SAFE_INTEGER),
      });
    },
    run: (args, kv) => planLeveling(args, kv),
  }),
  tool<DealsArgs>({
    name: "find_deals",
    description: "The live deals board, best net profit first: buy_resell (priced under the vendor floor or the 7-day median), disenchant "
      + "(expected loot beats the price), crafts (known profitable recipes). Without kind, returns the board counts plus the top rows of each. " + COPPER,
    inputSchema: {
      type: "object",
      properties: {
        kind: ENUM(DEAL_KINDS, "One board; omit for counts plus the top rows of all three."),
        limit: LIMIT_SCHEMA,
      },
      additionalProperties: false,
    },
    parse: (raw) => {
      const r = new ArgReader(raw, ["kind", "limit"]);
      return r.finish({ kind: r.pick("kind", DEAL_KINDS), limit: r.int("limit", 1, MAX_LIMIT, DEFAULT_LIMIT) });
    },
    run: (args, kv) => findDeals(args, kv),
  }),
];

/** The `tools/list` result entries: name, description, JSON Schema, and the read-only annotation. */
export function listTools() {
  return TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations }));
}

/** Runs one tool with unvalidated `arguments`; throws `McpParamsError` for an unknown tool or bad arguments. */
export async function callTool(name: string, raw: unknown, kv: KV): Promise<CallToolResult> {
  const spec = TOOLS.find((candidate) => candidate.name === name);
  if (!spec) throw new McpParamsError(`Unknown tool "${name}". Available: ${TOOLS.map((candidate) => candidate.name).join(", ")}.`);
  return spec.call(raw, kv);
}
