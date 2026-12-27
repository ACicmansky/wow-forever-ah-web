/**
 * Best Buy / Best Sell cells shared by the Market and Deals tables and the hover tooltip: a 3-hour window
 * on the viewer's clock, plus its delta vs the 7-day median on Market, or `—` without one.
 */
import type { ReactNode } from "react";
import { formatCompactDeltaPct, formatDeltaPct } from "../../lib/market";

/** A Market timing cell: the window and its % vs the 7d median; `—` when either half is missing. */
export function TimingCell({ hour, pct, side, windowLabels }: { hour: number | null; pct: number | null; side: "buy" | "sell"; windowLabels: readonly string[] }) {
  const label = hour !== null && Number.isInteger(hour) ? windowLabels[hour] : undefined;
  if (label === undefined || pct === null) return <span className="muted">—</span>;
  return (
    <span className={`mkt-timing mkt-timing-${side}`} title={`${label} local time (UTC start ${hour}:00) · ${formatDeltaPct(pct)} vs 7d median`}>
      <span className="num">{label}</span>
      <span className="mkt-timing-pct num">{formatCompactDeltaPct(pct)}</span>
    </span>
  );
}

/** A Deals sell window: the collector's best 3-hour selling window on the viewer's clock, with an optional premium; `—` without one. */
export function SellWindow({ hour, windowLabels, children }: { hour: number | null; windowLabels: readonly string[]; children?: ReactNode }) {
  const label = hour !== null && Number.isInteger(hour) ? windowLabels[hour] : undefined;
  if (label === undefined) return <span className="muted">—</span>;
  return (
    <span className="mkt-timing mkt-timing-sell" title={`${label} local time (UTC start ${hour}:00)`}>
      <span className="num">{label}</span>
      {children && <span className="mkt-timing-pct num">{children}</span>}
    </span>
  );
}
