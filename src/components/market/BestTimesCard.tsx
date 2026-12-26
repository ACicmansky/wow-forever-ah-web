/**
 * Item Detail — Best Time to Buy & Sell: the two 3-hour windows (computed from the live shard with the
 * exporter's algorithm, or the catalog's `best_*` summary when the shard cannot supply them) above a
 * 24-hour price strip on the viewer's clock with the buy trough and sell peak highlighted.
 */
import { useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";
import { formatDeltaPct } from "../../lib/market";
import { formatMoney } from "../../lib/money";
import { computeBestTimes, hourlyProfile, localWindow, timeZoneLabel, type BestTimes, type HourStat, type WindowStat } from "../../lib/timing";
import type { Bar, CatalogItem } from "../../types/ah";
import { Money } from "../Money";

type TimingSummary = Pick<CatalogItem, "best_buy_hour" | "best_buy_pct" | "best_sell_hour" | "best_sell_pct"> | null;

interface BestTimesCardProps {
  bars: readonly Bar[];
  timestamps: readonly number[];
  /** The catalog row's timing columns — the collector's own summary, used when the shard yields no windows. */
  fallback: TimingSummary;
}

const EMPTY_COPY: Record<Exclude<BestTimes["status"], "ok">, (times: BestTimes) => string> = {
  "too-few-bars": (t) => `Only ${t.validBars} hourly price bar${t.validBars === 1 ? "" : "s"} so far — at least 24 are needed before an hour stands out.`,
  "too-few-days": (t) => `${t.days} day${t.days === 1 ? "" : "s"} of history so far — at least 3 are needed to tell a daily pattern from noise.`,
  flat: () => "Prices barely move by hour: the cheapest and dearest 3-hour windows are within 3% of the 7-day median.",
};

export function BestTimesCard({ bars, timestamps, fallback }: BestTimesCardProps) {
  const headingId = useId();
  const times = useMemo(() => computeBestTimes(bars, timestamps), [bars, timestamps]);
  const profile = useMemo(() => hourlyProfile(bars, timestamps), [bars, timestamps]);
  const zone = useMemo(() => timeZoneLabel(), []);
  const buy = times.status === "ok" ? times.buy : null;
  const sell = times.status === "ok" ? times.sell : null;
  // Live windows first; otherwise the collector's summary from the catalog row, if it found any.
  const buyHour = buy?.hour ?? fallback?.best_buy_hour ?? null;
  const sellHour = sell?.hour ?? fallback?.best_sell_hour ?? null;
  const buyPct = buy?.pct ?? fallback?.best_buy_pct ?? null;
  const sellPct = sell?.pct ?? fallback?.best_sell_pct ?? null;

  return (
    <section className="card mkt-section-card mkt-times" aria-labelledby={headingId}>
      <div className="mkt-section-head">
        <div>
          <h2 id={headingId}>Best Time to Buy &amp; Sell</h2>
          <p className="muted mkt-times-sub">
            3-hour windows in your local time ({zone}), from the hourly Low30 of the trailing 7 days.
          </p>
        </div>
      </div>

      {buyHour === null && sellHour === null ? (
        <div className="mkt-state mkt-times-empty">
          <p className="muted">{times.status === "ok" ? "No buy or sell window stands out for this item." : EMPTY_COPY[times.status](times)}</p>
        </div>
      ) : (
        <div className="mkt-times-grid">
          <SideCard
            side="buy"
            title="Best Time to Buy"
            hour={buyHour!}
            pct={buyPct}
            stat={buy}
            zone={zone}
          />
          <SideCard
            side="sell"
            title="Best Time to Sell"
            hour={sellHour!}
            pct={sellPct}
            stat={sell}
            zone={zone}
            spread={buy && sell ? <Money copper={sell.median - buy.median} /> : null}
            spreadPct={buy && sell && times.overallMed ? ((sell.median - buy.median) / times.overallMed) * 100 : null}
          />
        </div>
      )}

      {times.status === "ok" && buy && sell && times.overallMed !== null && (
        <IntradayStrip profile={profile} overallMed={times.overallMed} buyHour={localWindow(buy.hour).startHour} sellHour={localWindow(sell.hour).startHour} buyLabel={localWindow(buy.hour).label} sellLabel={localWindow(sell.hour).label} />
      )}
      {times.status !== "ok" && (buyHour !== null || sellHour !== null) && (
        <p className="muted mkt-times-note">
          Window hours are the collector&rsquo;s summary for this item; the hourly detail is not available here (
          {times.status === "too-few-bars" ? `${times.validBars} bars` : times.status === "too-few-days" ? `${times.days} days` : "flat prices"}
          ).
        </p>
      )}
    </section>
  );
}

function SideCard({
  side,
  title,
  hour,
  pct,
  stat,
  zone,
  spread,
  spreadPct,
}: {
  side: "buy" | "sell";
  title: string;
  hour: number;
  pct: number | null;
  stat: WindowStat | null;
  zone: string;
  spread?: ReactNode;
  spreadPct?: number | null;
}) {
  return (
    <div className={`mkt-time-card mkt-time-${side}`}>
      <span className="mkt-time-title">{title}</span>
      <span className="mkt-time-window num">{localWindow(hour).label}</span>
      <span className="mkt-time-when">3-hour window · {zone}</span>
      <span className="mkt-time-stats num">
        <span className="mkt-time-price">{stat ? <Money copper={stat.median} /> : "—"}</span>
        {pct !== null && <span className={`mkt-timing-pct num`}>{formatDeltaPct(pct)}</span>}
      </span>
      <span className="mkt-time-sample">
        {stat ? (
          <>
            typical Low30 · {stat.count} bars over {stat.days} day{stat.days === 1 ? "" : "s"}
          </>
        ) : (
          "vs the 7-day median · collector summary"
        )}
      </span>
      {side === "sell" && (
        <span className="mkt-time-spread num">
          {spread ? (
            <>
              Buy → sell spread {spread}
              {spreadPct !== null && spreadPct !== undefined && ` (${formatDeltaPct(spreadPct)})`}
            </>
          ) : (
            "Prices are dearest in this window"
          )}
        </span>
      )}
    </div>
  );
}

const VIEW_W = 720;
const VIEW_H = 132;
const PAD = 4;
const TOP = 14;
const BOTTOM = VIEW_H - 2;
const STEP = (VIEW_W - PAD * 2) / 24;
const BAR_W = STEP * 0.66;

const COLOR_BAR = "rgba(212, 165, 72, 0.34)";
const COLOR_BUY = "#3ddc84";
const COLOR_SELL = "#f5c85b";
const COLOR_MED = "#a99b84";

/** `12g`, `14.9g`, or the full `16g 05s` under a gold. */
function axisMoney(copper: number): string {
  if (copper < 10000) return formatMoney(copper);
  const gold = copper / 10000;
  return `${gold >= 100 ? Math.round(gold).toLocaleString() : gold.toFixed(1).replace(/\.0$/, "")}g`;
}

const pad = (hour: number) => String(hour).padStart(2, "0");
const inBand = (hour: number, start: number) => (hour - start + 24) % 24 < 3;

/** Bars only — every label lives in HTML so the strip stays legible when it scales down on a phone. */
function IntradayStrip({
  profile,
  overallMed,
  buyHour,
  sellHour,
  buyLabel,
  sellLabel,
}: {
  profile: HourStat[];
  overallMed: number;
  buyHour: number;
  sellHour: number;
  buyLabel: string;
  sellLabel: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const medians = profile.map((h) => h.median).filter((m): m is number => m !== null);
  const hi = Math.max(...medians);
  const lo = Math.min(...medians);
  const span = hi - lo;
  const floor = span > 0 ? Math.max(0, lo - span * 0.35) : Math.max(0, lo * 0.9);
  const ceiling = span > 0 ? hi + span * 0.15 : hi * 1.1;
  const yOf = (price: number) => BOTTOM - ((price - floor) / Math.max(1, ceiling - floor)) * (BOTTOM - TOP);
  const activeHour = active !== null ? profile[active] : null;
  const activePctClass =
    activeHour?.pct !== null && activeHour?.pct !== undefined
      ? activeHour.pct <= -0.05
        ? "mkt-delta mkt-delta-good"
        : activeHour.pct >= 0.05
          ? "mkt-delta mkt-delta-warn"
          : undefined
      : undefined;

  const pick = (event: PointerEvent<SVGSVGElement>) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const x = ((event.clientX - rect.left) / rect.width) * VIEW_W;
    setActive(Math.max(0, Math.min(23, Math.floor((x - PAD) / STEP))));
  };

  const onKey = (event: KeyboardEvent<SVGSVGElement>) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const step = event.key === "ArrowLeft" ? -1 : 1;
      setActive((prev) => (((prev ?? buyHour) + step) % 24 + 24) % 24);
    } else if (event.key === "Escape") setActive(null);
  };

  return (
    <div className="mkt-strip">
      <div className="mkt-readout" aria-live="polite">
        {activeHour && activeHour.median !== null ? (
          <>
            <span className="mkt-readout-time num">
              {pad(activeHour.hour)}:00–{pad((activeHour.hour + 1) % 24)}:00
            </span>
            <span className="mkt-readout-pair">
              <span>Median</span>
              <Money copper={activeHour.median} />
            </span>
            <span className="mkt-readout-pair">
              <span>vs 7d med</span>
              <span className={activePctClass}>{activeHour.pct !== null ? formatDeltaPct(activeHour.pct) : "—"}</span>
            </span>
            <span className="mkt-readout-pair">
              <span>Observations</span>
              <span>{activeHour.count}</span>
            </span>
          </>
        ) : activeHour ? (
          <span className="mkt-readout-time num">
            {pad(activeHour.hour)}:00–{pad((activeHour.hour + 1) % 24)}:00 · no priced bar in this hour
          </span>
        ) : (
          <>
            <span className="mkt-readout-time">Median Low30 by hour</span>
            <span className="mkt-readout-pair">
              <span>Range</span>
              <span>
                {axisMoney(lo)} – {axisMoney(hi)}
              </span>
            </span>
            <span className="mkt-legend-item">
              <span className="mkt-swatch mkt-swatch-dashed" style={{ borderColor: COLOR_MED }} />
              7d median {axisMoney(overallMed)}
            </span>
            <span className="mkt-legend-item">
              <span className="mkt-swatch-box" style={{ background: COLOR_BUY }} />
              Buy {buyLabel}
            </span>
            <span className="mkt-legend-item">
              <span className="mkt-swatch-box" style={{ background: COLOR_SELL }} />
              Sell {sellLabel}
            </span>
            <span className="muted">Hover or use ← → to inspect an hour</span>
          </>
        )}
      </div>

      <svg
        ref={svgRef}
        className="mkt-strip-svg"
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        role="img"
        tabIndex={0}
        aria-label={`Median Low30 by local hour over the trailing 7 days, from ${axisMoney(lo)} to ${axisMoney(hi)} against a 7-day median of ${axisMoney(overallMed)}. Best buy window ${buyLabel}, best sell window ${sellLabel}. Use left and right arrow keys or hover to inspect an hour.`}
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") setActive(null);
        }}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
      >
        {/* 7-day median reference */}
        <line x1={PAD} y1={yOf(overallMed)} x2={VIEW_W - PAD} y2={yOf(overallMed)} stroke={COLOR_MED} strokeWidth="1.2" strokeDasharray="5 4" strokeOpacity="0.8" />

        {profile.map(({ hour, median }) => {
          const x = PAD + hour * STEP + (STEP - BAR_W) / 2;
          const fill = inBand(hour, sellHour) ? COLOR_SELL : inBand(hour, buyHour) ? COLOR_BUY : COLOR_BAR;
          return median === null ? (
            <rect key={hour} x={x} y={BOTTOM - 1.5} width={BAR_W} height={1.5} fill="rgba(169,155,132,0.5)" opacity={active !== null && active !== hour ? 0.45 : 1} />
          ) : (
            <rect key={hour} x={x} y={yOf(median)} width={BAR_W} height={Math.max(1.5, BOTTOM - yOf(median))} fill={fill} rx="1.5" opacity={active !== null && active !== hour ? 0.45 : 1} />
          );
        })}

        <line x1={PAD} y1={BOTTOM} x2={VIEW_W - PAD} y2={BOTTOM} stroke="rgba(212,165,72,0.3)" strokeWidth="1" />

        {active !== null && (
          <rect x={PAD + active * STEP + (STEP - BAR_W) / 2 - 2} y={TOP - 8} width={BAR_W + 4} height={BOTTOM - TOP + 8} fill="none" stroke="#efe5d2" strokeOpacity="0.7" strokeDasharray="3 2" rx="3" pointerEvents="none" />
        )}
      </svg>
      <div className="mkt-strip-axis num" aria-hidden="true">
        {["00", "06", "12", "18", "24"].map((label) => (
          <span key={label}>{label}</span>
        ))}
      </div>
    </div>
  );
}
