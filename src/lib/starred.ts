/**
 * Browser-local starred items: a JSON array of numeric item IDs under `faht_web_starred_v1` in
 * `localStorage` — no login, no backend (the signed-in Alerts watchlist is the separate, shared list).
 * Every read and write is guarded: malformed or foreign-shaped storage reads as empty, and unavailable
 * or write-refusing storage (private browsing, full quota) falls back to session memory instead of throwing.
 */

export const STARRED_KEY = "faht_web_starred_v1";

const isValidId = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const normalizeIds = (ids: readonly unknown[]): number[] => [...new Set(ids.filter(isValidId))];

const NULL_STORAGE = {};
let memoryFallback = new WeakMap<object, number[]>();

function fallbackKey(storage: Storage | null): object {
  if (storage) return storage;
  return typeof window === "object" && window !== null ? window : NULL_STORAGE;
}

/** Clears the in-memory fallback (used by tests). */
export function clearStarredFallback(): void {
  memoryFallback = new WeakMap<object, number[]>();
}

function storageOrNull(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage ?? null;
  } catch {
    return null; // accessing `localStorage` itself throws in some locked-down / sandboxed contexts
  }
}

/** The starred IDs in storage order, deduplicated; falls back to session memory when storage refused a write. */
export function readStarred(storage: Storage | null = storageOrNull()): number[] {
  const cached = memoryFallback.get(fallbackKey(storage));
  if (cached) return [...cached];
  if (!storage) return [];
  try {
    const raw = storage.getItem(STARRED_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return normalizeIds(parsed);
  } catch {
    return [];
  }
}

/** Whether the item is starred. */
export function isStarred(itemId: number, storage: Storage | null = storageOrNull()): boolean {
  return readStarred(storage).includes(itemId);
}

/** Persists the list; `false` when storage refused (and retains the list in session memory). */
export function writeStarred(ids: readonly number[], storage: Storage | null = storageOrNull()): boolean {
  const clean = normalizeIds(ids);
  const key = fallbackKey(storage);
  if (!storage) {
    memoryFallback.set(key, clean);
    return false;
  }
  try {
    storage.setItem(STARRED_KEY, JSON.stringify(clean));
    memoryFallback.delete(key);
    return true;
  } catch {
    memoryFallback.set(key, clean);
    return false;
  }
}

/** Adds or removes the item and returns the new list. */
export function toggleStarred(itemId: number, storage: Storage | null = storageOrNull()): number[] {
  const current = readStarred(storage);
  if (!isValidId(itemId)) return current;
  const next = current.includes(itemId) ? current.filter((id) => id !== itemId) : [...current, itemId];
  writeStarred(next, storage);
  return [...next];
}
