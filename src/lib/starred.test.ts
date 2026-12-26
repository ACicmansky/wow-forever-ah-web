import { afterEach, describe, expect, test, vi } from "vitest";
import { STARRED_KEY, clearStarredFallback, isStarred, readStarred, toggleStarred, writeStarred } from "./starred";

/** A minimal in-memory `Storage` whose `setItem` can be told to refuse (quota). */
class MemoryStorage implements Storage {
  readonly map = new Map<string, string>();
  refuse = false;
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.refuse) throw new DOMException("QuotaExceededError", "QuotaExceededError");
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
}

const stored = (storage: MemoryStorage) => storage.map.get(STARRED_KEY);

describe("starred items (localStorage)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearStarredFallback();
  });

  test("nothing stored is an empty list; stars persist as a JSON array of IDs under faht_web_starred_v1", () => {
    const storage = new MemoryStorage();
    expect(readStarred(storage)).toEqual([]);
    expect(isStarred(13468, storage)).toBe(false);
    expect(toggleStarred(13468, storage)).toEqual([13468]);
    expect(stored(storage)).toBe("[13468]");
    expect(toggleStarred(12359, storage)).toEqual([13468, 12359]);
    expect(readStarred(storage)).toEqual([13468, 12359]); // storage order, not sorted
    expect(isStarred(12359, storage)).toBe(true);
    expect(toggleStarred(13468, storage)).toEqual([12359]); // toggling off removes it
    expect(toggleStarred(12359, storage)).toEqual([]);
    expect(stored(storage)).toBe("[]");
  });

  test("writeStarred deduplicates and keeps only positive safe integers", () => {
    const storage = new MemoryStorage();
    expect(writeStarred([5, 5, 3, 5], storage)).toBe(true);
    expect(stored(storage)).toBe("[5,3]");
    expect(writeStarred([1, -2, 0, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, 7], storage)).toBe(true);
    expect(stored(storage)).toBe("[1,7]");
  });

  test("a corrupt or foreign-shaped value reads as nothing starred and is overwritten cleanly", () => {
    const storage = new MemoryStorage();
    for (const bad of ["not json", "{", "null", "123", "{\"a\":1}", "\"13468\"", "true", "[", "[1,2"].map((raw) => raw)) {
      storage.map.set(STARRED_KEY, bad);
      expect(readStarred(storage), bad).toEqual([]);
    }
    storage.map.set(STARRED_KEY, '[13468,"12359",null,{"id":1},[2],-1,1e21,12359,13468]');
    expect(readStarred(storage)).toEqual([13468, 12359]);
    storage.map.set(STARRED_KEY, "garbage");
    expect(toggleStarred(7, storage)).toEqual([7]);
    expect(stored(storage)).toBe("[7]");
  });

  test("a full quota (setItem throws) maintains consistent in-memory state across toggles and reads", () => {
    const storage = new MemoryStorage();
    storage.map.set(STARRED_KEY, "[13468]");
    storage.refuse = true;
    expect(toggleStarred(12359, storage)).toEqual([13468, 12359]);
    expect(readStarred(storage)).toEqual([13468, 12359]);
    expect(isStarred(12359, storage)).toBe(true);
    expect(toggleStarred(15872, storage)).toEqual([13468, 12359, 15872]);
    expect(toggleStarred(12359, storage)).toEqual([13468, 15872]);
    expect(isStarred(12359, storage)).toBe(false);
    expect(toggleStarred(13468, storage)).toEqual([15872]);
    expect(stored(storage)).toBe("[13468]");
    expect(writeStarred([1], storage)).toBe(false);
    expect(readStarred(storage)).toEqual([1]);
    storage.refuse = false;
    expect(writeStarred([7], storage)).toBe(true);
    expect(stored(storage)).toBe("[7]");
    storage.map.set(STARRED_KEY, "[7,9]");
    expect(readStarred(storage)).toEqual([7, 9]);
  });

  test("a storage whose reads and writes throw (locked-down context) starts empty and toggles in memory", () => {
    const hostile: Storage = {
      get length(): number {
        throw new Error("SecurityError");
      },
      key: () => {
        throw new Error("SecurityError");
      },
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("SecurityError");
      },
      removeItem: () => {},
      clear: () => {},
    };
    expect(readStarred(hostile)).toEqual([]);
    expect(isStarred(1, hostile)).toBe(false);
    expect(toggleStarred(1, hostile)).toEqual([1]);
    expect(isStarred(1, hostile)).toBe(true);
    expect(toggleStarred(2, hostile)).toEqual([1, 2]);
    expect(toggleStarred(1, hostile)).toEqual([2]);
    expect(writeStarred([9], hostile)).toBe(false);
    expect(readStarred(hostile)).toEqual([9]);
  });

  test("no storage at all (SSR, null, or no window) starts empty, never throws, and keeps session toggles in memory", () => {
    expect(readStarred(null)).toEqual([]);
    expect(toggleStarred(1, null)).toEqual([1]);
    expect(isStarred(1, null)).toBe(true);
    expect(toggleStarred(2, null)).toEqual([1, 2]);
    expect(toggleStarred(1, null)).toEqual([2]);
    expect(writeStarred([5], null)).toBe(false);
    expect(readStarred(null)).toEqual([5]);
    clearStarredFallback();
    vi.stubGlobal("window", undefined);
    expect(readStarred()).toEqual([]);
    vi.stubGlobal("window", {});
    expect(isStarred(1)).toBe(false);
    expect(toggleStarred(1)).toEqual([1]);
    expect(isStarred(1)).toBe(true);
  });

  test("the default storage is the browser's localStorage, even when merely accessing it throws", () => {
    const storage = new MemoryStorage();
    vi.stubGlobal("window", { localStorage: storage });
    expect(toggleStarred(15872)).toEqual([15872]);
    expect(stored(storage)).toBe("[15872]");
    expect(isStarred(15872)).toBe(true);
    vi.stubGlobal(
      "window",
      Object.defineProperty({}, "localStorage", {
        get() {
          throw new DOMException("The operation is insecure.", "SecurityError");
        },
      }),
    );
    expect(readStarred()).toEqual([]);
    expect(toggleStarred(1)).toEqual([1]);
    expect(isStarred(1)).toBe(true);
    expect(toggleStarred(2)).toEqual([1, 2]);
    expect(toggleStarred(1)).toEqual([2]);
  });
});
