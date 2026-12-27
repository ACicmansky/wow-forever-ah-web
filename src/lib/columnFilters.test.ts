import { describe, expect, test } from "vitest";
import {
  activeChips,
  boundInputText,
  describeFilter,
  filterParamKeys,
  filterRows,
  inRange,
  isActiveValue,
  isEncoded,
  matchesFilter,
  parseBoundInput,
  parseFilterState,
  sortRows,
  withoutFilter,
  writeFilterState,
  type Column,
  type ColumnFilter,
  type BoundSpec,
  type EncodedFilter,
  type FilterState,
} from "./columnFilters";

interface Row {
  name: string | null;
  price: number | null;
  pct: number | null;
  hour: number | null;
  kind: "A" | "B";
  demand: "HIGH" | "MED" | "LOW";
  count: number | null;
}

const row = (overrides: Partial<Row> = {}): Row => ({ name: "Thing", price: 100, pct: null, hour: null, kind: "A", demand: "HIGH", count: 5, ...overrides });
const DEMAND_OPTIONS = (["HIGH", "MED", "LOW"] as const).map((value) => ({ value, label: value }));
const DEMAND_RANK = { LOW: 1, MED: 2, HIGH: 3 } as const;

const COLUMNS: readonly Column<Row>[] = [
  { key: "name", label: "Item", filters: [{ key: "q", label: "Item", type: "text", value: (r) => r.name }], sort: { value: (r) => r.name } },
  { key: "price", label: "Price", numeric: true, filters: [{ key: "price", label: "Price", type: "money", value: (r) => r.price }], sort: { value: (r) => r.price } },
  { key: "pct", label: "vs 7d", numeric: true, filters: [{ key: "pct", label: "vs 7d", type: "pct", value: (r) => r.pct }], sort: { value: (r) => r.pct, desc: true } },
  { key: "hour", label: "Best Buy", numeric: true, filters: [{ key: "buy", label: "Best Buy", type: "timing", hour: (r) => r.hour, pct: (r) => r.pct }], sort: { value: (r) => r.hour } },
  { key: "sell", label: "Best Sell", numeric: true, filters: [{ key: "sell", label: "Best Sell", type: "timing", hour: (r) => r.hour }] },
  { key: "kind", label: "Kind", filters: [{ key: "kind", label: "Kind", type: "select", options: [{ value: "A", label: "Alpha" }, { value: "B", label: "Beta" }], value: (r) => r.kind }], sort: { value: (r) => r.kind } },
  { key: "demand", label: "Demand", filters: [{ key: "demand", label: "Demand", type: "select", options: DEMAND_OPTIONS, value: (r) => r.demand }], sort: { value: (r) => DEMAND_RANK[r.demand], desc: true } },
  { key: "count", label: "Supply", numeric: true, filters: [{ key: "count", label: "Supply", type: "number", integer: true, value: (r) => r.count }], sort: { value: (r) => r.count } },
];
const spec = (key: string): ColumnFilter<Row> => COLUMNS.flatMap((c) => [...(c.filters ?? [])]).find((f) => f.key === key)!;
/** The bound-taking helpers take the narrower bound spec, so narrow a test column's filter to it. */
const bound = (key: string): BoundSpec => {
  const filter = spec(key);
  if (filter.type === "text" || filter.type === "select") throw new Error(`${key} is not a bound`);
  return filter;
};
/** The URL codec takes only filters that ride the URL, so narrow a test column's filter to that. */
const encoded = (key: string): EncodedFilter<Row> => {
  const filter = spec(key);
  if (filter.type === "text") throw new Error(`${key} is a text filter`);
  return filter;
};
const NOW = { nowUtcHour: 23 };

describe("isActiveValue / inRange", () => {
  test("a value is active when it narrows anything", () => {
    expect(isActiveValue(undefined)).toBe(false);
    expect(isActiveValue("")).toBe(false);
    expect(isActiveValue("  ")).toBe(false);
    expect(isActiveValue("lotus")).toBe(true);
    expect(isActiveValue([])).toBe(false);
    expect(isActiveValue(["A"])).toBe(true);
    expect(isActiveValue({ min: null, max: null })).toBe(false);
    expect(isActiveValue({ min: 0, max: null })).toBe(true); // zero is a bound
    expect(isActiveValue({ min: null, max: null, activeNow: true, hasTiming: false })).toBe(true);
  });

  test("a null value fails any bound; min above max is an empty set", () => {
    expect(inRange({ min: null, max: null }, null)).toBe(true);
    expect(inRange({ min: 1, max: null }, null)).toBe(false);
    expect(inRange({ min: null, max: 10 }, null)).toBe(false);
    expect(inRange({ min: 10, max: 20 }, 10)).toBe(true);
    expect(inRange({ min: 10, max: 20 }, 20)).toBe(true);
    expect(inRange({ min: 10, max: 20 }, 21)).toBe(false);
    expect(inRange({ min: 20, max: 10 }, 15)).toBe(false);
    expect(inRange({ min: 20, max: 10 }, 25)).toBe(false);
  });
});

describe("matchesFilter", () => {
  test("text: trimmed, case-insensitive substring; a null name never matches; blank = any", () => {
    expect(matchesFilter(spec("q"), "  thing ", row(), NOW)).toBe(true);
    expect(matchesFilter(spec("q"), "Thi", row({ name: "Something" }), NOW)).toBe(true);
    expect(matchesFilter(spec("q"), "thing", row({ name: null }), NOW)).toBe(false);
    expect(matchesFilter(spec("q"), "   ", row({ name: null }), NOW)).toBe(true);
  });

  test("money / number: bounds on the value, null excluded by any bound, integers only when asked", () => {
    expect(matchesFilter(spec("price"), { min: 100, max: null }, row({ price: 100 }), NOW)).toBe(true);
    expect(matchesFilter(spec("price"), { min: 101, max: null }, row({ price: 100 }), NOW)).toBe(false);
    expect(matchesFilter(spec("price"), { min: null, max: 50 }, row({ price: null }), NOW)).toBe(false);
    expect(matchesFilter(spec("count"), { min: 4.5, max: null }, row({ count: 5 }), NOW)).toBe(true);
    expect(matchesFilter(spec("count"), { min: null, max: null }, row({ count: null }), NOW)).toBe(true);
    expect(matchesFilter(spec("count"), { min: 1, max: null }, row({ count: null }), NOW)).toBe(false);
  });

  test("percent: negative bounds select discounts, positive ones spikes", () => {
    expect(matchesFilter(spec("pct"), { min: null, max: -15 }, row({ pct: -15 }), NOW)).toBe(true);
    expect(matchesFilter(spec("pct"), { min: null, max: -15 }, row({ pct: -14.9 }), NOW)).toBe(false);
    expect(matchesFilter(spec("pct"), { min: 20, max: null }, row({ pct: 25 }), NOW)).toBe(true);
    expect(matchesFilter(spec("pct"), { min: 20, max: null }, row({ pct: null }), NOW)).toBe(false);
  });

  test("select: any of the picked values, in any order; empty = any", () => {
    expect(matchesFilter(spec("kind"), ["A"], row({ kind: "A" }), NOW)).toBe(true);
    expect(matchesFilter(spec("kind"), ["B"], row({ kind: "A" }), NOW)).toBe(false);
    expect(matchesFilter(spec("kind"), ["B", "A"], row({ kind: "A" }), NOW)).toBe(true);
    expect(matchesFilter(spec("demand"), ["LOW", "HIGH"], row({ demand: "MED" }), NOW)).toBe(false);
    expect(matchesFilter(spec("demand"), [], row({ demand: "MED" }), NOW)).toBe(true);
  });

  test("timing: Active now follows the 3-hour window and wraps UTC midnight; Has timing drops the dashes", () => {
    const buy = spec("buy");
    // Window 22 covers 22, 23, 0.
    expect(matchesFilter(buy, { activeNow: true, hasTiming: false, min: null, max: null }, row({ hour: 22, pct: -3 }), { nowUtcHour: 23 })).toBe(true);
    expect(matchesFilter(buy, { activeNow: true, hasTiming: false, min: null, max: null }, row({ hour: 22, pct: -3 }), { nowUtcHour: 0 })).toBe(true);
    expect(matchesFilter(buy, { activeNow: true, hasTiming: false, min: null, max: null }, row({ hour: 22, pct: -3 }), { nowUtcHour: 1 })).toBe(false);
    expect(matchesFilter(buy, { activeNow: true, hasTiming: false, min: null, max: null }, row({ hour: null, pct: null }), { nowUtcHour: 23 })).toBe(false);
    // With a % accessor, timing means both halves (the cell shows a window only then).
    expect(matchesFilter(buy, { activeNow: false, hasTiming: true, min: null, max: null }, row({ hour: 22, pct: -3 }), NOW)).toBe(true);
    expect(matchesFilter(buy, { activeNow: false, hasTiming: true, min: null, max: null }, row({ hour: 22, pct: null }), NOW)).toBe(false);
    expect(matchesFilter(buy, { activeNow: false, hasTiming: true, min: null, max: null }, row({ hour: null, pct: null }), NOW)).toBe(false);
    // Without one (Deals), the window alone is timing.
    expect(matchesFilter(spec("sell"), { activeNow: false, hasTiming: true, min: null, max: null }, row({ hour: 5, pct: null }), NOW)).toBe(true);
    expect(matchesFilter(spec("sell"), { activeNow: false, hasTiming: true, min: null, max: null }, row({ hour: null }), NOW)).toBe(false);
  });

  test("timing delta bounds: Best Buy ≤ −10 %, Best Sell ≥ +10 %, null % excluded by a bound", () => {
    const buy = spec("buy");
    const bounds = { activeNow: false, hasTiming: false, min: null, max: -10 };
    expect(matchesFilter(buy, bounds, row({ hour: 22, pct: -10 }), NOW)).toBe(true);
    expect(matchesFilter(buy, bounds, row({ hour: 22, pct: -9.9 }), NOW)).toBe(false);
    expect(matchesFilter(buy, bounds, row({ hour: null, pct: null }), NOW)).toBe(false);
    const both = { activeNow: true, hasTiming: true, min: -20, max: -10 };
    expect(matchesFilter(buy, both, row({ hour: 22, pct: -15 }), { nowUtcHour: 0 })).toBe(true);
    expect(matchesFilter(buy, both, row({ hour: 22, pct: -15 }), { nowUtcHour: 5 })).toBe(false); // window closed
    expect(matchesFilter(buy, both, row({ hour: 22, pct: -25 }), { nowUtcHour: 0 })).toBe(false); // outside the bounds
  });
});

describe("filterRows / sortRows", () => {
  const ROWS = [
    row({ name: "Zul", price: 300, pct: 5, hour: 3, kind: "B", demand: "LOW", count: 1 }),
    row({ name: "Arthas", price: null, pct: -12, hour: null, kind: "A", demand: "MED", count: null }),
    row({ name: "arthas' tears", price: 100, pct: 20, hour: 22, kind: "A", demand: "HIGH", count: 7 }),
    row({ name: null, price: 50, pct: null, hour: null, kind: "B", demand: "HIGH", count: 3 }),
  ];

  test("no active filter → the same array; filters combine with AND", () => {
    expect(filterRows(ROWS, COLUMNS, {}, NOW)).toBe(ROWS);
    expect(filterRows(ROWS, COLUMNS, { q: "  " }, NOW)).toBe(ROWS);
    const both = filterRows(ROWS, COLUMNS, { q: "arthas", demand: ["HIGH", "MED"], count: { min: 2, max: null } }, NOW);
    expect(both.map((r) => r.name)).toEqual(["arthas' tears"]);
    expect(filterRows(ROWS, COLUMNS, { buy: { activeNow: true, hasTiming: true, min: null, max: null } }, NOW).map((r) => r.name)).toEqual(["arthas' tears"]); // 22–01 is open at 23:00; 03:00 is not
    expect(filterRows(ROWS, COLUMNS, { sell: { activeNow: true, hasTiming: false, min: null, max: null } }, { nowUtcHour: 0 }).map((r) => r.name)).toEqual(["arthas' tears"]);
  });

  test("sort: direction, null last either way, ties keep the collector's order, collated strings", () => {
    expect(sortRows(ROWS, COLUMNS, { key: "price", dir: "asc" }).map((r) => r.price)).toEqual([50, 100, 300, null]);
    expect(sortRows(ROWS, COLUMNS, { key: "price", dir: "desc" }).map((r) => r.price)).toEqual([300, 100, 50, null]);
    expect(sortRows(ROWS, COLUMNS, { key: "name", dir: "asc" }).map((r) => r.name)).toEqual(["Arthas", "arthas' tears", "Zul", null]); // case-insensitive, null name last
    expect(sortRows(ROWS, COLUMNS, { key: "demand", dir: "desc" }).map((r) => r.demand)).toEqual(["HIGH", "HIGH", "MED", "LOW"]); // the two HIGHs keep their order
    expect(sortRows(ROWS, COLUMNS, { key: "hour", dir: "asc" }).map((r) => r.hour)).toEqual([3, 22, null, null]);
    expect(sortRows(ROWS, COLUMNS, null)).toBe(ROWS);
    expect(sortRows(ROWS, COLUMNS, { key: "nope", dir: "asc" })).toBe(ROWS);
    expect(sortRows(ROWS, COLUMNS, { key: "sell", dir: "asc" })).toBe(ROWS); // a column without a sort spec
    expect(ROWS.map((r) => r.price)).toEqual([300, null, 100, 50]); // never mutated
  });
});

describe("chips", () => {
  test("describe filters the way the chips read; one chip per active filter in column order", () => {
    expect(describeFilter(spec("price"), { min: 50000, max: null })).toBe("≥ 5g 00s");
    expect(describeFilter(spec("price"), { min: null, max: 2500 })).toBe("≤ 25s");
    expect(describeFilter(spec("price"), { min: 1230, max: 160005 })).toBe("12s 30c – 16g 00s 05c");
    expect(describeFilter(spec("price"), { min: null, max: null })).toBeNull();
    expect(describeFilter(spec("pct"), { min: null, max: -15 })).toBe("≤ -15%");
    expect(describeFilter(spec("count"), { min: 50, max: null })).toBe("≥ 50");
    expect(describeFilter(spec("kind"), ["B", "A"])).toBe("Alpha, Beta"); // option order
    expect(describeFilter(spec("kind"), ["A"])).toBe("Alpha");
    expect(describeFilter(spec("kind"), ["Z"])).toBeNull(); // nothing that exists
    expect(describeFilter(spec("q"), " lotus ")).toBe("lotus");
    expect(describeFilter(spec("buy"), { activeNow: true, hasTiming: true, min: null, max: -10 })).toBe("Active now · Has timing · ≤ -10%");
    expect(describeFilter(spec("sell"), { activeNow: true, hasTiming: false, min: null, max: null })).toBe("Active now");
    expect(describeFilter(spec("buy"), { activeNow: false, hasTiming: false, min: 20, max: null })).toBe("≥ 20%");

    const state: FilterState = { pct: { min: null, max: -15 }, q: "lotus", count: { min: null, max: null } };
    expect(activeChips(COLUMNS, state).map((c) => `${c.filter.label}: ${c.text}`)).toEqual(["Item: lotus", "vs 7d: ≤ -15%"]);
    expect(withoutFilter({ ...state, kind: ["A"] }, "kind")).toEqual(state);
  });
});

describe("parseBoundInput / boundInputText", () => {
  test("money: WoW syntax, plain numbers as gold; a clear error otherwise", () => {
    expect(parseBoundInput(bound("price"), "")).toEqual({ value: null, error: null });
    expect(parseBoundInput(bound("price"), "2g 50s")).toEqual({ value: 25000, error: null });
    expect(parseBoundInput(bound("price"), "10")).toEqual({ value: 100000, error: null });
    expect(parseBoundInput(bound("price"), "5 g!").value).toBeNull();
    expect(parseBoundInput(bound("price"), "5 g!").error).toMatch(/Enter WoW money/);
    expect(parseBoundInput(bound("price"), "-5g").error).toMatch(/Enter WoW money/);
  });

  test("numbers: decimals allowed unless integer; percent may be negative; junk is an error", () => {
    expect(parseBoundInput(bound("pct"), "-15")).toEqual({ value: -15, error: null });
    expect(parseBoundInput(bound("pct"), "2.5")).toEqual({ value: 2.5, error: null });
    expect(parseBoundInput(bound("count"), "2.5")).toEqual({ value: null, error: "Enter a whole number." });
    expect(parseBoundInput(bound("count"), "12")).toEqual({ value: 12, error: null });
    expect(parseBoundInput(bound("count"), "1e5").error).toBe("Enter a number.");
    expect(parseBoundInput(bound("count"), "abc").error).toBe("Enter a number.");
    expect(parseBoundInput(bound("count"), "Infinity").error).toBe("Enter a number.");
    expect(parseBoundInput(bound("pct"), "-15%").error).toBe("Enter a number."); // a % sign never parses: the input must reopen bare
    // An integer past 2^53 would silently round, and a value that only prints as `1e-7` could never be read back or reopened.
    expect(parseBoundInput(bound("count"), "9007199254740993")).toEqual({ value: null, error: "That number is too large." });
    expect(parseBoundInput(bound("count"), "1000000000000000000000").error).toBe("That number is too large.");
    expect(parseBoundInput(bound("pct"), "0.0000001")).toEqual({ value: null, error: "That number is too small." });
    expect(parseBoundInput(bound("pct"), "-0.0000001").error).toBe("That number is too small.");
    const wholeNonNeg: BoundSpec = { type: "number", integer: true, nonNegative: true };
    expect(parseBoundInput(wholeNonNeg, "-5")).toEqual({ value: null, error: "Enter 0 or above." });
    expect(parseBoundInput(wholeNonNeg, "-0")).toEqual({ value: null, error: "Enter 0 or above." });
    expect(parseBoundInput(wholeNonNeg, "0")).toEqual({ value: 0, error: null });
    expect(parseBoundInput(wholeNonNeg, "250")).toEqual({ value: 250, error: null });
  });

  test("existing bounds open in the input as text that parses straight back", () => {
    expect(boundInputText(bound("price"), 25000)).toBe("2g 50s");
    expect(boundInputText(bound("price"), null)).toBe("");
    expect(boundInputText(bound("pct"), -15)).toBe("-15");
    expect(boundInputText(bound("count"), 50)).toBe("50");
  });
});

describe("URL codec", () => {
  // A text filter never rides the URL (Market's search is `q`), so the codec only ever sees the other kinds.
  const FILTERS = COLUMNS.flatMap((c) => [...(c.filters ?? [])]).filter(isEncoded);

  test("every filter type but text round-trips through query parameters in canonical form", () => {
    const state: FilterState = {
      price: { min: 50000, max: 250000 },
      pct: { min: null, max: -15 },
      buy: { activeNow: true, hasTiming: true, min: -20, max: -10 },
      sell: { activeNow: true, hasTiming: false, min: null, max: null },
      kind: ["B", "A"],
      demand: ["LOW", "HIGH"],
      count: { min: 50, max: null },
    };
    const params = new URLSearchParams();
    writeFilterState(params, FILTERS, state);
    expect(params.toString()).toBe(
      "price_min=50000&price_max=250000&pct_max=-15&buy_now=1&buy_has=1&buy_min=-20&buy_max=-10&sell_now=1&kind=A%2CB&demand=HIGH%2CLOW&count_min=50", // picks in canonical option order
    );
    expect(parseFilterState(params, FILTERS)).toEqual({ ...state, kind: ["A", "B"], demand: ["HIGH", "LOW"] });
    // Inactive and absent values write nothing.
    const empty = new URLSearchParams();
    writeFilterState(empty, FILTERS, { price: { min: null, max: null }, kind: [], buy: { activeNow: false, hasTiming: false, min: null, max: null } });
    expect(empty.toString()).toBe("");
  });

  test("malformed parameters are ignored: junk numbers, unknown options, flags other than 1, decimals on integers, values past 2^53 or too small to print", () => {
    const params = new URLSearchParams("price_min=5g&price_max=1.5&pct_min=abc&pct_max=-15&buy_now=true&buy_has=1&buy_min=1e5&sell_now=1&kind=B,Z,A&demand=HIGH&count_min=2.5&count_max=9007199254740993&nope_min=5");
    expect(parseFilterState(params, FILTERS)).toEqual({ pct: { min: null, max: -15 }, buy: { activeNow: false, hasTiming: true, min: null, max: null }, sell: { activeNow: true, hasTiming: false, min: null, max: null }, kind: ["A", "B"], demand: ["HIGH"] }); // `B,Z,A` → the two that exist, in option order
    // A filter that decodes to nothing is left out, and `0` is a real bound.
    expect(parseFilterState(new URLSearchParams("buy_now=0&buy_has=0&count_min=0"), FILTERS)).toEqual({ count: { min: 0, max: null } });
    // A bound that only prints as `1e-7` could not be written back, so it is not read either.
    expect(parseFilterState(new URLSearchParams("pct_min=0.0000001&pct_max=-0.0000001"), FILTERS)).toEqual({});
    expect(parseFilterState(new URLSearchParams(""), FILTERS)).toEqual({});
    const nonNegFilter: EncodedFilter<Row> = { key: "skill", label: "Skill", type: "number", integer: true, nonNegative: true, value: (r) => r.count };
    expect(parseFilterState(new URLSearchParams("skill_min=-5&skill_max=-0"), [nonNegFilter])).toEqual({});
    expect(parseFilterState(new URLSearchParams("skill_min=0&skill_max=300"), [nonNegFilter])).toEqual({ skill: { min: 0, max: 300 } });
  });

  test("the parameter keys a filter owns — and a text filter owns none", () => {
    expect(FILTERS.map((filter) => filter.key)).not.toContain("q");
    expect(filterParamKeys(encoded("price"))).toEqual(["price_min", "price_max"]);
    expect(filterParamKeys(encoded("pct"))).toEqual(["pct_min", "pct_max"]);
    expect(filterParamKeys(encoded("count"))).toEqual(["count_min", "count_max"]);
    expect(filterParamKeys(encoded("kind"))).toEqual(["kind"]);
    expect(filterParamKeys(encoded("buy"))).toEqual(["buy_now", "buy_has", "buy_min", "buy_max"]);
    expect(filterParamKeys(encoded("sell"))).toEqual(["sell_now", "sell_has"]); // no % accessor → no bounds
  });
});
