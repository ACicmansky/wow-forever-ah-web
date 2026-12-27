import { describe, expect, test } from "vitest";
import { formatMoney, parseMoney, parseMoneyInput } from "./money";

describe("formatMoney", () => {
  test.each([
    [0, "0c"],
    [5, "5c"],
    [100, "1s"],
    [105, "1s 05c"],
    [1850, "18s 50c"],
    [160000, "16g 00s"],
    [160005, "16g 00s 05c"],
    [15000, "1g 50s"],
    [99999999, "9999g 99s 99c"],
    [123456789, "12345g 67s 89c"],
    [-5, "-5c"],
    [-1850, "-18s 50c"],
    [-21005, "-2g 10s 05c"],
    [-0.4, "0c"],
    [1234.6, "12s 35c"], // medians can be x.5
  ])("%i copper → %s", (copper, text) => {
    expect(formatMoney(copper)).toBe(text);
  });

  test.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])("refuses %s", (value) => {
    expect(() => formatMoney(value)).toThrow(RangeError);
  });
});

describe("parseMoney", () => {
  test.each([
    ["16g", 160000],
    ["1g50s", 15000],
    ["7s50c", 750],
    ["500", 500],
    ["0", 0],
    ["16g 00s 05c", 160005],
    [" 1 g 50 s ", 15000],
    ["1G5C", 10005],
    ["-2g", -20000],
    ["-500", -500],
    ["0c", 0],
  ])("%s → %i copper", (text, copper) => {
    expect(parseMoney(text)).toBe(copper);
  });

  test.each(["", "abc", "g", "1.5g", "1,5g", "50s1g", "1g2s3c4", "1g-50s", "1gg", "1 g!", "12g 3", "--5"])("%j is invalid", (text) => {
    expect(parseMoney(text)).toBeNull();
  });

  test("format → parse round-trips", () => {
    for (const copper of [0, 1, 99, 100, 101, 9999, 10000, 12345, 160005, 99999999, -21005, -1]) {
      expect(parseMoney(formatMoney(copper))).toBe(copper);
    }
  });
});

describe("parseMoneyInput (filter boxes)", () => {
  test.each([
    ["5g", 50000],
    ["2g 50s", 25000],
    ["50s", 5000],
    ["12s 30c", 1230],
    ["500c", 500],
    ["250c", 250],
    ["1.5g", 15000], // fractional units
    ["1g50s", 15000],
    ["1g 99s 99c", 19999],
    [" 5 G ", 50000], // case and spacing do not matter
    ["100s", 10000], // a unit over 99 simply adds up
    ["10", 100000], // a plain number is gold, unlike parseMoney
    ["0.5", 5000],
    ["0", 0],
    ["10.25", 102500],
  ])("%s → %i copper", (text, copper) => {
    expect(parseMoneyInput(text)).toBe(copper);
  });

  test("rounds to the nearest copper and formatMoney output parses straight back", () => {
    expect(parseMoneyInput("12.5c")).toBe(13);
    expect(parseMoneyInput("0.0049g")).toBe(49);
    expect(parseMoneyInput("0.00005g")).toBe(1);
    for (const copper of [1, 100, 105, 1850, 15000, 160000, 160005]) expect(parseMoneyInput(formatMoney(copper)), formatMoney(copper)).toBe(copper);
  });

  test.each(["", "-5g", "-0.5", "abc", "g", "1e5g", "50s1g", "1g2s3c4", "1g-50s", "1g 2g", "1gg", "1.5.5g", ".5g", "5.g", "1,5g", "1 g!", "١٢g"])("%j is invalid (negative, malformed, out of order)", (text) => {
    expect(parseMoneyInput(text)).toBeNull();
  });

  test("past the safe-integer range → null instead of a lossy number", () => {
    expect(parseMoneyInput("900719925474g")).toBe(9007199254740000); // 9_007_199_254_740_000 < MAX_SAFE_INTEGER
    expect(parseMoneyInput("900719925475g")).toBeNull();
    expect(parseMoneyInput("99999999999999999999")).toBeNull();
    expect(parseMoneyInput("1e400g")).toBeNull();
  });
});
