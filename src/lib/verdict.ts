/**
 * Plain-English price verdicts — a 1:1 port of the in-game addon's `VerdictFor`
 * (`ForeverAHTooltip.lua`): INSTANT BUY when the going price is under the risk-free vendor floor
 * (`price < floor(sellPrice / 0.95)`), otherwise the going price against the 7-day median:
 * ≤ −15 % GREAT BUY, ≤ −8 % GOOD BUY, < +8 % FAIR, ≤ +20 % HIGH, above that OVERPRICED. No price or no
 * 7-day baseline → no verdict. Percentages are whole numbers rounded like the addon's `FormatPct`.
 */
import { formatMoney } from "./money";
import type { CatalogItem } from "../types/ah";

export type Verdict = "INSTANT BUY" | "GREAT BUY" | "GOOD BUY" | "FAIR" | "HIGH" | "OVERPRICED";

/** All verdicts best-first: the Market's Verdict column sorts by position here (no verdict last). */
export const VERDICT_ORDER: readonly Verdict[] = ["INSTANT BUY", "GREAT BUY", "GOOD BUY", "FAIR", "HIGH", "OVERPRICED"];

/** The going price the addon and the exporter use: `low30`, else `min_price`, else 0 (unpriced). */
export function effectivePrice(item: Pick<CatalogItem, "low30" | "min_price">): number {
  return item.low30 > 0 ? item.low30 : item.min_price > 0 ? item.min_price : 0;
}

/** The addon's `math.floor(vendorSell / 0.95)` in exact integer form (no binary drift on multiples of 19). */
export function vendorInstantBuyCeiling(sellPrice: number): number {
  if (!Number.isFinite(sellPrice) || sellPrice <= 0) return 0;
  return Math.floor((sellPrice * 100) / 95);
}

/** `%` of `price` vs the 7-day median; null without a price or a positive baseline. */
export function verdictPct(price: number, median7d: number | null): number | null {
  if (median7d === null || median7d <= 0 || !(price > 0)) return null;
  return ((price - median7d) / median7d) * 100;
}

/** The addon's verdict for a going price, its 7-day median, and the item's vendor sell price (0 = none). */
export function verdictFor(price: number, median7d: number | null, sellPrice: number): Verdict | null {
  if (sellPrice > 0 && price > 0 && price < vendorInstantBuyCeiling(sellPrice)) return "INSTANT BUY";
  const pct = verdictPct(price, median7d);
  if (pct === null) return null;
  if (pct <= -15) return "GREAT BUY";
  if (pct <= -8) return "GOOD BUY";
  if (pct < 8) return "FAIR";
  if (pct <= 20) return "HIGH";
  return "OVERPRICED";
}

/** `verdictFor` for a catalog row's going price (`low30`, else `min_price`). */
export function verdictForItem(item: Pick<CatalogItem, "low30" | "min_price" | "median_7d" | "sell_price">): Verdict | null {
  return verdictFor(effectivePrice(item), item.median_7d, item.sell_price);
}

const slug = (verdict: Verdict): string => verdict.toLowerCase().replace(/\s+/g, "-");

/** The verdict's colour hook, e.g. `mkt-verdict-great-buy` (shared by the badge and the Item Detail banner). */
export const verdictTone = (verdict: Verdict): string => `mkt-verdict-${slug(verdict)}`;

/** CSS classes for a verdict badge: `mkt-verdict mkt-verdict-great-buy`. */
export const verdictClass = (verdict: Verdict): string => `mkt-verdict ${verdictTone(verdict)}`;

const whole = (pct: number): number => Math.round(Math.abs(pct));

/** Signed whole percent like the addon's `FormatPct`: `+7%`, `-3%`, `0%`. */
function signedPct(pct: number): string {
  const rounded = Math.round(pct);
  return rounded === 0 ? "0%" : `${rounded > 0 ? "+" : ""}${rounded}%`;
}

/**
 * One plain-English line for the verdict banner, e.g. `Great buy — 18% below the 7d median (24h median 21s 40c).`
 * The 24-hour median rides along when known.
 */
export function describeVerdict(verdict: Verdict, price: number, median7d: number | null, sellPrice: number, median24h: number | null = null): string {
  const day = median24h !== null && median24h > 0 ? ` (24h median ${formatMoney(median24h)})` : "";
  const pct = verdictPct(price, median7d) ?? 0;
  switch (verdict) {
    case "INSTANT BUY":
      return `Instant buy — vendors pay ${formatMoney(sellPrice)} for a ${formatMoney(price)} listing${day}.`;
    case "GREAT BUY":
      return `Great buy — ${whole(pct)}% below the 7d median${day}.`;
    case "GOOD BUY":
      return `Good buy — ${whole(pct)}% below the 7d median${day}.`;
    case "FAIR":
      return `${Math.round(pct) === 0 ? "Fairly priced — at the 7d median" : `Fairly priced — ${signedPct(pct)} vs the 7d median`}${day}.`;
    case "HIGH":
      return `Priced high — ${whole(pct)}% above the 7d median${day}.`;
    case "OVERPRICED":
      return `Overpriced — ${whole(pct)}% above the 7d median${day}.`;
  }
}
