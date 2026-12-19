import { describe, expect, test } from "vitest";
import { formatMoney, parseMoney } from "./money";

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
