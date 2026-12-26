/** Deep-linkable item detail view: KPIs, price verdict, best times, vendor floor, 7-day chart (range in the URL), order book, watchlist handoff. */
import { useEffect, useMemo, useState } from "react";
import { ApiError } from "../lib/api";
import {
  BAIT_LOW30_RATIO,
  catalogIconBaseUrl,
  deltaPct,
  fetchCatalog,
  fetchItemShard,
  formatDeltaPct,
  formatRate,
  itemDisplayName,
  itemKind,
  trailingMedian24h,
  vendorAhFloor,
} from "../lib/market";
import type { ChartRange } from "../lib/market";
import { Link, useRouter } from "../lib/router";
import { isStarred, toggleStarred } from "../lib/starred";
import { parseChartRange, withParam } from "../lib/url";
import { describeVerdict, effectivePrice, verdictFor, verdictTone } from "../lib/verdict";
import type { CatalogItem, ItemShardPayload } from "../types/ah";
import { ItemIcon } from "../components/ItemIcon";
import { Money } from "../components/Money";
import { StarButton } from "../components/StarButton";
import { BestTimesCard } from "../components/market/BestTimesCard";
import { OrderBookLadder } from "../components/market/OrderBookLadder";
import { PriceHistoryChart } from "../components/market/PriceHistoryChart";
import { VerdictBadge } from "../components/market/VerdictBadge";
import "../styles/market.css";

interface LoadState {
  loading: boolean;
  item: CatalogItem | null;
  shard: ItemShardPayload | null;
  catalogError: string | null;
  shardError: string | null;
}

function parseItemId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function describeError(err: unknown): string {
  if (err instanceof ApiError && err.status === 404) return "Market snapshot is not published yet (404).";
  return err instanceof Error ? err.message : String(err);
}

function deltaClass(pct: number): string {
  if (pct <= -0.5) return "mkt-delta mkt-delta-good";
  if (pct >= 25) return "mkt-delta mkt-delta-high";
  if (pct >= 0.5) return "mkt-delta mkt-delta-warn";
  return "mkt-delta mkt-delta-flat";
}

export function ItemDetail({ id }: { id: string }) {
  const itemId = parseItemId(id);
  const { search, navigate } = useRouter();
  const chartRange = parseChartRange(search);
  const [reloadTick, setReloadTick] = useState(0);
  // The browser-local star: read on every render so it follows both this page's toggles and a route change to another item.
  const [starVersion, setStarVersion] = useState(0);
  const starred = useMemo(() => itemId !== null && isStarred(itemId), [itemId, starVersion]);
  const [state, setState] = useState<LoadState>({
    loading: true,
    item: null,
    shard: null,
    catalogError: null,
    shardError: null,
  });

  const toggleStar = (target: number) => {
    toggleStarred(target);
    setStarVersion((n) => n + 1);
  };

  useEffect(() => {
    if (itemId === null) return;
    let alive = true;
    setState((prev) => ({ ...prev, loading: true, catalogError: null, shardError: null }));

    void Promise.allSettled([fetchCatalog(), fetchItemShard(itemId)]).then(([catRes, shardRes]) => {
      if (!alive) return;
      const item = catRes.status === "fulfilled" ? (catRes.value.find((row) => row.item_id === itemId) ?? null) : null;
      const catalogError = catRes.status === "rejected" ? describeError(catRes.reason) : null;
      const shard = shardRes.status === "fulfilled" ? shardRes.value : null;
      const shardError = shardRes.status === "rejected" ? describeError(shardRes.reason) : null;
      setState({ loading: false, item, shard, catalogError, shardError });
    });

    return () => {
      alive = false;
    };
  }, [itemId, reloadTick]);

  if (itemId === null) {
    return (
      <section className="card mkt-state">
        <h1>Invalid Item ID</h1>
        <p className="muted">
          <code>{id}</code> is not a valid numeric Auction House item ID.
        </p>
        <Link to="/" className="btn">
          ← Back to Market
        </Link>
      </section>
    );
  }

  if (state.loading) {
    return (
      <div className="mkt-stack">
        <div>
          <Link to="/" className="mkt-back">
            ← Back to Market
          </Link>
        </div>
        <section className="card mkt-state">
          <h1>
            Item <span className="num">#{itemId}</span>
          </h1>
          <p className="muted">Loading item pricing, 7-day history, and live order book…</p>
        </section>
      </div>
    );
  }

  const key = String(itemId);
  const bars = state.shard?.bars[key] ?? [];
  const book = state.shard?.books[key];
  const item = state.item;

  if (!item && bars.length === 0 && !book) {
    return (
      <div className="mkt-stack">
        <div>
          <Link to="/" className="mkt-back">
            ← Back to Market
          </Link>
        </div>
        <section className="card mkt-state">
          <h1>
            Item <span className="num">#{itemId}</span>
          </h1>
          {state.catalogError || state.shardError ? (
            <>
              <p className="error">{state.catalogError ?? state.shardError}</p>
              <button type="button" className="btn btn-primary" onClick={() => setReloadTick((n) => n + 1)}>
                Retry
              </button>
            </>
          ) : (
            <p className="muted">No Auction House listings found for item #{itemId} in the trailing 7-day window.</p>
          )}
        </section>
      </div>
    );
  }

  const quality = item?.quality ? item.quality.toUpperCase() : "UNKNOWN";
  const qualityClass = `mkt-q-${quality}`;
  const kind = item ? itemKind(item) : null;
  const pct = item ? deltaPct(item) : null;
  const floor = item ? vendorAhFloor(item.sell_price) : 0;
  const latestBar = bars.length > 0 ? bars[bars.length - 1]! : null;
  const effectiveLow30 = item?.low30 ?? latestBar?.[2] ?? 0;
  const minLooksBait = item !== null && item.low30 > 0 && item.min_price > 0 && item.min_price < item.low30 * BAIT_LOW30_RATIO;
  const atOrBelowFloor = floor > 0 && effectiveLow30 > 0 && effectiveLow30 <= floor;
  const timestamps = state.shard?.timestamps ?? [];
  // The catalog's own 24-hour median, or the same figure computed from the item's bars on an older snapshot.
  const median24h = item ? trailingMedian24h(item.median_24h, bars, timestamps) : null;
  const goingPrice = item ? effectivePrice(item) : 0;
  const verdict = item ? verdictFor(goingPrice, item.median_7d, item.sell_price) : null;
  const name = item ? itemDisplayName(item) : `Item #${itemId}`;

  const changeChartRange = (range: ChartRange) =>
    navigate(withParam(search, "range", range === "7d" ? null : range), { replace: true });

  return (
    <div className="mkt-stack">
      <div>
        <Link to="/" className="mkt-back">
          ← Back to Market
        </Link>
      </div>

      <section className={`card mkt-detail-head mkt-qbar-${quality}`}>
        <div className="mkt-detail-top">
          <div className="mkt-detail-title-group">
            <div className="mkt-detail-title-row">
              <ItemIcon icon={item?.icon} quality={item?.quality} size={40} iconBaseUrl={catalogIconBaseUrl()} />
              <h1 className={qualityClass}>{name}</h1>
              <span className="mkt-item-id">#{itemId}</span>
            </div>
            {item && (
              <div className="mkt-detail-badges">
                {kind && <span className={`mkt-badge mkt-kind-${kind}`}>{kind}</span>}
                {item.item_level > 0 && <span className="mkt-badge mkt-meta-badge num">ilvl {item.item_level}</span>}
                {item.required_level > 0 && (
                  <span className="mkt-badge mkt-meta-badge num">reqLv {item.required_level}</span>
                )}
                {item.is_random_suffix && <span className="mkt-badge mkt-meta-badge">Random suffix</span>}
              </div>
            )}
          </div>

          <div className="mkt-detail-actions">
            <StarButton itemId={itemId} name={name} starred={starred} onToggle={toggleStar} withLabel className="mkt-star-detail" />
            <Link to={`/alerts?add=${itemId}`} className="btn btn-primary mkt-watch-btn">
              + Watchlist
            </Link>
          </div>
        </div>

        {verdict && (
          <div className={`mkt-verdict-banner ${verdictTone(verdict)}`} role="status">
            <VerdictBadge verdict={verdict} />
            <span>{describeVerdict(verdict, goingPrice, item?.median_7d ?? null, item?.sell_price ?? 0, median24h)}</span>
          </div>
        )}

        {state.catalogError && (
          <>
            <div className="mkt-notice" role="status">
              Catalog summary unavailable: {state.catalogError}
            </div>
            <div>
              <button type="button" className="btn" onClick={() => setReloadTick((n) => n + 1)}>
                Retry catalog fetch
              </button>
            </div>
          </>
        )}

        {item && (
          <div className="mkt-kpis">
            <div className="mkt-kpi">
              <span className="mkt-kpi-label">Current Low30</span>
              <span className="mkt-kpi-val">{item.low30 > 0 ? <Money copper={item.low30} /> : "—"}</span>
              <span className="mkt-kpi-sub">Depth-weighted low</span>
            </div>

            <div className="mkt-kpi">
              <span className="mkt-kpi-label">Min Price</span>
              <span className={`mkt-kpi-val${minLooksBait ? " mkt-price-bait" : ""}`}>
                {item.min_price > 0 ? <Money copper={item.min_price} /> : "—"}
              </span>
              <span className="mkt-kpi-sub">{minLooksBait ? "Possible bait (<75% low30)" : "Cheapest buyout"}</span>
            </div>

            <div className="mkt-kpi">
              <span className="mkt-kpi-label">7d Median</span>
              <span className="mkt-kpi-val">
                {item.median_7d !== null && item.median_7d > 0 ? <Money copper={item.median_7d} /> : "—"}
              </span>
              <span className="mkt-kpi-sub">
                {pct !== null ? (
                  <span className={deltaClass(pct)}>{formatDeltaPct(pct)} vs 7d</span>
                ) : item.median_7d === null || item.median_7d <= 0 ? (
                  "No 7d baseline"
                ) : (
                  "No live listing"
                )}
              </span>
            </div>

            <div className="mkt-kpi">
              <span className="mkt-kpi-label">24h Median</span>
              <span className="mkt-kpi-val">{median24h !== null && median24h > 0 ? <Money copper={median24h} /> : "—"}</span>
              <span className="mkt-kpi-sub">
                {item.median_24h !== null && item.median_24h > 0
                  ? "Trailing 24 h min price"
                  : median24h !== null && median24h > 0
                    ? "From the hourly bars"
                    : "No priced bar in 24 h"}
              </span>
            </div>

            <div className="mkt-kpi">
              <span className="mkt-kpi-label">Vendor Floor</span>
              <span className="mkt-kpi-val">{floor > 0 ? <Money copper={floor} /> : "—"}</span>
              <span className="mkt-kpi-sub">
                {item.sell_price > 0
                  ? atOrBelowFloor
                    ? <>At/below floor (sell <Money copper={item.sell_price} />)</>
                    : <>Vendor <Money copper={item.sell_price} /> / 0.95</>
                  : "No vendor value"}
              </span>
            </div>

            <div className="mkt-kpi">
              <span className="mkt-kpi-label">Supply</span>
              <span className="mkt-kpi-val">{item.supply.toLocaleString()}</span>
              <span className="mkt-kpi-sub">Latest snapshot</span>
            </div>

            <div className="mkt-kpi">
              <span className="mkt-kpi-label">Conf. Sold/Day</span>
              <span className="mkt-kpi-val">{formatRate(item.sold_low_day)}</span>
              <span className="mkt-kpi-sub">At low price</span>
            </div>

            <div className="mkt-kpi">
              <span className="mkt-kpi-label">DoS</span>
              <span className="mkt-kpi-val">{item.dos !== null ? `${item.dos.toFixed(1)}d` : "—"}</span>
              <span className="mkt-kpi-sub">Days of supply</span>
            </div>

            <div className="mkt-kpi">
              <span className="mkt-kpi-label">Relist Noise</span>
              <span className={`mkt-kpi-val${item.relist_noise !== null && item.relist_noise >= 2 ? " mkt-churn-high" : ""}`}>
                {item.relist_noise !== null ? `${item.relist_noise.toFixed(2)}×` : "—"}
              </span>
              <span className="mkt-kpi-sub">Relist / sold-low</span>
            </div>

            <div className="mkt-kpi">
              <span className="mkt-kpi-label">Demand</span>
              <span className="mkt-kpi-val">
                <span className={`mkt-dem mkt-dem-${item.demand_conf}`}>{item.demand_conf}</span>
              </span>
              <span className="mkt-kpi-sub">Sales confidence</span>
            </div>
          </div>
        )}
      </section>

      <BestTimesCard bars={bars} timestamps={timestamps} fallback={item} />

      {state.shardError ? (
        <section className="card mkt-section-card">
          <div className="mkt-notice" role="status">
            Could not load 7-day price history and order book: {state.shardError}
          </div>
          <div>
            <button type="button" className="btn" onClick={() => setReloadTick((n) => n + 1)}>
              Retry shard fetch
            </button>
          </div>
        </section>
      ) : (
        <>
          <PriceHistoryChart bars={bars} timestamps={timestamps} vendorFloor={floor} range={chartRange} onRangeChange={changeChartRange} />
          <OrderBookLadder tiers={book} low30={effectiveLow30} />
        </>
      )}
    </div>
  );
}
