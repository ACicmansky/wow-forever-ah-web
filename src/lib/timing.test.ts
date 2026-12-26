import { afterEach, describe, expect, test } from "vitest";
import type { Bar } from "../types/ah";
import type { WindowStat } from "./timing";
import { betterPair, computeBestTimes, exactMedian, hourlyProfile, localWindow, ringDistance, round1, timeZoneLabel } from "./timing";

const DAY = 86_400;
const HOUR = 3_600;
const FIRST_DAY = 20_000; // epoch day; every timestamp below is whole hours on UTC days

type PriceAt = (day: number, utcHour: number) => number | null; // null → no bar that hour

/** Hourly `[ts, min, low30, med, supply, sold, relist]` bars; `viaMin` leaves low30 at 0 so the price comes from min. */
function barsFor(days: number, priceAt: PriceAt, viaMin = false): { bars: Bar[]; timestamps: number[] } {
  const timestamps: number[] = [];
  const bars: Bar[] = [];
  for (let day = 0; day < days; day++) {
    for (let hour = 0; hour < 24; hour++) {
      const price = priceAt(day, hour);
      if (price === null) continue;
      timestamps.push((FIRST_DAY + day) * DAY + hour * HOUR);
      const priced = viaMin ? 0 : price;
      bars.push([timestamps.length - 1, price, priced, price, 10, 1, 0]);
    }
  }
  return { bars, timestamps };
}

/** Cheap 03–05 UTC, dear 15–17 UTC, 10g otherwise. */
const diurnal: PriceAt = (_day, hour) => (hour >= 3 && hour <= 5 ? 8_500 : hour >= 15 && hour <= 17 ? 12_500 : 10_000);

const stat = (overrides: Partial<WindowStat>): WindowStat => ({ hour: 0, median: 0, pct: 0, count: 0, days: 0, ...overrides });

describe("exactMedian / round1 / ringDistance", () => {
  test("exact median averages the two middle values on an even count and is NaN when empty", () => {
    expect(exactMedian([3, 1, 2])).toBe(2);
    expect(exactMedian([4, 1, 3, 2])).toBe(2.5);
    expect(exactMedian([7])).toBe(7);
    expect(exactMedian([2124, 2123, 2123, 2124])).toBe(2123.5); // the exporter's x.5 medians
    expect(exactMedian([])).toBeNaN();
  });

  test("round1 matches Python's round(x, 1) on near-ties and never returns -0", () => {
    expect(round1(1.45)).toBe(1.4); // Math.round(x * 10) / 10 would say 1.5
    expect(round1(0.15)).toBe(0.1);
    expect(round1(-0.04)).toBe(0);
    expect(Object.is(round1(-0.04), -0)).toBe(false);
    expect(round1(-14.26)).toBe(-14.3);
    expect(round1(25)).toBe(25);
  });

  test("ring distance is the shorter way round the 24-hour clock", () => {
    expect(ringDistance(2, 14)).toBe(12);
    expect(ringDistance(22, 1)).toBe(3);
    expect(ringDistance(1, 22)).toBe(3);
    expect(ringDistance(23, 0)).toBe(1);
    expect(ringDistance(5, 5)).toBe(0);
  });
});

describe("computeBestTimes", () => {
  test("seven days with a UTC 03–05 trough and a 15–17 peak: buy window 02, sell window 14, both at ±15/25%", () => {
    const { bars, timestamps } = barsFor(7, diurnal);
    const result = computeBestTimes(bars, timestamps);
    expect(result).toEqual({
      status: "ok",
      validBars: 168,
      days: 7,
      overallMed: 10_000,
      // Window 02 = {02, 03, 04} has median 8,500 like 03 and 04; the tie-break takes the lowest start hour.
      buy: { hour: 2, median: 8_500, pct: -15, count: 21, days: 7 },
      sell: { hour: 14, median: 12_500, pct: 25, count: 21, days: 7 },
    });
  });

  test("the price is low30 when positive, otherwise min; unpriced bars are ignored", () => {
    const viaMin = barsFor(7, diurnal, true);
    expect(computeBestTimes(viaMin.bars, viaMin.timestamps)).toMatchObject({ status: "ok", validBars: 168, buy: { hour: 2 }, sell: { hour: 14 } });

    const { bars, timestamps } = barsFor(8, (day, hour) => (day === 7 ? 0 : diurnal(day, hour)));
    const withDeadDay = computeBestTimes(bars, timestamps);
    expect(withDeadDay.validBars).toBe(168);
    expect(withDeadDay.days).toBe(7);
    expect(withDeadDay).toMatchObject({ status: "ok", buy: { hour: 2 }, sell: { hour: 14 } });
  });

  test("fewer than 24 priced bars is too-few-bars, even across many days", () => {
    const { bars, timestamps } = barsFor(8, (_day, hour) => (hour === 3 || hour === 15 ? 10_000 : null)); // 16 bars over 8 days
    const result = computeBestTimes(bars, timestamps);
    expect(result).toMatchObject({ status: "too-few-bars", validBars: 16, buy: null, sell: null, overallMed: null });
    expect(computeBestTimes([], [])).toMatchObject({ status: "too-few-bars", validBars: 0, days: 0 });
  });

  test("24+ bars on fewer than 3 UTC days is too-few-days", () => {
    const { bars, timestamps } = barsFor(2, diurnal); // 48 bars, 2 days
    expect(computeBestTimes(bars, timestamps)).toMatchObject({ status: "too-few-days", validBars: 48, days: 2, buy: null, sell: null });
  });

  test("a flat price is flat: no windows, but the overall median is kept", () => {
    const { bars, timestamps } = barsFor(7, () => 10_000);
    expect(computeBestTimes(bars, timestamps)).toEqual({ status: "flat", validBars: 168, days: 7, overallMed: 10_000, buy: null, sell: null });
  });

  test("a spread under 3% of the overall median is flat too", () => {
    const { bars, timestamps } = barsFor(7, (_day, hour) => (hour >= 3 && hour <= 5 ? 9_900 : hour >= 15 && hour <= 17 ? 10_100 : 10_000));
    expect(computeBestTimes(bars, timestamps)).toMatchObject({ status: "flat", overallMed: 10_000 }); // 2% < 3%
    const { bars: wide, timestamps: wideTs } = barsFor(7, (_day, hour) => (hour >= 3 && hour <= 5 ? 9_700 : hour >= 15 && hour <= 17 ? 10_300 : 10_000));
    expect(computeBestTimes(wide, wideTs)).toMatchObject({ status: "ok" }); // a 6% spread clears the 3% bar
  });

  test("a window needs ≥ 4 bars across ≥ 2 days: a trough seen on one day, or twice on two days, is not a buy window", () => {
    const base: PriceAt = (_day, hour) => (hour >= 3 && hour <= 5 ? null : 10_000); // the trough hours have no bars…
    const oneDay = barsFor(7, (day, hour) => (day === 0 && hour >= 3 && hour <= 5 ? 5_000 : base(day, hour))); // …except a single day
    expect(computeBestTimes(oneDay.bars, oneDay.timestamps)).toMatchObject({ status: "flat" });

    const twoSingles = barsFor(7, (day, hour) => (day <= 1 && hour === 3 ? 5_000 : base(day, hour))); // 2 bars, 2 days
    expect(computeBestTimes(twoSingles.bars, twoSingles.timestamps)).toMatchObject({ status: "flat" });

    const twoPairs = barsFor(7, (day, hour) => (day <= 1 && (hour === 3 || hour === 4) ? 5_000 : base(day, hour))); // 4 bars, 2 days
    expect(computeBestTimes(twoPairs.bars, twoPairs.timestamps)).toMatchObject({ status: "ok", buy: { hour: 3, median: 5_000, count: 4, days: 2 } });
  });

  test("windows may wrap past midnight but never overlap: a 22:00 buy window pairs with a 01:00 sell window", () => {
    const { bars, timestamps } = barsFor(7, (_day, hour) => (hour === 22 ? 9_000 : hour === 23 || hour === 0 ? 8_000 : hour === 1 || hour === 2 ? 13_000 : 10_000));
    // Windows 23 and 0 overlap (distance 2) and 22 vs 0 (distance 2) too, so only 22 → 01 clears the gap.
    const result = computeBestTimes(bars, timestamps);
    expect(result).toMatchObject({ status: "ok", buy: { hour: 22, median: 8_000 }, sell: { hour: 1, median: 13_000 } });
  });

  test("bars whose ts_idx points outside timestamps are skipped", () => {
    const { bars, timestamps } = barsFor(7, diurnal);
    bars.push([999, 1, 1, 1, 1, 1, 1] as Bar);
    expect(computeBestTimes(bars, timestamps)).toMatchObject({ status: "ok", validBars: 168 });
  });
});

describe("betterPair tie-breaks", () => {
  const pair = (buyMedian: number, sellMedian: number, buyHour = 2, sellHour = 14, count = 10) => ({
    buy: stat({ hour: buyHour, median: buyMedian, count }),
    sell: stat({ hour: sellHour, median: sellMedian, count }),
  });

  test("larger spread wins, then lower buy median, more bars, lower buy hour, lower sell hour, else keeps the incumbent", () => {
    expect(betterPair(pair(80, 140), pair(90, 120))).toBe(true); // 60 > 30
    expect(betterPair(pair(90, 120), pair(80, 140))).toBe(false);
    expect(betterPair(pair(80, 130), pair(90, 140))).toBe(true); // 50 = 50, lower buy median
    expect(betterPair(pair(90, 140), pair(80, 130))).toBe(false);
    expect(betterPair(pair(80, 130, 2, 14, 12), pair(80, 130, 2, 14, 10))).toBe(true); // 24 > 20 bars
    expect(betterPair(pair(80, 130, 1, 15), pair(80, 130, 2, 14))).toBe(true); // lower buy hour
    expect(betterPair(pair(80, 130, 2, 13), pair(80, 130, 2, 14))).toBe(true); // lower sell hour
    expect(betterPair(pair(80, 130, 2, 14), pair(80, 130, 2, 14))).toBe(false);
  });
});

describe("hourlyProfile", () => {
  test("buckets the median effective price per hour 00..23 with the delta vs the overall median and the bar count", () => {
    const { bars, timestamps } = barsFor(2, diurnal);
    const profile = hourlyProfile(bars, timestamps, (ts) => (ts / HOUR) % 24); // UTC hours
    expect(profile).toHaveLength(24);
    expect(profile[3]).toEqual({ hour: 3, median: 8_500, pct: -15, count: 2 });
    expect(profile[16]).toEqual({ hour: 16, median: 12_500, pct: 25, count: 2 });
    expect(profile[12]).toEqual({ hour: 12, median: 10_000, pct: 0, count: 2 });
    const shifted = hourlyProfile(bars, timestamps, (ts) => ((ts / HOUR) % 24) + 2); // a viewer two hours east
    expect(shifted[5]).toMatchObject({ median: 8_500, count: 2 });
    expect(shifted[3]).toMatchObject({ median: 10_000, count: 2 });
  });

  test("hours without bars are null, and so is everything for an empty shard", () => {
    const { bars, timestamps } = barsFor(3, (_day, hour) => (hour === 4 ? 7_000 : null));
    expect(hourlyProfile(bars, timestamps, (ts) => (ts / HOUR) % 24)[4]).toEqual({ hour: 4, median: 7_000, pct: 0, count: 3 });
    expect(hourlyProfile(bars, timestamps, (ts) => (ts / HOUR) % 24)[5]).toEqual({ hour: 5, median: null, pct: null, count: 0 });
    expect(hourlyProfile([], [])).toEqual(expect.arrayContaining([expect.objectContaining({ hour: 0, median: null, pct: null, count: 0 })]));
  });
});

describe("local time rendering", () => {
  const originalTz = process.env.TZ;
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });

  test("a UTC start hour becomes a 3-hour window on the viewer's clock, following that day's DST rule", () => {
    process.env.TZ = "Europe/Berlin";
    const january = new Date("2026-01-15T12:00:00Z");
    const july = new Date("2026-07-15T12:00:00Z");
    expect(localWindow(3, january)).toEqual({ label: "04:00–07:00", startHour: 4 }); // CET
    expect(localWindow(3, july)).toEqual({ label: "05:00–08:00", startHour: 5 }); // CEST
    expect(localWindow(23, january)).toEqual({ label: "00:00–03:00", startHour: 0 }); // wraps past midnight
    process.env.TZ = "UTC";
    expect(localWindow(3, january).label).toBe("03:00–06:00");
  });

  test("DST transition days keep a 3-hour span matching the reference offset and preserve ringDistance", () => {
    process.env.TZ = "Europe/Berlin";
    const springForward = new Date("2026-03-29T12:00:00Z"); // UTC+2
    expect(timeZoneLabel(springForward)).toBe("UTC+2");
    expect(localWindow(0, springForward)).toEqual({ label: "02:00–05:00", startHour: 2 });

    const fallBack = new Date("2026-10-25T12:00:00Z"); // UTC+1
    expect(timeZoneLabel(fallBack)).toBe("UTC+1");
    expect(localWindow(0, fallBack)).toEqual({ label: "01:00–04:00", startHour: 1 });
    expect(localWindow(1, fallBack)).toEqual({ label: "02:00–05:00", startHour: 2 });
    expect(localWindow(3, fallBack)).toEqual({ label: "04:00–07:00", startHour: 4 });
    expect(ringDistance(localWindow(0, fallBack).startHour, localWindow(3, fallBack).startHour)).toBe(3);
  });

  test("half-hour zones keep their minutes and hourlyProfile aligns 1:1 with computeBestTimes windows", () => {
    const ref = new Date("2026-01-15T12:00:00Z");
    // Snapshots taken at :40 past each UTC hour (03:40–05:40 UTC trough, 15:40–17:40 UTC peak).
    const timestamps: number[] = [];
    const bars: Bar[] = [];
    for (let day = 0; day < 7; day++) {
      for (let hour = 0; hour < 24; hour++) {
        timestamps.push((FIRST_DAY + day) * DAY + hour * HOUR + 40 * 60);
        const price = hour >= 3 && hour <= 5 ? 8_500 : hour >= 15 && hour <= 17 ? 12_500 : 10_000;
        bars.push([timestamps.length - 1, price, price, price, 10, 1, 0]);
      }
    }
    const times = computeBestTimes(bars, timestamps);
    expect(times.status).toBe("ok");

    for (const [tz, expectedBuyLabel, expectedBuyStart] of [
      ["Asia/Kolkata", "08:30–11:30", 8],
      ["America/St_Johns", "23:30–02:30", 23],
    ] as const) {
      process.env.TZ = tz;
      expect(localWindow(3, ref), tz).toEqual({ label: expectedBuyLabel, startHour: expectedBuyStart });
      const profile = hourlyProfile(bars, timestamps, undefined, ref);
      const troughStart = localWindow(3, ref).startHour;
      for (const offset of [0, 1, 2]) {
        expect(profile[(troughStart + offset) % 24]!.median, `${tz} +${offset}`).toBe(8_500);
      }
      expect(profile[(troughStart + 3) % 24]!.median, `${tz} +3`).toBe(10_000);
    }
  });

  test("the zone label reads like UTC+1 / UTC+5:30 / UTC", () => {
    for (const [tz, pattern] of [
      ["Europe/Berlin", /^UTC[+-][12]$/],
      ["Asia/Kolkata", /^UTC\+5:30$/],
      ["UTC", /^UTC$/],
      ["America/St_Johns", /^UTC-[23]:30$/],
    ] as const) {
      process.env.TZ = tz;
      expect(timeZoneLabel(), tz).toMatch(pattern);
    }
  });
});
