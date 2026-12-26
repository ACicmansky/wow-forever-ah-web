import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { Bar } from "../../types/ah";
import { BestTimesCard } from "./BestTimesCard";

/** Hourly bars on UTC days: cheap 03–05 UTC (8g 50s), dear 15–17 UTC (12g 50s), 1g otherwise. */
function shard(days: number, priceAt: (utcHour: number) => number = (h) => (h >= 3 && h <= 5 ? 8_500 : h >= 15 && h <= 17 ? 12_500 : 10_000)): { bars: Bar[]; timestamps: number[] } {
  const timestamps: number[] = [];
  const bars: Bar[] = [];
  for (let day = 0; day < days; day++) {
    for (let hour = 0; hour < 24; hour++) {
      timestamps.push((20_000 + day) * 86_400 + hour * 3_600);
      const price = priceAt(hour);
      bars.push([timestamps.length - 1, price, price, price, 10, 1, 0]);
    }
  }
  return { bars, timestamps };
}

const render = (bars: readonly Bar[], timestamps: readonly number[], fallback: Parameters<typeof BestTimesCard>[0]["fallback"]) =>
  renderToStaticMarkup(createElement(BestTimesCard, { bars, timestamps, fallback }));

describe("BestTimesCard", () => {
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
});
