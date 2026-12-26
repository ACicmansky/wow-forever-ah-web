/**
 * Browser-local starred items: a JSON array of numeric item IDs under `faht_web_starred_v1` in
 * `localStorage` — no login, no backend (the signed-in Alerts watchlist is the separate, shared list).
 * Every read and write is guarded: private browsing, a full quota, and malformed or foreign-shaped
 * storage all degrade to "nothing starred" instead of throwing.
 */

export const STARRED_KEY = "faht_web_starred_v1";

const isValidId = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function storageOrNull(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null; // accessing `localStorage` itself throws in some locked-down / sandboxed contexts
  }
}

/** The starred IDs in storage order, deduplicated; `[]` when storage is unavailable or unreadable. */
export function readStarred(storage: Storage | null = storageOrNull()): number[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(STARRED_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter(isValidId))];
  } catch {
    return [];
  }
}

/** Whether the item is starred. */
export function isStarred(itemId: number, storage: Storage | null = storageOrNull()): boolean {
  return readStarred(storage).includes(itemId);
}

/** Persists the list; `false` when storage refused (so the caller can keep its in-memory state anyway). */
export function writeStarred(ids: readonly number[], storage: Storage | null = storageOrNull()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(STARRED_KEY, JSON.stringify([...new Set(ids.filter(isValidId))]));
    return true;
  } catch {
    return false;
  }
}

/** Adds or removes the item and returns the new list. */
export function toggleStarred(itemId: number, storage: Storage | null = storageOrNull()): number[] {
  const current = readStarred(storage);
  const next = current.includes(itemId) ? current.filter((id) => id !== itemId) : [...current, itemId];
  writeStarred(next, storage);
  return next;
}
