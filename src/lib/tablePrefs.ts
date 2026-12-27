/**
 * Per-table column preferences — which columns are hidden and their custom widths — kept in `localStorage`
 * under `faht_web_table_prefs_v1` as `{ [tableId]: { hidden: string[], widths: Record<string, number> } }`.
 * Storage that is missing or throws (private browsing, a full quota, a sandboxed frame) falls back to session
 * memory; a corrupt or stale entry reads as empty and a width outside the bounds is clamped. Pure functions
 * over a `Storage`-like object — the React hook lives in `components/market/useTablePrefs.ts`.
 */
export const TABLE_PREFS_KEY = "faht_web_table_prefs_v1";
export const MIN_COL_WIDTH = 64;
export const MAX_COL_WIDTH = 480;
/** A resize step (keyboard arrows); Shift widens it. */
export const COL_WIDTH_STEP = 16;
/** The floor of a primary (name) column when resized, so it stays readable. */
export const PRIMARY_COL_MIN_WIDTH = 160;

export interface TablePrefs {
  /** Column keys the user hid. The table's primary column is never hidden, whatever this says. */
  hidden: readonly string[];
  /** Column key → width in pixels; a column without an entry keeps its natural width. */
  widths: Record<string, number>;
}
export const NO_PREFS: TablePrefs = { hidden: [], widths: {} };

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

type PrefsMap = Record<string, unknown>;

const memory = new Map<string, TablePrefs>(); // the fallback when storage is unavailable or refuses a write
const refused = new Set<string>(); // table ids whose last write to real storage failed, so memory is authoritative

function storageOrNull(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null; // touching `localStorage` itself throws in some locked-down contexts
  }
}

/** The minimum width of a column: primary columns stay wider so names remain readable. */
export function colMinWidth(primary = false): number {
  return primary ? PRIMARY_COL_MIN_WIDTH : MIN_COL_WIDTH;
}

/** Keeps a width inside the bounds; the primary (name) column has a higher floor so it stays readable. */
export function clampColWidth(width: number, min = MIN_COL_WIDTH): number {
  if (!Number.isFinite(width)) return min;
  return Math.round(Math.min(MAX_COL_WIDTH, Math.max(min, width)));
}

/** A column's effective custom width clamped to its minimum, or null for its natural width. */
export function colWidth(prefs: TablePrefs, key: string, primary = false): number | null {
  if (!Object.prototype.hasOwnProperty.call(prefs.widths, key)) return null;
  const stored = prefs.widths[key];
  return stored === undefined ? null : clampColWidth(stored, colMinWidth(primary));
}

function isPlainObject(value: unknown): value is PrefsMap {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseMap(raw: string | null): PrefsMap {
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function sanitize(raw: unknown): TablePrefs {
  if (!isPlainObject(raw)) return NO_PREFS;
  const hidden = Array.isArray(raw.hidden) ? [...new Set(raw.hidden.filter((key): key is string => typeof key === "string"))] : [];
  const widths: Record<string, number> = {};
  if (isPlainObject(raw.widths)) {
    for (const [key, value] of Object.entries(raw.widths)) {
      if (typeof value === "number" && Number.isFinite(value)) widths[key] = clampColWidth(value);
    }
  }
  return { hidden, widths };
}

/** The stored preferences of one table; empty when nothing valid was stored (session memory only stands in once real storage refused a write). */
export function readTablePrefs(tableId: string, storage: StorageLike | null = storageOrNull()): TablePrefs {
  const fromMemory = () => memory.get(tableId) ?? NO_PREFS;
  if (!storage || refused.has(tableId)) return fromMemory();
  try {
    const raw = storage.getItem(TABLE_PREFS_KEY);
    if (raw === null) return NO_PREFS; // an emptied storage stays empty — never resurrected from memory
    const all = parseMap(raw);
    return Object.prototype.hasOwnProperty.call(all, tableId) ? sanitize(all[tableId]) : NO_PREFS;
  } catch {
    return NO_PREFS;
  }
}

/** Persists one table's preferences; when real storage refuses, they live in session memory instead. */
export function writeTablePrefs(tableId: string, prefs: TablePrefs, storage: StorageLike | null = storageOrNull()): void {
  const clean = sanitize(prefs);
  memory.set(tableId, clean);
  if (!storage) return;
  try {
    const raw = (() => {
      try {
        return storage.getItem(TABLE_PREFS_KEY);
      } catch {
        return null;
      }
    })();
    const all = parseMap(raw);
    all[tableId] = clean;
    storage.setItem(TABLE_PREFS_KEY, JSON.stringify(all));
    refused.delete(tableId);
  } catch {
    refused.add(tableId);
  }
}

/** Hides or shows a column; the primary column is never hidden, whatever is asked. */
export function toggleHidden(prefs: TablePrefs, key: string, primary = false): TablePrefs {
  if (primary) return prefs;
  const hidden = prefs.hidden.includes(key) ? prefs.hidden.filter((k) => k !== key) : [...prefs.hidden, key];
  return { ...prefs, hidden };
}

/** Sets or clears (with `null`) one column's width. */
export function withWidth(prefs: TablePrefs, key: string, width: number | null, min = MIN_COL_WIDTH): TablePrefs {
  if (width === null) {
    const { [key]: _dropped, ...widths } = prefs.widths;
    return { ...prefs, widths };
  }
  return { ...prefs, widths: { ...prefs.widths, [key]: clampColWidth(width, min) } };
}

/** True when anything is customized: at least one hidden column or custom width. */
export function hasPrefs(prefs: TablePrefs): boolean {
  return prefs.hidden.length > 0 || Object.keys(prefs.widths).length > 0;
}
