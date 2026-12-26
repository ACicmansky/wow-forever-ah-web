/** Zero-dependency interactive SVG chart: 7-day price lines + vendor floor + sold-low vs relist volume bars. The range is controlled by the page (it lives in the URL). */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { filterBarsByRange } from "../../lib/market";
import type { ChartPoint, ChartRange } from "../../lib/market";
import { formatMoney } from "../../lib/money";
import type { Bar } from "../../types/ah";

interface PriceHistoryChartProps {
  bars: readonly Bar[];
  timestamps: readonly number[];
  vendorFloor: number;
  range: ChartRange;
  onRangeChange: (range: ChartRange) => void;
}

const RANGES: ChartRange[] = ["24h", "3d", "7d"];

const VIEW_W = 800;
const VIEW_H = 340;
const PAD_L = 90;
const PAD_R = 16;
const PLOT_W = VIEW_W - PAD_L - PAD_R;

const PRICE_TOP = 14;
const PRICE_BOTTOM = 212;
const PRICE_H = PRICE_BOTTOM - PRICE_TOP;

const VOL_TOP = 232;
const VOL_BOTTOM = 314;
const VOL_H = VOL_BOTTOM - VOL_TOP;

/** Azeroth palette: Low30 in gold, min in copper, median in stone, the vendor floor in rare blue, volume in emerald / clay. */
const COLOR_LOW30 = "#f5c85b";
const COLOR_MED = "#a99b84";
const COLOR_MIN = "#d8844c";
const COLOR_FLOOR = "#5aa9ff";
const COLOR_SOLD = "#3ddc84";
const COLOR_RELIST = "#e07856";

function formatAxisMoney(copper: number, span: number, maxVal: number): string {
  const n = Math.max(0, Math.round(copper));
  if (maxVal >= 100000 && span >= 40000) {
    const g = n / 10000;
    return `${g >= 100 ? Math.round(g).toLocaleString() : g.toFixed(1).replace(/\.0$/, "")}g`;
  }
  if (maxVal >= 10000 && span >= 500) {
    return formatMoney(Math.round(n / 100) * 100);
  }
  return formatMoney(n);
}

function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(n));
}

function formatTickTime(tsSec: number, tsSpanSec: number): string {
  const d = new Date(tsSec * 1000);
  if (tsSpanSec <= 36 * 3600) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  if (tsSpanSec <= 4 * 24 * 3600) {
    return d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

function formatFullTime(tsSec: number): string {
  return new Date(tsSec * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function linePath(points: readonly ChartPoint[], xOf: (ts: number) => number, yOf: (v: number) => number, pick: (p: ChartPoint) => number): string {
  return points.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.ts).toFixed(1)},${yOf(pick(p)).toFixed(1)}`).join(" ");
}

export function PriceHistoryChart({ bars, timestamps, vendorFloor, range, onRangeChange }: PriceHistoryChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const gradId = useId();

  const points = useMemo(() => filterBarsByRange(bars, timestamps, range), [bars, timestamps, range]);

  useEffect(() => {
    setHoverIdx(null);
  }, [range, bars]);

  const layout = useMemo(() => {
    if (points.length === 0) return null;

    let rawMin = Number.POSITIVE_INFINITY;
    let rawMax = Number.NEGATIVE_INFINITY;
    let maxVol = 1;

    for (const p of points) {
      if (p.min < rawMin) rawMin = p.min;
      if (p.low30 < rawMin) rawMin = p.low30;
      if (p.med < rawMin) rawMin = p.med;
      if (p.min > rawMax) rawMax = p.min;
      if (p.low30 > rawMax) rawMax = p.low30;
      if (p.med > rawMax) rawMax = p.med;
      const v = p.soldLow + p.relist;
      if (v > maxVol) maxVol = v;
    }

    // Include vendor floor in scale only when reasonably near the item's market range so high-price curves stay sharp.
    let domainMin = rawMin;
    let domainMax = rawMax;
    if (vendorFloor > 0 && vendorFloor >= rawMin * 0.65 && vendorFloor <= rawMax * 1.15) {
      domainMin = Math.min(domainMin, vendorFloor);
      domainMax = Math.max(domainMax, vendorFloor);
    }

    const rawSpan = domainMax - domainMin;
    const pad = rawSpan > 0 ? rawSpan * 0.08 : Math.max(10, Math.round(domainMax * 0.05));
    const yMin = Math.max(0, domainMin - pad);
    const yMax = domainMax + pad;
    const ySpan = Math.max(1, yMax - yMin);

    const minTs = points[0]!.ts;
    const maxTs = points[points.length - 1]!.ts;
    const tsSpan = maxTs - minTs;

    const barWidth = Math.max(2, Math.min(14, (PLOT_W / Math.max(points.length, 1)) * 0.72));
    const xInset = barWidth / 2;
    const innerW = Math.max(1, PLOT_W - xInset * 2);
    const xOf = (ts: number) => (tsSpan > 0 ? PAD_L + xInset + ((ts - minTs) / tsSpan) * innerW : PAD_L + PLOT_W / 2);
    const yOf = (price: number) => PRICE_BOTTOM - ((price - yMin) / ySpan) * PRICE_H;

    const yTicks = [0, 0.33, 0.66, 1].map((frac) => {
      const value = yMin + ySpan * frac;
      return { value, y: yOf(value), label: formatAxisMoney(value, ySpan, yMax) };
    });

    const xTickCount = Math.min(points.length, 5);
    const xTicks: { x: number; label: string }[] = [];
    if (xTickCount === 1) {
      xTicks.push({ x: xOf(minTs), label: formatTickTime(minTs, tsSpan) });
    } else {
      for (let i = 0; i < xTickCount; i++) {
        const ts = minTs + (tsSpan * i) / (xTickCount - 1);
        xTicks.push({ x: xOf(ts), label: formatTickTime(ts, tsSpan) });
      }
    }

    const showFloorLine = vendorFloor > 0 && vendorFloor >= yMin && vendorFloor <= yMax;

    const low30Path = linePath(points, xOf, yOf, (p) => p.low30);
    const medPath = linePath(points, xOf, yOf, (p) => p.med);
    const minPath = linePath(points, xOf, yOf, (p) => p.min);
    const firstX = xOf(points[0]!.ts).toFixed(1);
    const lastX = xOf(points[points.length - 1]!.ts).toFixed(1);
    const areaPath =
      points.length > 1 ? `${low30Path} L${lastX},${PRICE_BOTTOM} L${firstX},${PRICE_BOTTOM} Z` : "";

    return {
      yMin,
      yMax,
      maxVol,
      barWidth,
      showFloorLine,
      xOf,
      yOf,
      yTicks,
      xTicks,
      low30Path,
      medPath,
      minPath,
      areaPath,
    };
  }, [points, vendorFloor]);

  const activeIdx = hoverIdx !== null && hoverIdx < points.length ? hoverIdx : points.length - 1;
  const activePoint = points.length > 0 ? points[activeIdx]! : null;

  const pickIndexFromPointer = (event: PointerEvent<SVGSVGElement>) => {
    if (!layout || !svgRef.current || points.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * VIEW_W;
    let bestIdx = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < points.length; i++) {
      const dist = Math.abs(layout.xOf(points[i]!.ts) - svgX);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    setHoverIdx(bestIdx);
  };

  const handleKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (points.length === 0) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setHoverIdx((prev) => Math.max(0, (prev ?? points.length - 1) - 1));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setHoverIdx((prev) => Math.min(points.length - 1, (prev ?? points.length - 1) + 1));
    } else if (event.key === "Escape") {
      setHoverIdx(null);
    }
  };

  return (
    <section className="card mkt-section-card" aria-label="Price and volume history">
      <div className="mkt-section-head">
        <div>
          <h2>Price &amp; Volume History</h2>
        </div>
        <div className="mkt-seg" role="group" aria-label="Chart time range">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              className="mkt-seg-btn"
              aria-pressed={range === r}
              onClick={() => onRangeChange(r)}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      <div className="mkt-legend">
        <span className="mkt-legend-item">
          <span className="mkt-swatch" style={{ background: COLOR_LOW30 }} />
          Low30
        </span>
        <span className="mkt-legend-item">
          <span className="mkt-swatch" style={{ background: COLOR_MED }} />
          Med
        </span>
        <span className="mkt-legend-item">
          <span className="mkt-swatch" style={{ background: COLOR_MIN }} />
          Min
        </span>
        {vendorFloor > 0 && (
          <span className="mkt-legend-item">
            <span className="mkt-swatch mkt-swatch-dashed" style={{ borderColor: COLOR_FLOOR }} />
            Vendor floor {formatMoney(vendorFloor)}
            {layout && !layout.showFloorLine && (
              <span> ({vendorFloor < layout.yMin ? "below" : "above"} range)</span>
            )}
          </span>
        )}
        <span className="mkt-legend-item">
          <span className="mkt-swatch-box" style={{ background: COLOR_SOLD }} />
          Sold (low)
        </span>
        <span className="mkt-legend-item">
          <span className="mkt-swatch-box" style={{ background: COLOR_RELIST }} />
          Relist
        </span>
      </div>

      {!layout || !activePoint ? (
        <div className="mkt-state">
          <p className="muted">No price history bars available in this window.</p>
        </div>
      ) : (
        <>
          <div className="mkt-readout" aria-live="polite">
            <span className="mkt-readout-time">
              {hoverIdx === null ? "Latest · " : ""}
              {formatFullTime(activePoint.ts)}
            </span>
            <span className="mkt-readout-pair">
              <span>Low30</span>
              <strong style={{ color: COLOR_LOW30 }}>{formatMoney(activePoint.low30)}</strong>
            </span>
            <span className="mkt-readout-pair">
              <span>Min</span>
              <strong style={{ color: COLOR_MIN }}>{formatMoney(activePoint.min)}</strong>
            </span>
            <span className="mkt-readout-pair">
              <span>Med</span>
              <span>{formatMoney(activePoint.med)}</span>
            </span>
            <span className="mkt-readout-pair">
              <span>Supply</span>
              <span>{activePoint.supply.toLocaleString()}</span>
            </span>
            <span className="mkt-readout-pair">
              <span>Sold</span>
              <strong style={{ color: COLOR_SOLD }}>{activePoint.soldLow.toLocaleString()}</strong>
            </span>
            <span className="mkt-readout-pair">
              <span>Relist</span>
              <strong style={{ color: COLOR_RELIST }}>{activePoint.relist.toLocaleString()}</strong>
            </span>
          </div>

          <svg
            ref={svgRef}
            className="mkt-chart-svg"
            viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
            role="img"
            tabIndex={0}
            aria-label={`Price and volume chart (${range}, ${points.length} hourly bars). Use left and right arrow keys or hover to inspect values.`}
            onPointerMove={pickIndexFromPointer}
            onPointerDown={pickIndexFromPointer}
            onPointerLeave={(e) => {
              if (e.pointerType === "mouse") setHoverIdx(null);
            }}
            onKeyDown={handleKeyDown}
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={COLOR_LOW30} stopOpacity="0.18" />
                <stop offset="100%" stopColor={COLOR_LOW30} stopOpacity="0" />
              </linearGradient>
            </defs>

            {/* Price horizontal gridlines & Y-axis labels */}
            {layout.yTicks.map((tick, i) => (
              <g key={i}>
                <line
                  x1={PAD_L}
                  y1={tick.y}
                  x2={VIEW_W - PAD_R}
                  y2={tick.y}
                  stroke="#271f17"
                  strokeOpacity="0.7"
                  strokeWidth="1"
                />
                <text
                  x={PAD_L - 8}
                  y={tick.y + 4}
                  textAnchor="end"
                  fill="#a99b84"
                  fontSize="11"
                >
                  {tick.label}
                </text>
              </g>
            ))}

            {/* Vendor AH floor reference line when in visible range */}
            {layout.showFloorLine && (
              <g>
                <line
                  x1={PAD_L}
                  y1={layout.yOf(vendorFloor)}
                  x2={VIEW_W - PAD_R}
                  y2={layout.yOf(vendorFloor)}
                  stroke={COLOR_FLOOR}
                  strokeWidth="1.4"
                  strokeDasharray="6 4"
                  strokeOpacity="0.9"
                />
                <text
                  x={VIEW_W - PAD_R - 4}
                  y={Math.max(PRICE_TOP + 11, layout.yOf(vendorFloor) - 4)}
                  textAnchor="end"
                  fill={COLOR_FLOOR}
                  fontSize="10.5"
                >
                  Vendor floor
                </text>
              </g>
            )}

            {/* Price series */}
            {layout.areaPath && <path d={layout.areaPath} fill={`url(#${gradId})`} />}
            {points.length > 1 ? (
              <>
                <path
                  d={layout.medPath}
                  fill="none"
                  stroke={COLOR_MED}
                  strokeWidth="1.4"
                  strokeDasharray="4 3"
                  strokeOpacity="0.85"
                />
                <path
                  d={layout.minPath}
                  fill="none"
                  stroke={COLOR_MIN}
                  strokeWidth="1.25"
                  strokeOpacity="0.85"
                />
                <path d={layout.low30Path} fill="none" stroke={COLOR_LOW30} strokeWidth="2.2" />
              </>
            ) : (
              <>
                <circle cx={layout.xOf(activePoint.ts)} cy={layout.yOf(activePoint.med)} r="3" fill={COLOR_MED} />
                <circle cx={layout.xOf(activePoint.ts)} cy={layout.yOf(activePoint.min)} r="3" fill={COLOR_MIN} />
                <circle cx={layout.xOf(activePoint.ts)} cy={layout.yOf(activePoint.low30)} r="4" fill={COLOR_LOW30} />
              </>
            )}

            {/* Divider between price & volume panels */}
            <line x1={PAD_L} y1={VOL_TOP - 8} x2={VIEW_W - PAD_R} y2={VOL_TOP - 8} stroke="#271f17" strokeWidth="1" />
            <text x={PAD_L - 8} y={VOL_TOP + 9} textAnchor="end" fill="#a99b84" fontSize="10.5">
              {formatCompactCount(layout.maxVol)}
            </text>
            <text x={PAD_L - 8} y={VOL_BOTTOM} textAnchor="end" fill="#a99b84" fontSize="10.5">
              0
            </text>
            <line x1={PAD_L} y1={VOL_BOTTOM} x2={VIEW_W - PAD_R} y2={VOL_BOTTOM} stroke="#271f17" strokeWidth="1" />

            {/* Stacked volume bars: emerald sold_low on bottom, muted amber-red relist stacked above */}
            {points.map((p, i) => {
              const cx = layout.xOf(p.ts);
              const x = cx - layout.barWidth / 2;
              const soldH = p.soldLow > 0 ? Math.max(1.5, (p.soldLow / layout.maxVol) * VOL_H) : 0;
              const relistH = p.relist > 0 ? Math.max(1.5, (p.relist / layout.maxVol) * VOL_H) : 0;
              const clampedSoldH = Math.min(VOL_H, soldH);
              const clampedRelistH = Math.min(VOL_H - clampedSoldH, relistH);
              const isSelected = hoverIdx === i;
              const opacity = hoverIdx === null || isSelected ? 0.92 : 0.52;
              return (
                <g key={`${p.ts}-${i}`} opacity={opacity}>
                  {clampedSoldH > 0 && (
                    <rect
                      x={x}
                      y={VOL_BOTTOM - clampedSoldH}
                      width={layout.barWidth}
                      height={clampedSoldH}
                      fill={COLOR_SOLD}
                      rx="1"
                    />
                  )}
                  {clampedRelistH > 0 && (
                    <rect
                      x={x}
                      y={VOL_BOTTOM - clampedSoldH - clampedRelistH}
                      width={layout.barWidth}
                      height={clampedRelistH}
                      fill={COLOR_RELIST}
                      rx="1"
                    />
                  )}
                </g>
              );
            })}

            {/* X-axis timestamps */}
            {layout.xTicks.map((tick, i) => (
              <text
                key={i}
                x={tick.x}
                y={VIEW_H - 6}
                textAnchor={
                  layout.xTicks.length === 1
                    ? "middle"
                    : i === 0
                      ? "start"
                      : i === layout.xTicks.length - 1
                        ? "end"
                        : "middle"
                }
                fill="#a99b84"
                fontSize="11"
              >
                {tick.label}
              </text>
            ))}

            {/* Hover crosshair & active price dots */}
            {hoverIdx !== null && (
              <g pointerEvents="none">
                <line
                  x1={layout.xOf(activePoint.ts)}
                  y1={PRICE_TOP}
                  x2={layout.xOf(activePoint.ts)}
                  y2={VOL_BOTTOM}
                  stroke="#efe5d2"
                  strokeOpacity="0.45"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
                <circle cx={layout.xOf(activePoint.ts)} cy={layout.yOf(activePoint.med)} r="3" fill={COLOR_MED} />
                <circle cx={layout.xOf(activePoint.ts)} cy={layout.yOf(activePoint.min)} r="3.2" fill={COLOR_MIN} />
                <circle
                  cx={layout.xOf(activePoint.ts)}
                  cy={layout.yOf(activePoint.low30)}
                  r="4.2"
                  fill={COLOR_LOW30}
                  stroke="#0d0b09"
                  strokeWidth="1.5"
                />
              </g>
            )}
          </svg>
        </>
      )}
    </section>
  );
}
