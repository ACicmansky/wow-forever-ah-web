/**
 * Per-column table filters: the value shapes a column's filter popover edits, the matching engine the
 * Market and Deals tables share, the chip text, and the URL codec. Pure (no DOM, no React).
 */
import { formatMoney, parseMoneyInput } from "./money";
import { inUtcWindow } from "./timing";

/** `min` / `max` bounds on a money (copper), number, or percent column; null = unbounded. */
export interface RangeFilter {
  min: number | null;
  max: number | null;
}

/** A Best Buy / Best Sell column: the bounds are the window's % vs the 7-day median. */
export interface TimingFilter extends RangeFilter {
  activeNow: boolean;
  hasTiming: boolean;
}

/** A multi-select: empty = any. */
export type SelectFilter = readonly string[];

/** A text (name) filter: blank = any. */
export type TextFilter = string;

export type FilterValue = RangeFilter | TimingFilter | SelectFilter | TextFilter;

/** Active filter values keyed by filter key; a missing key = no filter on it. */
export type FilterState = Readonly<Record<string, FilterValue | undefined>>;

export interface FilterOption {
  value: string;
  label: string;
}

interface FilterBase {
  /** The state and URL key. */
  key: string;
  /** Chip text prefix, e.g. `Low30` in `Low30: ≤ 5g 00s`. */
  label: string;
  /** Shown under the control in the popover when the input needs a rule the cells don't spell out (the sign of a percent). */
  hint?: string;
}

/** Money columns parse WoW money (`50s`, `2g 50s`, `10` gold); `integer` number columns reject decimals. */
export interface RangeFilterSpec<T> extends FilterBase {
  type: "money" | "number" | "pct";
  value: (row: T) => number | null;
  integer?: boolean;
  nonNegative?: boolean;
}

export interface TextFilterSpec<T> extends FilterBase {
  type: "text";
  value: (row: T) => string | null;
  /** Placeholder for the box; defaults to `Search by name`. */
  placeholder?: string;
}

export interface SelectFilterSpec<T> extends FilterBase {
  type: "select";
  options: readonly FilterOption[];
  value: (row: T) => string | null;
}

/** A timing column: `pct` adds the optional Min % / Max % bounds (and decides which rows count as having timing). */
export interface TimingFilterSpec<T> extends FilterBase {
  type: "timing";
  hour: (row: T) => number | null;
  pct?: (row: T) => number | null;
}

export type ColumnFilter<T> = RangeFilterSpec<T> | TextFilterSpec<T> | SelectFilterSpec<T> | TimingFilterSpec<T>;

/** A filter that rides the URL — every kind but text (Market's item search is `q` in url.ts; Deals filters never leave the page). */
export type EncodedFilter<T> = RangeFilterSpec<T> | SelectFilterSpec<T> | TimingFilterSpec<T>;

export function isEncoded<T>(filter: ColumnFilter<T>): filter is EncodedFilter<T> {
  return filter.type !== "text";
}

export type SortDir = "asc" | "desc";

/** How a column sorts: its sort value (null last) and the direction of the first click (ascending unless `desc`). */
export interface ColumnSort<T> {
  value: (row: T) => number | string | null;
  desc?: boolean;
}

/** One sortable, filterable table column. `filters` is usually one spec; the Deals `Ref` column pairs a range with its kind. */
export interface Column<T, K extends string = string> {
  key: K;
  label: string;
  /** The header hover explanation (the WoW-style tooltip). */
  hint?: string;
  numeric?: boolean; // right-aligned
  /** The table's primary column (the item name): never hidden, and floored wider when resized. */
  primary?: boolean;
  sort?: ColumnSort<T>;
  filters?: readonly ColumnFilter<T>[];
}

export interface SortState {
  key: string;
  dir: SortDir;
}

export interface FilterContext {
  nowUtcHour: number;
}

/** Every filter spec of these columns, in column order. */
export function allFilters<T>(columns: readonly Column<T>[]): ColumnFilter<T>[] {
  return columns.flatMap((column) => [...(column.filters ?? [])]);
}

/** Whether a filter value narrows anything at all. */
export function isActiveValue(value: FilterValue | undefined): boolean {
  if (value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  const range = value as TimingFilter;
  return range.min !== null || range.max !== null || range.activeNow === true || range.hasTiming === true;
}

/** Whether `value` is inside the bounds; a null value (unpriced, no confident sales, no timing) fails any bound. */
export function inRange(bounds: RangeFilter, value: number | null): boolean {
  if (bounds.min === null && bounds.max === null) return true;
  if (value === null) return false;
  return (bounds.min === null || value >= bounds.min) && (bounds.max === null || value <= bounds.max);
}

/** Whether `row` passes `filter`; an absent or empty value passes everything. */
export function matchesFilter<T>(filter: ColumnFilter<T>, value: FilterValue | undefined, row: T, context: FilterContext): boolean {
  if (!isActiveValue(value)) return true;
  switch (filter.type) {
    case "text": {
      const hay = filter.value(row);
      return hay !== null && hay.toLowerCase().includes((value as TextFilter).trim().toLowerCase());
    }
    case "select": {
      const picked = filter.value(row);
      return picked !== null && (value as SelectFilter).includes(picked);
    }
    case "timing": {
      const bounds = value as TimingFilter;
      const hour = filter.hour(row);
      const pct = filter.pct?.(row) ?? null;
      // With a % accessor the cell reads `—` when either half is missing; without one the window alone is timing.
      if (bounds.hasTiming && (hour === null || (filter.pct && pct === null))) return false;
      if (bounds.activeNow && (hour === null || !inUtcWindow(context.nowUtcHour, hour))) return false;
      return inRange(bounds, pct);
    }
    default:
      return inRange(value as RangeFilter, filter.value(row));
  }
}

/** `rows` that pass every active filter of `columns` — the same array when nothing is active. */
export function filterRows<T>(rows: readonly T[], columns: readonly Column<T>[], state: FilterState, context: FilterContext): T[] {
  const active = allFilters(columns).filter((filter) => isActiveValue(state[filter.key]));
  if (active.length === 0) return rows as T[];
  return rows.filter((row) => active.every((filter) => matchesFilter(filter, state[filter.key], row, context)));
}

const collator = new Intl.Collator("en", { sensitivity: "base" });

/** `rows` sorted by a column's sort value (null last, ties keep the collector's order) — the same array without a sort. */
export function sortRows<T>(rows: readonly T[], columns: readonly Column<T>[], sort: SortState | null): T[] {
  const spec = sort ? columns.find((c) => c.key === sort.key)?.sort : undefined;
  if (!sort || !spec) return rows as T[];
  const dir = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = spec.value(a);
    const bv = spec.value(b);
    if (av === null && bv === null) return 0;
    if (av === null) return 1;
    if (bv === null) return -1;
    const cmp = typeof av === "string" && typeof bv === "string" ? collator.compare(av, bv) : (av as number) - (bv as number);
    return cmp !== 0 ? cmp * dir : 0;
  });
}

const bound = (value: number | null | undefined, format: (n: number) => string): string | null => (value === null || value === undefined ? null : format(value));

function rangeText(bounds: RangeFilter, format: (n: number) => string): string | null {
  const min = bound(bounds.min, format);
  const max = bound(bounds.max, format);
  if (min !== null && max !== null) return `${min} – ${max}`;
  return min !== null ? `≥ ${min}` : max !== null ? `≤ ${max}` : null;
}

/** The bound-parsing shape shared by the range and timing specs (a timing filter's optional bounds are a percent). */
export interface BoundSpec {
  type: "money" | "number" | "pct" | "timing";
  integer?: boolean;
  nonNegative?: boolean;
}

/** How a bound renders in chips: WoW money, a percent, or a plain number. */
export function formatBound(filter: BoundSpec, value: number): string {
  if (filter.type === "money") return formatMoney(value);
  if (filter.type === "pct" || filter.type === "timing") return `${value}%`;
  return String(value);
}

/** The chip text for an active filter value, e.g. `≥ 5g 00s`, `GREAT BUY, GOOD BUY`, `Active now · ≤ -10%`; null when inactive. */
export function describeFilter(filter: ColumnFilter<never>, value: FilterValue | undefined): string | null {
  if (!isActiveValue(value)) return null;
  switch (filter.type) {
    case "text":
      return (value as TextFilter).trim();
    case "select": {
      const picked = value as SelectFilter;
      const labels = filter.options.filter((option) => picked.includes(option.value)).map((option) => option.label);
      return labels.length > 0 ? labels.join(", ") : null;
    }
    case "timing": {
      const bounds = value as TimingFilter;
      const parts = [bounds.activeNow ? "Active now" : null, bounds.hasTiming ? "Has timing" : null, rangeText(bounds, (n) => formatBound(filter, n))];
      const text = parts.filter((part): part is string => part !== null).join(" · ");
      return text || null;
    }
    default:
      return rangeText(value as RangeFilter, (n) => formatBound(filter, n));
  }
}

export interface ActiveChip {
  filter: ColumnFilter<never>;
  text: string;
}

/** One removable chip per active filter, in column order. */
export function activeChips<T>(columns: readonly Column<T>[], state: FilterState): ActiveChip[] {
  return allFilters(columns).flatMap((filter) => {
    const text = describeFilter(filter, state[filter.key]);
    return text === null ? [] : [{ filter, text }];
  });
}

/** The state with `key` cleared. */
export function withoutFilter(state: FilterState, key: string): FilterState {
  const { [key]: _dropped, ...rest } = state;
  return rest;
}

const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/; // what a bound may print as: never `1e-7`
const COPPER = /^\d+$/;

/**
 * Parses one typed bound: WoW money (rounded to whole copper) for money columns, or a plain number otherwise
 * (integer columns reject decimals). Blank = unbounded; anything unparseable is an error.
 */
export function parseBoundInput(filter: BoundSpec, text: string): { value: number | null; error: string | null } {
  const raw = text.trim();
  if (raw === "") return { value: null, error: null };
  if (filter.type === "money") {
    const copper = parseMoneyInput(raw);
    return copper === null ? { value: null, error: "Enter WoW money, e.g. 50s, 2g 50s, or 10 for 10g." } : { value: copper, error: null };
  }
  if (!PLAIN_NUMBER.test(raw) || !Number.isFinite(Number(raw))) return { value: null, error: "Enter a number." };
  const value = Number(raw);
  if (filter.integer && !Number.isInteger(value)) return { value: null, error: "Enter a whole number." };
  if (filter.nonNegative && (value < 0 || raw.startsWith("-"))) return { value: null, error: "Enter 0 or above." };
  if (filter.integer && !Number.isSafeInteger(value)) return { value: null, error: "That number is too large." }; // past 2^53 it would silently round
  // A value that only prints as `1e-7` could never be read back from the URL or reopen in the input.
  if (!PLAIN_NUMBER.test(String(value))) return { value: null, error: Math.abs(value) >= 1 ? "That number is too large." : "That number is too small." };
  return { value, error: null };
}

/** The text an input opens with for an existing bound: WoW coins for money, a bare number otherwise — `parseBoundInput` rejects a `%` sign, so a percent bound must never reopen as `-15%`. */
export function boundInputText(filter: BoundSpec, value: number | null): string {
  if (value === null) return "";
  return filter.type === "money" ? formatMoney(value) : String(value);
}

/** Every URL parameter a filter can own (none for a text filter — it is never mirrored). */
export function filterParamKeys(filter: EncodedFilter<never>): string[] {
  switch (filter.type) {
    case "select":
      return [filter.key];
    case "timing":
      return [`${filter.key}_now`, `${filter.key}_has`, ...("pct" in filter ? [`${filter.key}_min`, `${filter.key}_max`] : [])];
    default:
      return [`${filter.key}_min`, `${filter.key}_max`];
  }
}

function readBound(params: URLSearchParams, key: string, filter: ColumnFilter<never>): number | null {
  const raw = params.get(key);
  if (raw === null) return null;
  if (filter.type === "money") return COPPER.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
  if (!PLAIN_NUMBER.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || !PLAIN_NUMBER.test(String(value))) return null; // `1e-7` in the URL is junk
  if (filter.type === "number" && filter.nonNegative && (value < 0 || raw.startsWith("-"))) return null;
  return filter.type !== "number" || !filter.integer || Number.isSafeInteger(value) ? value : null; // an integer past 2^53 would silently round
}

/** The bounds in the URL for a range spec; only a timing spec carries the two flags. */
function readRange(params: URLSearchParams, filter: ColumnFilter<never>, timing?: Partial<TimingFilter>): RangeFilter | TimingFilter | undefined {
  const min = readBound(params, `${filter.key}_min`, filter);
  const max = readBound(params, `${filter.key}_max`, filter);
  const value: RangeFilter | TimingFilter = timing ? { min, max, activeNow: timing.activeNow ?? false, hasTiming: timing.hasTiming ?? false } : { min, max };
  return isActiveValue(value) ? value : undefined;
}

/**
 * The filter values encoded in a query string. Only well-formed values are read: unknown keys, junk
 * numbers, options that do not exist, and flags other than `1` are ignored, and a filter that decodes to
 * nothing is left out.
 */
export function parseFilterState(params: URLSearchParams, filters: readonly EncodedFilter<never>[]): FilterState {
  const state: Record<string, FilterValue | undefined> = {};
  for (const filter of filters) {
    switch (filter.type) {
      case "select": {
        const picked = (params.get(filter.key) ?? "").split(",");
        const values = filter.options.map((option) => option.value).filter((value) => picked.includes(value));
        if (values.length > 0) state[filter.key] = values;
        break;
      }
      case "timing": {
        const value = readRange(params, filter, { activeNow: params.get(`${filter.key}_now`) === "1", hasTiming: params.get(`${filter.key}_has`) === "1" });
        if (value) state[filter.key] = value;
        break;
      }
      default: {
        const value = readRange(params, filter);
        if (value) state[filter.key] = value;
      }
    }
  }
  return state;
}

/** Writes every active filter value into `params` (canonical form: whole copper, plain numbers, comma-joined option values). */
export function writeFilterState(params: URLSearchParams, filters: readonly EncodedFilter<never>[], state: FilterState): void {
  const put = (key: string, value: number | null | undefined) => {
    if (value !== null && value !== undefined) params.set(key, String(value));
  };
  for (const filter of filters) {
    const value = state[filter.key];
    if (!isActiveValue(value)) continue;
    switch (filter.type) {
      case "select":
        params.set(filter.key, filter.options.map((option) => option.value).filter((v) => (value as SelectFilter).includes(v)).join(",")); // canonical option order, whatever the click order
        break;
      case "timing": {
        const timing = value as TimingFilter;
        if (timing.activeNow) params.set(`${filter.key}_now`, "1");
        if (timing.hasTiming) params.set(`${filter.key}_has`, "1");
        put(`${filter.key}_min`, timing.min);
        put(`${filter.key}_max`, timing.max);
        break;
      }
      default:
        put(`${filter.key}_min`, (value as RangeFilter).min);
        put(`${filter.key}_max`, (value as RangeFilter).max);
    }
  }
}
