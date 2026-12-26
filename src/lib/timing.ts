/**
 * Best time to buy / sell — the web twin of the exporter's timing pass (`wow-forever-config` →
 * `tools/ah_web_export.py`), so Item Detail can compute it from a live shard and the catalog's
 * `best_*` columns stay reproducible. Effective price = `low30 > 0 ? low30 : min`; bars at or below
 * zero are ignored. All hours the exporter stores are UTC; the `local*` helpers render them in the
 * viewer's clock.
 */
import type { Bar } from "../types/ah";

export const WINDOW_HOURS = 3;
export const MIN_VALID_BARS = 24;
export const MIN_DAYS = 3; // distinct UTC days
export const MIN_WINDOW_BARS = 4;
export const MIN_WINDOW_DAYS = 2;
export const MIN_WINDOW_GAP = 3; // start hours this far apart on the 24-hour ring → the windows never overlap
export const MIN_SPREAD_PCT = 3.0;

/** A 3-hour window's priced bars. `hour` is its UTC start hour. */
export interface WindowStat {
  hour: number;
  median: number; // copper
  pct: number; // vs the overall median, 1 decimal
  count: number;
  days: number;
}

export type BestTimesStatus = "ok" | "too-few-bars" | "too-few-days" | "flat";

export interface BestTimes {
  status: BestTimesStatus;
  validBars: number;
  days: number;
  overallMed: number | null; // null only when there are no priced bars
  buy: WindowStat | null; // null when the timing is flat or under-sampled
  sell: WindowStat | null;
}

/** One offset-shifted hour slot of the 24-hour intraday profile; `median` / `pct` are null when no bar lands in it. */
export interface HourStat {
  hour: number; // 0..23, matching `localWindow(utcHour, ref).startHour`
  median: number | null;
  pct: number | null;
  count: number;
}

interface Point {
  ts: number;
  price: number;
  day: number;
  hour: number; // UTC
}

/** Exact median: the middle value, or the mean of the two middle values on an even count (Python's `statistics.median`). */
export function exactMedian(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  if (sorted.length % 2) return sorted[mid]!;
  return sorted.length === 0 ? Number.NaN : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** One decimal like Python's `round(x, 1)`: correctly rounded, so `1.45` → `1.4` (only exact binary ties differ: half up here, half even in Python); never `-0`. */
export function round1(x: number): number {
  const rounded = Number(x.toFixed(1));
  return rounded === 0 ? 0 : rounded;
}

/** Smaller of the two ways round the 24-hour ring between two hours. */
export const ringDistance = (a: number, b: number): number => Math.min((b - a + 24) % 24, (a - b + 24) % 24);

/** Whether the 3-hour window starting at `startHour` (UTC hour 0..23) covers `utcHour`; 22 covers 22, 23 and 0. */
export function inUtcWindow(utcHour: number, startHour: number): boolean {
  if (!Number.isInteger(startHour) || startHour < 0 || startHour > 23) return false;
  return (((utcHour - startHour) % 24) + 24) % 24 < WINDOW_HOURS;
}

/** A candidate (buy, sell) pair of windows. */
export interface WindowPair {
  buy: WindowStat;
  sell: WindowStat;
}

/** Whether `next` beats `best`: larger sell − buy spread, then lower buy median, more bars, lower buy hour, lower sell hour. */
export function betterPair(next: WindowPair, best: WindowPair): boolean {
  const spread = next.sell.median - next.buy.median;
  const bestSpread = best.sell.median - best.buy.median;
  if (spread !== bestSpread) return spread > bestSpread;
  if (next.buy.median !== best.buy.median) return next.buy.median < best.buy.median;
  const count = next.buy.count + next.sell.count;
  const bestCount = best.buy.count + best.sell.count;
  if (count !== bestCount) return count > bestCount;
  return next.buy.hour !== best.buy.hour ? next.buy.hour < best.buy.hour : next.sell.hour < best.sell.hour;
}

const pctOf = (price: number, overallMed: number): number => round1(((price - overallMed) / overallMed) * 100);

function pricedPoints(bars: readonly Bar[], timestamps: readonly number[]): Point[] {
  const points: Point[] = [];
  for (const bar of bars) {
    const ts = timestamps[bar[0]];
    if (ts === undefined) continue;
    const price = bar[2] > 0 ? bar[2] : bar[1];
    if (!(price > 0)) continue;
    points.push({ ts, price, day: Math.floor(ts / 86400), hour: ((Math.floor(ts / 3600) % 24) + 24) % 24 });
  }
  return points;
}

function empty(status: BestTimesStatus, points: Point[], overallMed: number | null): BestTimes {
  return { status, validBars: points.length, days: new Set(points.map((p) => p.day)).size, overallMed, buy: null, sell: null };
}

/**
 * The exporter's timing pass: needs ≥ 24 priced bars across ≥ 3 UTC days; every 3-hour window with
 * ≥ 4 bars across ≥ 2 days is a candidate; the non-overlapping (buy, sell) pair with the largest
 * `sellMed - buyMed` wins (ties: lower buy median, more bars, lower buy hour, lower sell hour), and a
 * spread under 3% of the overall median is "flat".
 */
export function computeBestTimes(bars: readonly Bar[], timestamps: readonly number[]): BestTimes {
  const points = pricedPoints(bars, timestamps);
  if (points.length < MIN_VALID_BARS) return empty("too-few-bars", points, null);
  if (new Set(points.map((p) => p.day)).size < MIN_DAYS) return empty("too-few-days", points, null);
  const overallMed = exactMedian(points.map((p) => p.price));

  // Each bar belongs to the windows starting at its own hour, one hour earlier, and two hours earlier.
  const prices: number[][] = Array.from({ length: 24 }, () => []);
  const days: Set<number>[] = Array.from({ length: 24 }, () => new Set());
  for (const p of points) {
    for (const h of [p.hour, (p.hour + 23) % 24, (p.hour + 22) % 24]) {
      prices[h]!.push(p.price);
      days[h]!.add(p.day);
    }
  }
  const candidates: WindowStat[] = [];
  for (let hour = 0; hour < 24; hour++) {
    const windowPrices = prices[hour]!;
    if (windowPrices.length < MIN_WINDOW_BARS || days[hour]!.size < MIN_WINDOW_DAYS) continue;
    const median = exactMedian(windowPrices);
    candidates.push({ hour, median, pct: pctOf(median, overallMed), count: windowPrices.length, days: days[hour]!.size });
  }

  let best: WindowPair | null = null;
  for (const b of candidates) {
    for (const s of candidates) {
      if (ringDistance(b.hour, s.hour) >= MIN_WINDOW_GAP && (!best || betterPair({ buy: b, sell: s }, best))) best = { buy: b, sell: s };
    }
  }
  if (!best || ((best.sell.median - best.buy.median) / overallMed) * 100 < MIN_SPREAD_PCT) return empty("flat", points, overallMed);
  return { status: "ok", validBars: points.length, days: new Set(points.map((p) => p.day)).size, overallMed, ...best };
}

const DAY_MINUTES = 24 * 60;

function offsetMinutes(ref: Date): number {
  const offset = -ref.getTimezoneOffset();
  return offset === 0 ? 0 : offset;
}

/** Fractional-hour minute offset `0..59` on the viewer's clock at `ref` (e.g. `30` for UTC+5:30 and UTC-3:30). */
export function localMinuteOffset(ref: Date = new Date()): number {
  const offset = offsetMinutes(ref);
  return ((offset % 60) + 60) % 60;
}

/** Offset-shifted UTC hour `0..23` matching `localWindow(utcHour, ref).startHour`. */
export function localHour(ts: number, ref: Date = new Date()): number {
  const utcHour = ((Math.floor(ts / 3600) % 24) + 24) % 24;
  return (((utcHour + Math.floor(offsetMinutes(ref) / 60)) % 24) + 24) % 24;
}

/** Median effective price per offset-shifted hour 00..23 (`hourOf` is injectable for tests; defaults to `localHour(ts, ref)`). */
export function hourlyProfile(
  bars: readonly Bar[],
  timestamps: readonly number[],
  hourOf?: (ts: number) => number,
  ref: Date = new Date(),
): HourStat[] {
  const resolveHour = hourOf ?? ((ts: number) => localHour(ts, ref));
  const points = pricedPoints(bars, timestamps);
  const overallMed = points.length > 0 ? exactMedian(points.map((p) => p.price)) : null;
  const buckets: number[][] = Array.from({ length: 24 }, () => []);
  for (const p of points) buckets[((resolveHour(p.ts) % 24) + 24) % 24]!.push(p.price);
  return buckets.map((bucket, hour) => {
    const median = bucket.length > 0 ? exactMedian(bucket) : null;
    return { hour, median, pct: median !== null && overallMed !== null ? pctOf(median, overallMed) : null, count: bucket.length };
  });
}

function formatClockMin(minutes: number): string {
  const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
  const mm = String(minutes % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

export interface LocalWindow {
  label: string; // "04:00–07:00" (minutes show for half-hour zones: "05:30–08:30")
  startHour: number; // local hour the window starts in, 0..23
}

/**
 * A UTC start hour as a 3-hour window on the viewer's clock using `ref`'s current UTC offset,
 * so every window stays 3 hours even on DST transition days and fractional-hour zones keep their minutes.
 */
export function localWindow(utcStartHour: number, ref: Date = new Date()): LocalWindow {
  const startMin = (((utcStartHour * 60 + offsetMinutes(ref)) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  const endMin = (startMin + WINDOW_HOURS * 60) % DAY_MINUTES;
  return { label: `${formatClockMin(startMin)}–${formatClockMin(endMin)}`, startHour: Math.floor(startMin / 60) };
}

/** The viewer's zone as a short offset label: `UTC+1`, `UTC+5:30`, or `UTC`. */
export function timeZoneLabel(ref: Date = new Date()): string {
  try {
    const name = new Intl.DateTimeFormat(undefined, { timeZoneName: "shortOffset" })
      .formatToParts(ref)
      .find((part) => part.type === "timeZoneName")?.value;
    return name ? name.replace(/^GMT[+-]0$/, "UTC").replace(/^GMT/, "UTC") : "local time";
  } catch {
    return "local time"; // engines without `shortOffset`
  }
}
