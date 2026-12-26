/**
 * Public deals board (KV `deals`): Buy & Resell · Disenchant Flips · Known Crafts, one tab in the URL.
 * Every figure is the collector's own, net of the 5% AH cut; the page only presents it.
 */
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { ApiError } from "../lib/api";
import { catalogIconBaseUrl, fetchDeals, formatCompactDeltaPct, formatRate } from "../lib/market";
import { localWindow, timeZoneLabel } from "../lib/timing";
import { formatAge } from "../lib/useOps";
import { DEALS_TABS, dealsPath, parseDealsTab } from "../lib/url";
import type { DealsTab } from "../lib/url";
import { generatedAtMs } from "../types/ah";
import type { CraftDeal, DealsPayload, DisenchantDeal } from "../types/ah";
import { ItemIcon } from "../components/ItemIcon";
import { Money } from "../components/Money";
import { Link, useRouter } from "../lib/router";
import "../styles/market.css";

type Load =
  | { status: "loading" }
  | { status: "error"; error: string; notPublished: boolean }
  | { status: "ready"; payload: DealsPayload };

const TAB_LABELS: Record<DealsTab, string> = { buy_resell: "Buy & Resell", disenchant: "Disenchant Flips", crafts: "Known Crafts" };

const describe = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const qualityClass = (quality: string | null): string => `mkt-q-${quality ? quality.toUpperCase() : "UNKNOWN"}`;
const dealName = (deal: { name: string | null; item_id?: number }): string => (deal.name && deal.name.trim() ? deal.name : `Item #${deal.item_id ?? "?"}`);
const pct = (value: number): string => `${value > 0 ? "+" : ""}${Number(value.toFixed(1))}%`;

export function Deals() {
  const { search, navigate } = useRouter();
  const tab = parseDealsTab(search);
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoad({ status: "loading" });
    fetchDeals().then(
      (payload) => {
        if (alive) setLoad({ status: "ready", payload });
      },
      (err: unknown) => {
        if (alive) setLoad({ status: "error", error: describe(err), notPublished: err instanceof ApiError && err.status === 404 });
      },
    );
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  return (
    <div className="mkt-stack">
      <header className="mkt-page-head">
        <h1>Deals</h1>
        <p className="muted">Buy &amp; resell, disenchant, and craft opportunities the collector priced from the live Auction House.</p>
      </header>
      <DealsBoard
        load={load}
        tab={tab}
        iconBaseUrl={catalogIconBaseUrl()}
        onTab={(next) => navigate(dealsPath(next))}
        onRetry={() => setReloadTick((n) => n + 1)}
      />
    </div>
  );
}

interface DealsBoardProps {
  load: Load;
  tab: DealsTab;
  iconBaseUrl: string | null;
  onTab: (tab: DealsTab) => void;
  onRetry: () => void;
  /** Epoch ms, for the snapshot age (injectable in tests). */
  now?: number;
}

/** Tabs plus the active board, or the loading / not-yet-published / error state. Pure: no fetching. */
export function DealsBoard({ load, tab, iconBaseUrl, onTab, onRetry, now = Date.now() }: DealsBoardProps) {
  // The 24 possible windows on the viewer's clock; the zone does not change while the page is open.
  const { windowLabels, zone } = useMemo(() => {
    const ref = new Date();
    return { windowLabels: Array.from({ length: 24 }, (_, hour) => localWindow(hour, ref).label), zone: timeZoneLabel(ref) };
  }, []);
  const counts = load.status === "ready" ? load.payload.counts : null;
  const payload = load.status === "ready" ? load.payload : null;

  return (
    <>
      <div className="mkt-seg mkt-deals-tabs" role="tablist" aria-label="Deals boards">
        {DEALS_TABS.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            className="mkt-seg-btn"
            aria-selected={tab === id}
            onClick={() => onTab(id)}
          >
            {TAB_LABELS[id]}
            {counts && <span className="num mkt-deals-count">{counts[id].toLocaleString()}</span>}
          </button>
        ))}
      </div>

      {payload && (
        <p className="muted mkt-deals-meta num">
          Exported {new Date(generatedAtMs(payload.generated_at)).toLocaleString()} · snapshot{" "}
          {payload.latest_snapshot_ts > 0 ? `${formatAge(Math.max(0, now / 1000 - payload.latest_snapshot_ts))} old` : "pending"} · house{" "}
          {payload.house_id} · best-sell windows in local time ({zone})
        </p>
      )}

      {load.status === "loading" && (
        <section className="card mkt-state">
          <p className="muted">Loading deals…</p>
        </section>
      )}

      {load.status === "error" && (
        <section className="card mkt-deals-notice" role={load.notPublished ? "status" : "alert"}>
          <h2>{load.notPublished ? "Deals snapshot not yet published" : "Could not load deals"}</h2>
          <p className="muted">
            {load.notPublished
              ? "Deals snapshot not yet published — refreshes on the next hourly collector run."
              : load.error}
          </p>
          <button type="button" className="btn btn-primary" onClick={onRetry}>
            Retry
          </button>
        </section>
      )}

      {payload && (payload[tab] as unknown[]).length === 0 && (
        <section className="card mkt-state mkt-deals-empty">
          <p className="muted">{emptyCopy(tab, payload.counts)}</p>
        </section>
      )}

      {payload && tab === "buy_resell" && payload.buy_resell.length > 0 && (
        <section className="mkt-table-card" aria-label="Buy & Resell deals">
          <div className="mkt-table-wrap">
            <table className="mkt-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="mkt-num">Buy At</th>
                  <th className="mkt-num">Ref</th>
                  <th className="mkt-num">Discount</th>
                  <th className="mkt-num">Net Profit</th>
                  <th className="mkt-num">Margin</th>
                  <th className="mkt-num">Demand</th>
                  <th className="mkt-num">Supply / Sold per day</th>
                  <th className="mkt-num">Best Sell</th>
                </tr>
              </thead>
              <tbody>
                {payload.buy_resell.map((deal) => (
                  <tr key={deal.item_id}>
                    <td>
                      <div className="mkt-item-cell">
                        <ItemIcon icon={deal.icon} quality={deal.quality} iconBaseUrl={iconBaseUrl} />
                        <Link to={`/item/${deal.item_id}`} className={`mkt-item-link ${qualityClass(deal.quality)}`}>
                          {dealName(deal)}
                        </Link>
                      </div>
                    </td>
                    <td className="mkt-num"><Money copper={deal.buy_price} /></td>
                    <td className="mkt-num">
                      <span className="mkt-deals-ref">
                        <Money copper={deal.ref_price} />
                        <span className={`mkt-badge ${deal.ref_kind === "vendor_floor" ? "mkt-deals-vendor" : "mkt-deals-med"}`}>
                          {deal.ref_kind === "vendor_floor" ? "Vendor Floor" : "7d med"}
                        </span>
                      </span>
                    </td>
                    <td className="mkt-num mkt-delta mkt-delta-good">{formatCompactDeltaPct(-deal.discount_pct)}</td>
                    <td className="mkt-num mkt-deals-profit"><Money copper={deal.net_profit} /></td>
                    <td className="mkt-num">{pct(deal.margin_pct)}</td>
                    <td className="mkt-num">
                      <span className={`mkt-dem mkt-dem-${deal.demand_conf}`}>{deal.demand_conf}</span>
                    </td>
                    <td className="mkt-num muted">
                      {deal.supply.toLocaleString()} / {formatRate(deal.sold_low_day)}
                    </td>
                    <td className="mkt-num">
                      <SellWindow hour={deal.best_sell_hour} windowLabels={windowLabels}>
                        {deal.best_sell_pct !== null ? formatCompactDeltaPct(deal.best_sell_pct) : ""}
                      </SellWindow>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {payload && tab === "disenchant" && payload.disenchant.length > 0 && (
        <section className="mkt-table-card" aria-label="Disenchant flips">
          <div className="mkt-table-wrap">
            <table className="mkt-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="mkt-num">Buy At</th>
                  <th className="mkt-num">DE Value</th>
                  <th className="mkt-num">Net Profit</th>
                  <th className="mkt-num">Margin</th>
                  <th>Materials (chance × avg qty × unit)</th>
                </tr>
              </thead>
              <tbody>
                {payload.disenchant.map((deal: DisenchantDeal) => (
                  <tr key={deal.item_id}>
                    <td>
                      <div className="mkt-item-cell">
                        <ItemIcon icon={deal.icon} quality={deal.quality} iconBaseUrl={iconBaseUrl} />
                        <Link to={`/item/${deal.item_id}`} className={`mkt-item-link ${qualityClass(deal.quality)}`}>
                          {dealName(deal)}
                        </Link>
                        <span className="mkt-badge mkt-meta-badge num">ilvl {deal.item_level}</span>
                      </div>
                    </td>
                    <td className="mkt-num"><Money copper={deal.buy_price} /></td>
                    <td className="mkt-num"><Money copper={deal.de_value} /></td>
                    <td className="mkt-num mkt-deals-profit"><Money copper={deal.net_profit} /></td>
                    <td className="mkt-num">{pct(deal.margin_pct)}</td>
                    <td>
                      <details className="mkt-deals-mats">
                        <summary className="num">{deal.mats.length} material{deal.mats.length === 1 ? "" : "s"}</summary>
                        <ul className="mkt-deals-mat-list num">
                          {deal.mats.map((mat) => (
                            <li key={mat.item_id}>
                              <Link to={`/item/${mat.item_id}`}>{mat.name && mat.name.trim() ? mat.name : `Item #${mat.item_id}`}</Link>
                              <span className="muted">
                                {Math.round(mat.chance * 100)}% × {Number(mat.avg_qty.toFixed(2))} × <Money copper={mat.unit_price} />
                              </span>
                              <span>
                                = <Money copper={mat.expected_value} />
                              </span>
                            </li>
                          ))}
                        </ul>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {payload && tab === "crafts" && payload.crafts.length > 0 && (
        <section className="mkt-table-card" aria-label="Known crafts">
          <div className="mkt-table-wrap">
            <table className="mkt-table">
              <thead>
                <tr>
                  <th>Craft</th>
                  <th className="mkt-num">Mat Cost</th>
                  <th className="mkt-num">Sale Price</th>
                  <th className="mkt-num">Net Profit</th>
                  <th className="mkt-num">Margin</th>
                  <th className="mkt-num">Demand / DoS</th>
                  <th className="mkt-num">Best Sell</th>
                  <th>Reagents (qty × unit)</th>
                </tr>
              </thead>
              <tbody>
                {payload.crafts.map((deal: CraftDeal) => (
                  <tr key={`${deal.recipe_id}:${deal.output_item_id}`}>
                    <td>
                      <div className="mkt-item-cell">
                        <ItemIcon icon={deal.icon} quality={deal.quality} iconBaseUrl={iconBaseUrl} />
                        <Link to={`/item/${deal.output_item_id}`} className={`mkt-item-link ${qualityClass(deal.quality)}`}>
                          {dealName(deal)}
                        </Link>
                        {deal.profession && <span className="mkt-badge mkt-kind-ITM">{deal.profession}</span>}
                      </div>
                    </td>
                    <td className="mkt-num"><Money copper={deal.mat_cost} /></td>
                    <td className="mkt-num"><Money copper={deal.sale_price} /></td>
                    <td className="mkt-num mkt-deals-profit"><Money copper={deal.net_profit} /></td>
                    <td className="mkt-num">{pct(deal.margin_pct)}</td>
                    <td className="mkt-num">
                      <span className={`mkt-dem mkt-dem-${deal.demand_conf}`}>{deal.demand_conf}</span>
                      <span className="muted"> / {deal.dos !== null ? `${deal.dos.toFixed(1)}d` : "—"}</span>
                    </td>
                    <td className="mkt-num">
                      <SellWindow hour={deal.best_sell_hour} windowLabels={windowLabels} />
                    </td>
                    <td>
                      <details className="mkt-deals-mats">
                        <summary className="num">{deal.mats.length} reagent{deal.mats.length === 1 ? "" : "s"}</summary>
                        <ul className="mkt-deals-mat-list num">
                          {deal.mats.map((mat) => (
                            <li key={mat.item_id}>
                              <Link to={`/item/${mat.item_id}`}>{mat.name && mat.name.trim() ? mat.name : `Item #${mat.item_id}`}</Link>
                              <span className="muted">
                                {mat.qty} × <Money copper={mat.unit_price} />
                              </span>
                              <span>
                                = <Money copper={mat.qty * mat.unit_price} />
                              </span>
                              {mat.source === "subcraft" && (
                                <span className="mkt-badge mkt-deals-subcraft" title="Cheaper to craft from the recipe pool than to buy on the AH">
                                  (subcraft)
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

function emptyCopy(tab: DealsTab, counts: DealsPayload["counts"]): string {
  switch (tab) {
    case "buy_resell":
      return "No buy & resell deals right now: no liquid item is under the vendor floor or at least 8% below its 7-day median.";
    case "disenchant":
      return "No disenchant flips right now: no Uncommon or Rare weapon or armor beats its price by the collector's 20% margin floor.";
    case "crafts":
      return `No profitable crafts right now — ${counts.recipes.toLocaleString()} recipe${counts.recipes === 1 ? "" : "s"} evaluated against the current AH prices; a craft needs at least 10g net after reagents (and the deposit on gear).`;
  }
}

/** The collector's best 3-hour sell window on the viewer's clock, with its premium when known; `—` without one. */
function SellWindow({ hour, windowLabels, children }: { hour: number | null; windowLabels: readonly string[]; children?: ReactNode }) {
  const label = hour !== null && Number.isInteger(hour) ? windowLabels[hour] : undefined;
  if (label === undefined) return <span className="muted">—</span>;
  return (
    <span className="mkt-timing mkt-timing-sell" title={`${label} local time (UTC start ${hour}:00)`}>
      <span className="num">{label}</span>
      {children && <span className="mkt-timing-pct num">{children}</span>}
    </span>
  );
}
