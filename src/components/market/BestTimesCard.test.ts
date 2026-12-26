import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";
import type { Bar } from "../../types/ah";
import { BestTimesCard } from "./BestTimesCard";

/** Hourly bars on UTC days: cheap 03–05 UTC (8g 50s), dear 15–17 UTC (12g 50s), 1g otherwise. */
function shard(
  days: number,
  priceAt: (utcHour: number) => number = (h) => (h >= 3 && h <= 5 ? 8_500 : h >= 15 && h <= 17 ? 12_500 : 10_000),
  minuteOffsetSec = 0,
): { bars: Bar[]; timestamps: number[] } {
  const timestamps: number[] = [];
  const bars: Bar[] = [];
  for (let day = 0; day < days; day++) {
    for (let hour = 0; hour < 24; hour++) {
      timestamps.push((20_000 + day) * 86_400 + hour * 3_600 + minuteOffsetSec);
      const price = priceAt(hour);
      bars.push([timestamps.length - 1, price, price, price, 10, 1, 0]);
    }
  }
  return { bars, timestamps };
}

const render = (bars: readonly Bar[], timestamps: readonly number[], fallback: Parameters<typeof BestTimesCard>[0]["fallback"]) =>
  renderToStaticMarkup(createElement(BestTimesCard, { bars, timestamps, fallback }));

describe("BestTimesCard", () => {
  const originalTz = process.env.TZ;
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });
  test("shows both windows with their typical price, delta, and sample count, the buy→sell spread, and the 24-hour strip", () => {
    const html = render(shard(7).bars, shard(7).timestamps, null);
    for (const shown of ["Best Time to Buy &amp; Sell", 'class="mkt-time-card mkt-time-buy"', 'class="mkt-time-card mkt-time-sell"', '>85s</span>', '>1g</span>', '>25s</span>', "-15.0%", "+25.0%", "21 bars over 7 days", "Buy → sell spread", '>40s</span>', "(+40.0%)", "Median Low30 by hour", "7d median 1g", 'class="mkt-strip-axis num"']) {
      expect(html, shown).toContain(shown);
    }
    expect(html.match(/rx="1.5"/g)).toHaveLength(24); // one bar per local hour
    expect(html).not.toMatch(/<text/); // every label is HTML, so the strip stays legible when it scales down
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("collector summary");
  });

  test("too little history or a flat price explains why there are no windows and draws no strip", () => {
    const few = render(shard(2).bars.slice(0, 23), shard(2).timestamps, null);
    expect(few).toContain("Only 23 hourly price bars so far");
    expect(few).not.toContain("<svg");
    const twoDays = render(shard(2).bars, shard(2).timestamps, null);
    expect(twoDays).toContain("2 days of history so far");
    const flat = render(shard(7, () => 10_000).bars, shard(7, () => 10_000).timestamps, null);
    expect(flat).toContain("Prices barely move by hour");
    expect(flat).not.toContain("mkt-time-card");
  });

  test("falls back to the catalog's best_* summary when the shard has no windows", () => {
    const html = render([], [], { best_buy_hour: 3, best_buy_pct: -14.2, best_sell_hour: 15, best_sell_pct: 18.5 });
    for (const shown of ["mkt-time-card mkt-time-buy", "mkt-time-card mkt-time-sell", "-14.2%", "+18.5%", "collector summary", "Window hours are the collector’s summary", "0 bars"]) {
      expect(html, shown).toContain(shown);
    }
    expect(html).not.toContain("<svg");
    expect(html).toContain("Prices are dearest in this window");
  });

  test("ignores a partial catalog fallback where either buy or sell hour is null instead of fabricating 00:00–03:00", () => {
    for (const partial of [
      { best_buy_hour: 4, best_buy_pct: -9.1, best_sell_hour: null, best_sell_pct: null },
      { best_buy_hour: null, best_buy_pct: null, best_sell_hour: 16, best_sell_pct: 12.0 },
    ]) {
      const html = render([], [], partial);
      expect(html).toContain("Only 0 hourly price bars so far");
      expect(html).not.toContain("mkt-time-card");
      expect(html).not.toContain("collector summary");
      expect(html).not.toContain("Window hours are the collector");
    }
  });

  test("in half-hour zones, the highlighted strip bars align 1:1 with the trough and peak bars even for :40 UTC snapshots", () => {
    process.env.TZ = "Asia/Kolkata";
    // Unique buy window 03–05 UTC (IST 08:30–11:30 = slots 8, 9, 10) and sell window 15–17 UTC (IST 20:30–23:30 = slots 20, 21, 22).
    const { bars, timestamps } = shard(
      7,
      (h) => (h === 3 ? 8_500 : h === 4 || h === 5 ? 8_000 : h === 15 ? 12_500 : h === 16 || h === 17 ? 13_000 : 10_000),
      40 * 60,
    );
    const html = render(bars, timestamps, null);
    expect(html).toContain("00:30");
    expect(html).toContain("08:30–11:30");
    expect(html).toContain("20:30–23:30");
    const rects = [...html.matchAll(/<rect[^>]*height="([^"]+)"[^>]*fill="([^"]+)"[^>]*rx="1.5"/g)].map((m) => ({
      height: Number(m[1]),
      fill: m[2]!,
    }));
    expect(rects).toHaveLength(24);
    const baseline = rects[0]!.height;
    // Every green buy bar is strictly below baseline and every non-green bar is at or above baseline.
    for (let h = 0; h < 24; h++) {
      if (h >= 8 && h <= 10) {
        expect(rects[h]!.fill, `slot ${h}`).toBe("#3ddc84");
        expect(rects[h]!.height, `slot ${h}`).toBeLessThan(baseline);
      } else if (h >= 20 && h <= 22) {
        expect(rects[h]!.fill, `slot ${h}`).toBe("#f5c85b");
        expect(rects[h]!.height, `slot ${h}`).toBeGreaterThan(baseline);
      } else {
        expect(rects[h]!.height, `slot ${h}`).toBeCloseTo(baseline, 5);
      }
    }
  });
});
