import { describe, expect, test } from "vitest";
import {
  MAX_COL_WIDTH,
  MIN_COL_WIDTH,
  NO_PREFS,
  PRIMARY_COL_MIN_WIDTH,
  TABLE_PREFS_KEY,
  clampColWidth,
  colWidth,
  hasPrefs,
  readTablePrefs,
  toggleHidden,
  withWidth,
  writeTablePrefs,
} from "./tablePrefs";

/** A `Storage` that can be told to throw on read or write, like a locked-down browser context. */
function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    failRead: false,
    failWrite: false,
    getItem(key: string) {
      if (this.failRead) throw new Error("SecurityError: storage denied");
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (this.failWrite) throw new Error("QuotaExceededError");
      data.set(key, value);
    },
  };
}

describe("tablePrefs", () => {
  test("a table with nothing stored reads as empty, and a written preference reads back", () => {
    const storage = fakeStorage();
    expect(readTablePrefs("market", storage)).toEqual(NO_PREFS);
    writeTablePrefs("market", { hidden: ["dos"], widths: { low30: 120 } }, storage);
    writeTablePrefs("deals:crafts", { hidden: [], widths: { name: 200 } }, storage);
    expect(JSON.parse(storage.data.get(TABLE_PREFS_KEY)!)).toEqual({
      market: { hidden: ["dos"], widths: { low30: 120 } },
      "deals:crafts": { hidden: [], widths: { name: 200 } },
    });
    expect(readTablePrefs("market", storage)).toEqual({ hidden: ["dos"], widths: { low30: 120 } });
    expect(readTablePrefs("nothing-stored", storage)).toEqual(NO_PREFS);
  });

  test("corrupt or stale data never throws: junk reads as empty, odd shapes are tidied, widths are clamped", () => {
    const storage = fakeStorage({ [TABLE_PREFS_KEY]: "{not json" });
    expect(readTablePrefs("market", storage)).toEqual(NO_PREFS);
    // One corrupt blob does not block the next write.
    writeTablePrefs("market", { hidden: ["dos"], widths: {} }, storage);
    expect(readTablePrefs("market", storage)).toEqual({ hidden: ["dos"], widths: {} });
    const stale = fakeStorage({
      [TABLE_PREFS_KEY]: JSON.stringify({
        market: { hidden: ["dos", 7, "dos", null], widths: { low30: "wide", min_price: -50, supply: 1e9, dos: 123.4 } },
        other: 42,
        arr: [],
        arrWidths: { hidden: ["dos"], widths: [100, 200] },
      }),
    });
    expect(readTablePrefs("market", stale)).toEqual({ hidden: ["dos"], widths: { min_price: MIN_COL_WIDTH, supply: MAX_COL_WIDTH, dos: 123 } });
    expect(readTablePrefs("other", stale)).toEqual(NO_PREFS);
    expect(readTablePrefs("arr", stale)).toEqual(NO_PREFS);
    expect(readTablePrefs("arrWidths", stale)).toEqual({ hidden: ["dos"], widths: {} });
    expect(clampColWidth(300)).toBe(300);
    expect(clampColWidth(10, PRIMARY_COL_MIN_WIDTH)).toBe(PRIMARY_COL_MIN_WIDTH);
    expect(colWidth({ hidden: [], widths: { name: 80, low30: 80 } }, "name", true)).toBe(PRIMARY_COL_MIN_WIDTH);
    expect(colWidth({ hidden: [], widths: { name: 80, low30: 80 } }, "low30", false)).toBe(80);
    expect(colWidth({ hidden: [], widths: {} }, "name", true)).toBeNull();
  });

  test.each(["null", "42", "true", '"corrupt"', "[]"])("non-object JSON blob %s reads as empty and is overwritten on write", (blob) => {
    const storage = fakeStorage({ [TABLE_PREFS_KEY]: blob });
    expect(readTablePrefs("market", storage)).toEqual(NO_PREFS);
    writeTablePrefs("market", { hidden: ["dos"], widths: { low30: 140 } }, storage);
    expect(JSON.parse(storage.data.get(TABLE_PREFS_KEY)!)).toEqual({ market: { hidden: ["dos"], widths: { low30: 140 } } });
    expect(readTablePrefs("market", storage)).toEqual({ hidden: ["dos"], widths: { low30: 140 } });
  });

  test("a storage that throws falls back to session memory for that table", () => {
    const storage = fakeStorage();
    storage.failWrite = true;
    writeTablePrefs("market", { hidden: ["dos"], widths: {} }, storage); // refused: kept in memory instead
    expect(storage.data.has(TABLE_PREFS_KEY)).toBe(false);
    expect(readTablePrefs("market", storage)).toEqual({ hidden: ["dos"], widths: {} });
    storage.failRead = true;
    expect(readTablePrefs("market", storage)).toEqual({ hidden: ["dos"], widths: {} }); // memory, not the unreadable blob
    storage.failRead = false;
    storage.failWrite = false;
    writeTablePrefs("market", { hidden: [], widths: { low30: 140 } }, storage); // a later good write lands in storage again
    expect(readTablePrefs("market", storage)).toEqual({ hidden: [], widths: { low30: 140 } });
    // No storage at all (a server render): reads are empty and writes only touch memory.
    expect(readTablePrefs("server", null)).toEqual(NO_PREFS);
    writeTablePrefs("server", { hidden: ["x"], widths: {} }, null);
    expect(readTablePrefs("server", null)).toEqual({ hidden: ["x"], widths: {} });
  });

  test("toggling, widths, and the nothing-customized check", () => {
    let prefs = NO_PREFS;
    expect(hasPrefs(prefs)).toBe(false);
    prefs = toggleHidden(prefs, "dos");
    expect(prefs.hidden).toEqual(["dos"]);
    prefs = toggleHidden(prefs, "dos");
    expect(prefs.hidden).toEqual([]);
    expect(toggleHidden(prefs, "name", true).hidden).toEqual([]); // the primary column is never hidden
    prefs = withWidth(prefs, "low30", 123.6, PRIMARY_COL_MIN_WIDTH);
    expect(prefs.widths).toEqual({ low30: PRIMARY_COL_MIN_WIDTH }); // clamped up to the primary floor
    prefs = withWidth(prefs, "supply", 90);
    expect(prefs.widths).toEqual({ low30: PRIMARY_COL_MIN_WIDTH, supply: 90 });
    prefs = withWidth(prefs, "supply", null);
    expect(prefs.widths).toEqual({ low30: PRIMARY_COL_MIN_WIDTH });
    expect(hasPrefs(prefs)).toBe(true);
    prefs = withWidth(prefs, "low30", null);
    expect(hasPrefs(prefs)).toBe(false);
  });
});
