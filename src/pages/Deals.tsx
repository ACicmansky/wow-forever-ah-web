/**
 * Public deals board (KV `deals`): Buy & Resell · Disenchant Flips · Known Crafts, one tab in the URL.
 * Every figure is the collector's own, net of the 5% AH cut; the page only presents it. Each table sorts by
 * any column and filters per header (client-side, kept per tab), and the item cell carries the WoW hover
 * tooltip.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ApiError } from "../lib/api";
import { activeChips, filterRows, sortRows, withoutFilter } from "../lib/columnFilters";
import type { Column, FilterState, FilterValue, SortState } from "../lib/columnFilters";
import { colWidth } from "../lib/tablePrefs";
import { BUY_RESELL_COLUMNS, DISENCHANT_COLUMNS, craftsColumns, formatDealPct } from "../lib/deals";
import { catalogIconBaseUrl, fetchDeals, formatCompactDeltaPct, formatRate, itemDisplayName, qualityClass } from "../lib/market";
import { localWindow, timeZoneLabel } from "../lib/timing";
import { formatAge } from "../lib/useOps";
import { DEALS_TABS, dealsPath, parseDealsTab } from "../lib/url";
import type { DealsTab } from "../lib/url";
import { generatedAtMs } from "../types/ah";
import type { BuyResellDeal, DealsPayload } from "../types/ah";
import { ItemIcon } from "../components/ItemIcon";
import { Money } from "../components/Money";
import { ColumnHeader } from "../components/market/ColumnHeader";
import { ColumnsPicker } from "../components/market/ColumnsPicker";
import { FilterChips } from "../components/market/FilterChips";
import { HoverTooltip } from "../components/market/ItemHoverTooltip";
import { BuyResellTooltipCard, CraftTooltipCard, DisenchantTooltipCard } from "../components/market/ItemTooltipCard";
import { SellWindow } from "../components/market/TimingCell";
import { TopScrollbar } from "../components/market/TopScrollbar";
import { useTablePrefs } from "../components/market/useTablePrefs";
import { Link, useRouter } from "../lib/router";
import "../styles/market.css";

type Load =
  | { status: "loading" }
  | { status: "error"; error: string; notPublished: boolean }
  | { status: "ready"; payload: DealsPayload };

const TAB_LABELS: Record<DealsTab, string> = { buy_resell: "Buy & Resell", disenchant: "Disenchant Flips", crafts: "Known Crafts" };

const describe = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The demand pill, as on Market. */
function Demand({ value }: { value: BuyResellDeal["demand_conf"] }) {
  return <span className={`mkt-dem mkt-dem-${value}`}>{value}</span>;
}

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

type Sorts = Partial<Record<DealsTab, SortState>>;
type Filters = Partial<Record<DealsTab, FilterState>>;

/** Tabs plus the active board, or the loading / not-yet-published / error state. Pure: no fetching. */
export function DealsBoard({ load, tab, iconBaseUrl, onTab, onRetry, now = Date.now() }: DealsBoardProps) {
  // The 24 possible windows on the viewer's clock; the zone does not change while the page is open.
  const { windowLabels, zone } = useMemo(() => {
    const ref = new Date();
    return { windowLabels: Array.from({ length: 24 }, (_, hour) => localWindow(hour, ref).label), zone: timeZoneLabel(ref) };
  }, []);
  // Sorting and filtering are per tab and live only on this page (the tab alone is in the URL).
  const [sorts, setSorts] = useState<Sorts>({});
  const [filters, setFilters] = useState<Filters>({});
  const counts = load.status === "ready" ? load.payload.counts : null;
  const payload = load.status === "ready" ? load.payload : null;
  const sort = sorts[tab] ?? null;
  const activeFilters = filters[tab] ?? {};
  const board = {
    sort,
    onSort: (next: SortState) => setSorts((prev) => ({ ...prev, [tab]: next })),
    filters: activeFilters,
    onFilter: (key: string, value: FilterValue | undefined) =>
      setFilters((prev) => ({ ...prev, [tab]: value === undefined ? withoutFilter(prev[tab] ?? {}, key) : { ...prev[tab], [key]: value } })),
    onClearFilters: () => setFilters((prev) => ({ ...prev, [tab]: {} })),
  };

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
          <DealsTable
            tableId="deals:buy_resell"
            rows={payload.buy_resell}
            columns={BUY_RESELL_COLUMNS}
            rowKey={(deal) => String(deal.item_id)}
            {...board}
            cells={{
              item: (deal) => (
                <HoverTooltip className="mkt-item-cell" content={<BuyResellTooltipCard deal={deal} windowLabels={windowLabels} iconBaseUrl={iconBaseUrl} />}>
                  <ItemIcon icon={deal.icon} quality={deal.quality} iconBaseUrl={iconBaseUrl} />
                  <Link to={`/item/${deal.item_id}`} className={`mkt-item-link ${qualityClass(deal.quality)}`}>
                    {itemDisplayName(deal)}
                  </Link>
                </HoverTooltip>
              ),
              buy_price: (deal) => <Money copper={deal.buy_price} />,
              ref_price: (deal) => (
                <span className="mkt-deals-ref">
                  <Money copper={deal.ref_price} />
                  <span className={`mkt-badge ${deal.ref_kind === "vendor_floor" ? "mkt-deals-vendor" : "mkt-deals-med"}`}>
                    {deal.ref_kind === "vendor_floor" ? "Vendor Floor" : "7d med"}
                  </span>
                </span>
              ),
              discount_pct: (deal) => <span className="mkt-delta mkt-delta-good">{formatCompactDeltaPct(-deal.discount_pct)}</span>,
              net_profit: (deal) => (
                <span className="mkt-deals-profit">
                  <Money copper={deal.net_profit} />
                </span>
              ),
              margin_pct: (deal) => formatDealPct(deal.margin_pct),
              demand_conf: (deal) => <Demand value={deal.demand_conf} />,
              supply: (deal) => deal.supply.toLocaleString(),
              sold_low_day: (deal) => formatRate(deal.sold_low_day),
              best_sell_hour: (deal) => (
                <SellWindow hour={deal.best_sell_hour} windowLabels={windowLabels}>
                  {deal.best_sell_pct !== null ? formatCompactDeltaPct(deal.best_sell_pct) : ""}
                </SellWindow>
              ),
            }}
          />
        </section>
      )}

      {payload && tab === "disenchant" && payload.disenchant.length > 0 && (
        <section className="mkt-table-card" aria-label="Disenchant flips">
          <DealsTable
            tableId="deals:disenchant"
            rows={payload.disenchant}
            columns={DISENCHANT_COLUMNS}
            rowKey={(deal) => String(deal.item_id)}
            {...board}
            cells={{
              item: (deal) => (
                <HoverTooltip className="mkt-item-cell" content={<DisenchantTooltipCard deal={deal} iconBaseUrl={iconBaseUrl} />}>
                  <ItemIcon icon={deal.icon} quality={deal.quality} iconBaseUrl={iconBaseUrl} />
                  <Link to={`/item/${deal.item_id}`} className={`mkt-item-link ${qualityClass(deal.quality)}`}>
                    {itemDisplayName(deal)}
                  </Link>
                </HoverTooltip>
              ),
              item_level: (deal) => deal.item_level,
              buy_price: (deal) => <Money copper={deal.buy_price} />,
              de_value: (deal) => <Money copper={deal.de_value} />,
              net_profit: (deal) => (
                <span className="mkt-deals-profit">
                  <Money copper={deal.net_profit} />
                </span>
              ),
              margin_pct: (deal) => formatDealPct(deal.margin_pct),
              demand_conf: (deal) => <Demand value={deal.demand_conf} />,
              supply: (deal) => deal.supply.toLocaleString(),
              mats: (deal) => (
                <details className="mkt-deals-mats">
                  <summary className="num">{deal.mats.length} material{deal.mats.length === 1 ? "" : "s"}</summary>
                  <ul className="mkt-deals-mat-list num">
                    {deal.mats.map((mat) => (
                      <li key={mat.item_id}>
                        <Link to={`/item/${mat.item_id}`}>{itemDisplayName(mat)}</Link>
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
              ),
            }}
          />
        </section>
      )}

      {tab === "crafts" && (
        <p className="mkt-deals-cta">
          <Link to="/crafts">Open the full Crafts board →</Link>
          <span className="muted"> — every tracked recipe, reagent by reagent, with skill bands, specializations and the illiquid ones.</span>
        </p>
      )}

      {payload && tab === "crafts" && payload.crafts.length > 0 && (
        <section className="mkt-table-card" aria-label="Known crafts">
          <DealsTable
            tableId="deals:crafts"
            rows={payload.crafts}
            columns={craftsColumns(payload.crafts)}
            rowKey={(deal) => `${deal.recipe_id}:${deal.output_item_id}`}
            {...board}
            cells={{
              name: (deal) => (
                <HoverTooltip className="mkt-item-cell" content={<CraftTooltipCard deal={deal} windowLabels={windowLabels} iconBaseUrl={iconBaseUrl} />}>
                  <ItemIcon icon={deal.icon} quality={deal.quality} iconBaseUrl={iconBaseUrl} />
                  <Link to={`/item/${deal.output_item_id}`} className={`mkt-item-link ${qualityClass(deal.quality)}`}>
                    {itemDisplayName({ item_id: deal.output_item_id, name: deal.name })}
                  </Link>
                  {deal.boe === -1 && (
                    <span className="mkt-badge mkt-craft-unverified" title="Custom Forever item: Blizzard's data cannot verify that it binds when equipped">
                      Unverified
                    </span>
                  )}
                  {deal.deposit === -1 && (
                    <span className="mkt-badge mkt-craft-deposit-unknown" title="Deposit unknown: a custom item Blizzard's static API does not know has no vendor sell price, so the deposit is not deducted">
                      Deposit ?
                    </span>
                  )}
                </HoverTooltip>
              ),
              profession: (deal) => <span className="mkt-badge mkt-kind-ITM">{deal.profession}</span>,
              mat_cost: (deal) => <Money copper={deal.mat_cost} />,
              sale_price: (deal) => <Money copper={deal.sale_price} />,
              net_profit: (deal) => (
                <span className="mkt-deals-profit">
                  <Money copper={deal.net_profit} />
                </span>
              ),
              margin_pct: (deal) => formatDealPct(deal.margin_pct),
              demand_conf: (deal) => <Demand value={deal.demand_conf} />,
              sold_low_day: (deal) => formatRate(deal.sold_low_day),
              dos: (deal) => (deal.dos !== null ? `${deal.dos.toFixed(1)}d` : "—"),
              best_sell_hour: (deal) => <SellWindow hour={deal.best_sell_hour} windowLabels={windowLabels} />,
              mats: (deal) => (
                <details className="mkt-deals-mats">
                  <summary className="num">{deal.mats.length} reagent{deal.mats.length === 1 ? "" : "s"}</summary>
                  <ul className="mkt-deals-mat-list num">
                    {deal.mats.map((mat) => (
                      <li key={mat.item_id}>
                        <Link to={`/item/${mat.item_id}`}>{itemDisplayName(mat)}</Link>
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
              ),
            }}
          />
        </section>
      )}
    </>
  );
}

interface DealsTableProps<T, K extends string> {
  /** The preferences key: hidden columns and custom widths persist per board. */
  tableId: string;
  /** The board's rows; the table applies the column filters and the sort. */
  rows: readonly T[];
  columns: readonly Column<T, K>[];
  rowKey: (row: T) => string;
  sort: SortState | null;
  onSort: (next: SortState) => void;
  filters: FilterState;
  onFilter: (key: string, value: FilterValue | undefined) => void;
  onClearFilters: () => void;
  /** One cell renderer per column key. */
  cells: Record<K, (row: T) => ReactNode>;
}

/** One board: the chips, the Columns picker, a synced scrollbar, then a table whose every header sorts, filters, and resizes. */
function DealsTable<T, K extends string>({ tableId, rows, columns, rowKey, sort, onSort, filters, onFilter, onClearFilters, cells }: DealsTableProps<T, K>) {
  const shown = sortRows(filterRows(rows, columns, filters, { nowUtcHour: new Date().getUTCHours() }), columns, sort);
  const { prefs, toggle, resize, reset } = useTablePrefs(tableId);
  const wrapRef = useRef<HTMLDivElement>(null);
  // A hidden column still filters (its chip stays); only its header and cells are left out.
  const visible = columns.filter((column) => column.primary || !prefs.hidden.includes(column.key));
  return (
    <>
      <div className="mkt-table-toolbar">
        <FilterChips chips={activeChips(columns, filters)} onRemove={(key) => onFilter(key, undefined)} onClearAll={onClearFilters} />
        <ColumnsPicker columns={columns} prefs={prefs} onToggle={toggle} onReset={reset} />
      </div>
      <TopScrollbar targetRef={wrapRef} />
      <div className="mkt-table-wrap" ref={wrapRef}>
        <table className="mkt-table mkt-deals-table">
          <thead>
            <tr>
              {visible.map((column) => (
                <ColumnHeader
                  key={column.key}
                  column={column}
                  width={colWidth(prefs, column.key, column.primary)}
                  onResize={resize}
                  sort={{
                    dir: sort?.key === column.key ? sort.dir : null,
                    onToggle: () =>
                      onSort(
                        sort?.key === column.key
                          ? { key: column.key, dir: sort.dir === "asc" ? "desc" : "asc" }
                          : { key: column.key, dir: column.sort?.desc ? "desc" : "asc" },
                      ),
                  }}
                  values={filters}
                  onChange={onFilter}
                />
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={visible.length} className="muted mkt-deals-nomatch">
                  None of the {rows.length.toLocaleString()} deals match your filters.
                </td>
              </tr>
            )}
            {shown.map((row) => (
              <tr key={rowKey(row)}>
                {visible.map((column) => {
                  const width = colWidth(prefs, column.key, column.primary);
                  return (
                    <td key={column.key} className={[column.numeric ? "mkt-num" : undefined, width !== null ? "mkt-col-resized" : undefined].filter(Boolean).join(" ") || undefined}>
                      {width !== null ? <div className="mkt-col-box" style={{ width }}>{cells[column.key](row)}</div> : cells[column.key](row)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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
