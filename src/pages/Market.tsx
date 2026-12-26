/** Searchable, filterable, multi-column sortable Auction House catalog browser. */
import { useEffect, useMemo, useState } from "react";
import type { MouseEvent } from "react";
import {
  BAIT_LOW30_RATIO,
  DEFAULT_CATALOG_QUERY,
  deltaPct,
  fetchCatalog,
  filterAndSortCatalog,
  formatCompactDeltaPct,
  formatDeltaPct,
  formatRate,
  itemDisplayName,
  itemKind,
} from "../lib/market";
import type { CatalogDemandFilter, CatalogKindFilter, CatalogQuery, CatalogSortKey, SortDir } from "../lib/market";
import { localWindow, timeZoneLabel } from "../lib/timing";
import { Money } from "../components/Money";
import { Link, useRouter } from "../lib/router";
import type { CatalogItem } from "../types/ah";
import "../styles/market.css";

const PAGE_SIZE = 100;

const KIND_OPTIONS: { value: CatalogKindFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "commodities", label: "Commodities" },
  { value: "equipment", label: "Equipment" },
  { value: "other", label: "Other" },
];

const DEMAND_OPTIONS: { value: CatalogDemandFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "HIGH", label: "High Conf" },
  { value: "MED+", label: "Med+" },
];

const QUALITY_OPTIONS: { value: string; label: string }[] = [
  { value: "all", label: "All qualities" },
  { value: "POOR", label: "Poor" },
  { value: "COMMON", label: "Common" },
  { value: "UNCOMMON", label: "Uncommon" },
  { value: "RARE", label: "Rare" },
  { value: "EPIC", label: "Epic" },
  { value: "LEGENDARY", label: "Legendary" },
];

interface ColumnDef {
  key: CatalogSortKey;
  label: string;
  numeric?: boolean;
  defaultDir: SortDir;
}

const COLUMNS: ColumnDef[] = [
  { key: "name", label: "Item", defaultDir: "asc" },
  { key: "low30", label: "Low30", numeric: true, defaultDir: "asc" },
  { key: "min_price", label: "Min", numeric: true, defaultDir: "asc" },
  { key: "median_7d", label: "7d Med", numeric: true, defaultDir: "asc" },
  { key: "delta_pct", label: "vs 7d", numeric: true, defaultDir: "asc" },
  { key: "best_buy_pct", label: "Best Buy", numeric: true, defaultDir: "asc" }, // deepest discount first
  { key: "best_sell_pct", label: "Best Sell", numeric: true, defaultDir: "desc" }, // highest premium first
  { key: "supply", label: "Supply", numeric: true, defaultDir: "desc" },
  { key: "sold_low_day", label: "Sold/day", numeric: true, defaultDir: "desc" },
  { key: "dos", label: "DoS", numeric: true, defaultDir: "asc" },
  { key: "relist_noise", label: "Relist", numeric: true, defaultDir: "asc" },
  { key: "demand_conf", label: "Demand", numeric: true, defaultDir: "desc" },
];

const SORT_LABELS: Record<CatalogSortKey, string> = Object.fromEntries(
  COLUMNS.map((c) => [c.key, c.label]),
) as Record<CatalogSortKey, string>;

// Keep browser query & page across `/` <-> `/item/:id` navigation in this session.
let savedQuery: CatalogQuery = { ...DEFAULT_CATALOG_QUERY };
let savedPage = 1;

function qualityClass(quality: string | null): string {
  return `mkt-q-${quality ? quality.toUpperCase() : "UNKNOWN"}`;
}

function deltaClass(pct: number): string {
  if (pct <= -0.5) return "mkt-delta mkt-delta-good";
  if (pct >= 25) return "mkt-delta mkt-delta-high";
  if (pct >= 0.5) return "mkt-delta mkt-delta-warn";
  return "mkt-delta mkt-delta-flat";
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A Best Buy / Best Sell cell: the 3-hour window on the viewer's clock plus its delta vs the 7d median, or `—`. */
function TimingCell({ hour, pct, side, windowLabels }: { hour: number | null; pct: number | null; side: "buy" | "sell"; windowLabels: readonly string[] }) {
  const label = hour !== null && Number.isInteger(hour) ? windowLabels[hour] : undefined;
  if (label === undefined || pct === null) return <span className="muted">—</span>;
  return (
    <span className={`mkt-timing mkt-timing-${side}`} title={`${label} local time (UTC start ${hour}:00) · ${formatDeltaPct(pct)} vs 7d median`}>
      <span className="num">{label}</span>
      <span className="mkt-timing-pct num">{formatCompactDeltaPct(pct)}</span>
    </span>
  );
}

export function Market() {
  const { navigate } = useRouter();
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState<CatalogQuery>(() => savedQuery);
  const [page, setPage] = useState<number>(() => savedPage);
  const [reloadTick, setReloadTick] = useState(0);
  // The 24 possible windows on the viewer's clock; the zone does not change while the page is open.
  const { windowLabels, zone } = useMemo(() => {
    const ref = new Date();
    return {
      windowLabels: Array.from({ length: 24 }, (_, hour) => localWindow(hour, ref).label),
      zone: timeZoneLabel(ref),
    };
  }, []);

  useEffect(() => {
    savedQuery = query;
  }, [query]);

  useEffect(() => {
    savedPage = page;
  }, [page]);

  useEffect(() => {
    let alive = true;
    setError(null);
    fetchCatalog().then(
      (rows) => {
        if (alive) setItems(rows);
      },
      (err: unknown) => {
        if (alive) setError(describe(err));
      },
    );
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  const filtered = useMemo(() => (items ? filterAndSortCatalog(items, query) : []), [items, query]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * PAGE_SIZE;
  const visibleRows = useMemo(
    () => filtered.slice(pageStart, pageStart + PAGE_SIZE),
    [filtered, pageStart],
  );

  const updateQuery = (patch: Partial<CatalogQuery>) => {
    setQuery((prev) => ({ ...prev, ...patch }));
    setPage(1);
  };

  const toggleSort = (col: ColumnDef) => {
    setQuery((prev) =>
      prev.sortBy === col.key
        ? { ...prev, sortDir: prev.sortDir === "asc" ? "desc" : "asc" }
        : { ...prev, sortBy: col.key, sortDir: col.defaultDir },
    );
    setPage(1);
  };

  const hasNonDefaultFilters =
    query.search !== "" ||
    query.kind !== DEFAULT_CATALOG_QUERY.kind ||
    query.demand !== DEFAULT_CATALOG_QUERY.demand ||
    query.quality !== DEFAULT_CATALOG_QUERY.quality ||
    query.hideRandomSuffix !== DEFAULT_CATALOG_QUERY.hideRandomSuffix;

  const resetFilters = () => {
    setQuery((prev) => ({
      ...DEFAULT_CATALOG_QUERY,
      sortBy: prev.sortBy,
      sortDir: prev.sortDir,
    }));
    setPage(1);
  };

  const goToPage = (nextPage: number) => {
    setPage(nextPage);
    if (typeof window !== "undefined") window.scrollTo(0, 0);
  };

  const handleRowClick = (event: MouseEvent<HTMLTableRowElement>, itemId: number) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    if ((event.target as HTMLElement).closest("a, button")) return;
    const selection = window.getSelection()?.toString();
    if (selection) return;
    navigate(`/item/${itemId}`);
  };

  if (error && !items) {
    return (
      <section className="card mkt-state" role="alert">
        <h1>Market</h1>
        <p className="error">Failed to load Auction House catalog: {error}</p>
        <button type="button" className="btn btn-primary" onClick={() => setReloadTick((n) => n + 1)}>
          Retry
        </button>
      </section>
    );
  }

  if (!items) {
    return (
      <section className="card mkt-state">
        <h1>Market</h1>
        <p className="muted">Loading Auction House catalog…</p>
      </section>
    );
  }

  const rangeEnd = Math.min(pageStart + visibleRows.length, filtered.length);

  return (
    <div className="mkt-stack">
      <header className="mkt-page-head">
        <h1>Auction House</h1>
        <p className="muted">Live prices, depth, and the best hours to buy and sell across every tracked item.</p>
      </header>
      <section className="mkt-controls" aria-label="Catalog search and filters">
        <div className="mkt-search-row">
          <div className="mkt-search-wrap">
            <input
              type="text"
              name="q"
              className="mkt-search-input"
              aria-label="Search items by name or ID"
              placeholder="Search by item name or ID (e.g. Black Lotus, 12359)…"
              value={query.search}
              onChange={(e) => updateQuery({ search: e.target.value })}
            />
            {query.search && (
              <button
                type="button"
                className="mkt-search-clear"
                aria-label="Clear search"
                onClick={() => updateQuery({ search: "" })}
              >
                ×
              </button>
            )}
          </div>
        </div>

        <div className="mkt-filters">
          <div className="mkt-seg" role="group" aria-label="Item kind">
            {KIND_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className="mkt-seg-btn"
                aria-pressed={query.kind === opt.value}
                onClick={() => updateQuery({ kind: opt.value })}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="mkt-seg" role="group" aria-label="Demand confidence">
            {DEMAND_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className="mkt-seg-btn"
                aria-pressed={query.demand === opt.value}
                onClick={() => updateQuery({ demand: opt.value })}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <select
            name="quality"
            className="mkt-select"
            aria-label="Filter by item quality"
            value={query.quality}
            onChange={(e) => updateQuery({ quality: e.target.value })}
          >
            {QUALITY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <label className="mkt-check">
            <input
              type="checkbox"
              checked={query.hideRandomSuffix}
              onChange={(e) => updateQuery({ hideRandomSuffix: e.target.checked })}
            />
            <span>Hide random-suffix greens</span>
          </label>

          {hasNonDefaultFilters && (
            <button type="button" className="btn mkt-reset-btn" onClick={resetFilters}>
              Reset filters
            </button>
          )}
        </div>
      </section>

      <div className="mkt-summary">
        <span className="num">
          Showing <strong>{filtered.length.toLocaleString()}</strong> of <strong>{items.length.toLocaleString()}</strong>{" "}
          items
          {filtered.length > PAGE_SIZE && (
            <>
              {" "}
              (rows {(pageStart + 1).toLocaleString()}–{rangeEnd.toLocaleString()})
            </>
          )}
        </span>
        <span>
          Sorted by <strong>{SORT_LABELS[query.sortBy]}</strong> {query.sortDir === "asc" ? "↑" : "↓"}
        </span>
        <span className="mkt-tz-hint">Times in local time ({zone})</span>
      </div>

      <section className="mkt-table-card">
        {visibleRows.length === 0 ? (
          <div className="mkt-state">
            <p className="muted">No items match your current search and filters.</p>
            {hasNonDefaultFilters && (
              <button type="button" className="btn" onClick={resetFilters}>
                Reset filters
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="mkt-table-wrap">
              <table className="mkt-table">
                <thead>
                  <tr>
                    {COLUMNS.map((col) => {
                      const active = query.sortBy === col.key;
                      return (
                        <th
                          key={col.key}
                          className={col.numeric ? "mkt-num" : undefined}
                          aria-sort={active ? (query.sortDir === "asc" ? "ascending" : "descending") : "none"}
                        >
                          <button
                            type="button"
                            className={`mkt-sort-btn${active ? " mkt-sort-active" : ""}`}
                            onClick={() => toggleSort(col)}
                          >
                            <span>{col.label}</span>
                            {active && <span aria-hidden="true">{query.sortDir === "asc" ? "↑" : "↓"}</span>}
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((item) => {
                    const kind = itemKind(item);
                    const pct = deltaPct(item);
                    const minLooksBait = item.low30 > 0 && item.min_price > 0 && item.min_price < item.low30 * BAIT_LOW30_RATIO;
                    return (
                      <tr key={item.item_id} onClick={(e) => handleRowClick(e, item.item_id)}>
                        <td>
                          <div className="mkt-item-cell">
                            <span className={`mkt-badge mkt-kind-${kind}`}>{kind}</span>
                            <Link
                              to={`/item/${item.item_id}`}
                              className={`mkt-item-link ${qualityClass(item.quality)}`}
                            >
                              {itemDisplayName(item)}
                            </Link>
                            <span className="mkt-item-id">#{item.item_id}</span>
                          </div>
                        </td>
                        <td className="mkt-num">{item.low30 > 0 ? <Money copper={item.low30} /> : "—"}</td>
                        <td
                          className={`mkt-num${minLooksBait ? " mkt-price-bait" : ""}`}
                          title={minLooksBait ? "Min price is >25% below low30 (possible bait)" : undefined}
                        >
                          {item.min_price > 0 ? <Money copper={item.min_price} /> : "—"}
                        </td>
                        <td className="mkt-num">{item.median_7d !== null && item.median_7d > 0 ? <Money copper={item.median_7d} /> : "—"}</td>
                        <td className="mkt-num">
                          {pct !== null ? (
                            <span className={deltaClass(pct)}>{formatDeltaPct(pct)}</span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td className="mkt-num">
                          <TimingCell hour={item.best_buy_hour} pct={item.best_buy_pct} side="buy" windowLabels={windowLabels} />
                        </td>
                        <td className="mkt-num">
                          <TimingCell hour={item.best_sell_hour} pct={item.best_sell_pct} side="sell" windowLabels={windowLabels} />
                        </td>
                        <td className="mkt-num">{item.supply.toLocaleString()}</td>
                        <td className="mkt-num">{formatRate(item.sold_low_day)}</td>
                        <td className="mkt-num">{item.dos !== null ? `${item.dos.toFixed(1)}d` : "—"}</td>
                        <td className={`mkt-num${item.relist_noise !== null && item.relist_noise >= 2 ? " mkt-churn-high" : ""}`}>
                          {item.relist_noise !== null ? `${item.relist_noise.toFixed(2)}×` : "—"}
                        </td>
                        <td className="mkt-num">
                          <span className={`mkt-dem mkt-dem-${item.demand_conf}`}>{item.demand_conf}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="mkt-pager" aria-label="Pagination">
                <span className="muted num">
                  Page {safePage} of {totalPages}
                </span>
                <div className="mkt-pager-actions">
                  <button
                    type="button"
                    className="btn"
                    disabled={safePage <= 1}
                    onClick={() => goToPage(Math.max(1, safePage - 1))}
                  >
                    ← Prev
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={safePage >= totalPages}
                    onClick={() => goToPage(Math.min(totalPages, safePage + 1))}
                  >
                    Next →
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
