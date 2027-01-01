/** Searchable, filterable, multi-column sortable Auction House catalog browser whose whole view lives in the URL. */
import { useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import {
  BAIT_LOW30_RATIO,
  CATALOG_PRESETS,
  CATALOG_QUALITIES,
  DEFAULT_CATALOG_QUERY,
  DEFAULT_SORT_DIR,
  MARKET_COLUMNS,
  SORT_LABELS,
  TABLE_SORT_KEYS,
  applyPreset,
  applyPresetView,
  catalogIconBaseUrl,
  clearPreset,
  deltaClass,
  deltaPct,
  demandGate,
  demandSet,
  fetchCatalog,
  filterAndSortCatalog,
  formatDeltaPct,
  formatRate,
  hasColumnFilters,
  itemDisplayName,
  itemKind,
  marketCsvRows,
  MARKET_CSV_HEADER,
  presetById,
  qualityClass,
  resetCatalogFilters,
  staleFloorGapPct,
} from "../lib/market";
import { csvFilename, downloadCsv } from "../lib/export";
import type { CatalogDemandFilter, CatalogKindFilter, CatalogPreset, CatalogQuery, CatalogSortKey, DemandSet } from "../lib/market";
import { activeChips, withoutFilter } from "../lib/columnFilters";
import type { FilterValue } from "../lib/columnFilters";
import { colWidth } from "../lib/tablePrefs";
import type { CatalogItem, DemandConfidence } from "../types/ah";
import { readStarred, toggleStarred } from "../lib/starred";
import { localWindow, timeZoneLabel } from "../lib/timing";
import { marketSearch, parseMarketQuery } from "../lib/url";
import { describeVerdict, effectivePrice, verdictForItem, verdictPct } from "../lib/verdict";
import { ItemIcon } from "../components/ItemIcon";
import { Money } from "../components/Money";
import { StarButton } from "../components/StarButton";
import { ColumnHeader } from "../components/market/ColumnHeader";
import { ColumnsPicker } from "../components/market/ColumnsPicker";
import { FilterChips } from "../components/market/FilterChips";
import { HoverTooltip } from "../components/market/ItemHoverTooltip";
import { ItemTooltipCard } from "../components/market/ItemTooltipCard";
import { TimingCell } from "../components/market/TimingCell";
import { TopScrollbar } from "../components/market/TopScrollbar";
import { useTablePrefs } from "../components/market/useTablePrefs";
import { VerdictBadge } from "../components/market/VerdictBadge";
import { Link, useRouter } from "../lib/router";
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
  ...CATALOG_QUALITIES.map((value) => ({ value, label: value[0] + value.slice(1).toLowerCase() })),
];

// The view a visitor left behind when they open an item, used when they come back to the bare `/` (a URL
// that carries Market keys always wins — the URL is the shareable source of truth).
let savedQuery: CatalogQuery = { ...DEFAULT_CATALOG_QUERY };
let savedPage = 1;

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export function Market() {
  const { search, navigate } = useRouter();
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // On mount the URL wins when it carries Market keys; the bare `/` reopens the view this session left.
  const [initial] = useState(() => parseMarketQuery(search));
  const [query, setQuery] = useState<CatalogQuery>(() => initial?.query ?? savedQuery);
  const [page, setPage] = useState<number>(() => initial?.page ?? savedPage);
  const [starredIds, setStarredIds] = useState<ReadonlySet<number>>(() => new Set(readStarred()));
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
    savedPage = page;
  }, [query, page]);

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

  // URL ⇄ state. A `search` that changed since the last run is an external navigation (Back, a link):
  // the URL wins. Otherwise the state changed locally and is mirrored into the URL with replaceState, so
  // `/` stays clean and a copied URL reopens the same view.
  const lastSearch = useRef(search);
  useEffect(() => {
    const searchChanged = lastSearch.current !== search;
    lastSearch.current = search;
    if (searchChanged) {
      const target = parseMarketQuery(search) ?? { query: DEFAULT_CATALOG_QUERY, page: 1 };
      if (marketSearch(target) !== marketSearch({ query, page })) {
        setQuery(target.query);
        setPage(target.page);
        return;
      }
    }
    // State in sync with the URL's meaning: rewrite it to the canonical form whenever the raw query differs
    // (a bare `/` after returning from an item, or a hand-edited URL with stray or unknown parameters).
    const canonical = marketSearch({ query, page });
    if (canonical !== search) navigate(canonical || "/", { replace: true });
  }, [search, query, page, navigate]);

  const nowUtcHour = new Date().getUTCHours();
  const filtered = useMemo(
    () => (items ? filterAndSortCatalog(items, query, { starredIds, nowUtcHour }) : []),
    [items, query, starredIds, nowUtcHour],
  );
  // A shared page number past the end (the catalog shrank) settles on the last page once the catalog is in.
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  useEffect(() => {
    if (items && page > totalPages) setPage(totalPages);
  }, [items, page, totalPages]);

  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * PAGE_SIZE;
  const visibleRows = useMemo(
    () => filtered.slice(pageStart, pageStart + PAGE_SIZE),
    [filtered, pageStart],
  );
  const activePreset = presetById(query.preset);

  /** A manual filter edit: it leaves the preset view (the highlight goes; the view itself stays put). */
  const updateQuery = (patch: Partial<CatalogQuery> | ((prev: CatalogQuery) => Partial<CatalogQuery>), { keepsPreset = false } = {}) => {
    setQuery((prev) => ({ ...(keepsPreset ? prev : applyPreset(prev, null)), ...(typeof patch === "function" ? patch(prev) : patch) }));
    setPage(1);
  };

  // What the header popovers show and edit: the column filters plus the Item column (the search box) and the
  // Demand column (the segmented bar), which keep their state on the query itself.
  const demandGateValue = query.demand.length > 0 ? query.demand : undefined;
  const headerValues = { ...query.columns, search: query.search || undefined, demand: demandGateValue };
  const setColumnFilter = (key: string, value: FilterValue | undefined) => {
    if (key === "search") updateQuery({ search: (value as string | undefined) ?? "" }, { keepsPreset: true });
    else if (key === "demand") updateQuery({ demand: ((value as DemandSet | undefined) ?? []) as DemandConfidence[] });
    else updateQuery((prev) => ({ columns: value === undefined ? withoutFilter(prev.columns, key) : { ...prev.columns, [key]: value } })); // from the latest state, so two edits in one event (Reset column) both land
  };
  const chips = activeChips(MARKET_COLUMNS, { ...query.columns, demand: demandGateValue });
  // Hidden columns and custom widths live per table in the browser; a hidden column still filters (its chip stays above the table).
  const { prefs, toggle, resize, reset } = useTablePrefs("market");
  const wrapRef = useRef<HTMLDivElement>(null);
  const visibleColumns = useMemo(() => MARKET_COLUMNS.filter((col) => col.primary || !prefs.hidden.includes(col.key)), [prefs.hidden]);
  const clearColumnFilters = () => {
    setQuery((prev) => ({ ...applyPreset(prev, null), columns: {}, demand: [] }));
    setPage(1);
  };

  const toggleSort = (col: CatalogSortKey) => {
    setQuery((prev) =>
      prev.sortBy === col
        ? { ...applyPreset(prev, null), sortDir: prev.sortDir === "asc" ? "desc" : "asc" }
        : { ...applyPreset(prev, null), sortBy: col, sortDir: DEFAULT_SORT_DIR[col] },
    );
    setPage(1);
  };

  const togglePreset = (id: CatalogPreset) => {
    // Clicking the active preset switches it off: the demand gate and ranking it set go back to the defaults.
    // Turning one on is a curated view: it opens with every column filter cleared.
    setQuery((prev) => (prev.preset === id ? clearPreset(prev) : applyPresetView(prev, id)));
    setPage(1);
  };

  const toggleStar = (itemId: number) => setStarredIds(new Set(toggleStarred(itemId)));

  const hasNonDefaultFilters =
    query.search !== "" ||
    query.kind !== DEFAULT_CATALOG_QUERY.kind ||
    query.demand.length > 0 ||
    query.quality !== DEFAULT_CATALOG_QUERY.quality ||
    query.hideRandomSuffix !== DEFAULT_CATALOG_QUERY.hideRandomSuffix ||
    query.starred ||
    query.preset !== null ||
    !TABLE_SORT_KEYS.includes(query.sortBy) ||
    hasColumnFilters(query.columns);

  const resetFilters = () => {
    setQuery(resetCatalogFilters);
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

  const iconBaseUrl = catalogIconBaseUrl();
  const rangeEnd = Math.min(pageStart + visibleRows.length, filtered.length);
  const emptyBody = query.starred && starredIds.size === 0 ? "no-starred" : query.starred ? "starred-no-match" : activePreset ? "preset" : "none";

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
              onChange={(e) => updateQuery({ search: e.target.value }, { keepsPreset: true })}
            />
            {query.search && (
              <button
                type="button"
                className="mkt-search-clear"
                aria-label="Clear search"
                onClick={() => updateQuery({ search: "" }, { keepsPreset: true })}
              >
                ×
              </button>
            )}
          </div>
        </div>

        <div className="mkt-presets" role="group" aria-label="Preset views">
          {CATALOG_PRESETS.map((preset) => {
            const active = query.preset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                className={`mkt-preset-btn${active ? " mkt-preset-active" : ""}`}
                aria-pressed={active}
                title={`${preset.hint}${active ? " — click again to clear" : ""}`}
                onClick={() => togglePreset(preset.id)}
              >
                {preset.label}
              </button>
            );
          })}
          {activePreset && (
            <p className="mkt-preset-hint muted" role="status">
              {capitalize(activePreset.hint)} · click it again to clear.
            </p>
          )}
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
                aria-pressed={demandGate(query.demand) === opt.value}
                onClick={() => updateQuery({ demand: demandSet(opt.value) })}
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

          <button
            type="button"
            className={`mkt-starred-chip${query.starred ? " mkt-starred-on" : ""}`}
            aria-pressed={query.starred}
            title="Only the items starred in this browser (no login needed)"
            onClick={() => updateQuery({ starred: !query.starred }, { keepsPreset: true })}
          >
            <span aria-hidden="true">★</span> Starred
            <span className="num mkt-starred-count">{starredIds.size.toLocaleString()}</span>
          </button>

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

      <div className="mkt-table-toolbar">
        <FilterChips chips={chips} onRemove={(key) => setColumnFilter(key, undefined)} onClearAll={clearColumnFilters} />
        <ColumnsPicker columns={MARKET_COLUMNS} prefs={prefs} onToggle={toggle} onReset={reset} />
        <span className="mkt-toolbar-actions">
          <button
            type="button"
            className="btn"
            disabled={filtered.length === 0}
            title="Every filtered and sorted row, not just this page — money in whole copper"
            onClick={() => downloadCsv(csvFilename("market"), MARKET_CSV_HEADER, marketCsvRows(filtered))}
          >
            Download CSV ({filtered.length.toLocaleString()})
          </button>
        </span>
      </div>

      <section className="mkt-table-card">
        <TopScrollbar targetRef={wrapRef} />
        <div className="mkt-table-wrap" ref={wrapRef}>
          <table className="mkt-table">
            <thead>
              <tr>
                <th className="mkt-star-col" scope="col">
                  <button
                    type="button"
                    className="mkt-star-head"
                    aria-pressed={query.starred}
                    aria-label="Starred only"
                    title={query.starred ? "Only starred items — click to show all" : "Only the items starred in this browser"}
                    onClick={() => updateQuery({ starred: !query.starred }, { keepsPreset: true })}
                  >
                    <span aria-hidden="true">★</span>
                    {query.starred && <span className="mkt-filter-dot" aria-hidden="true" />}
                  </button>
                </th>
                {visibleColumns.map((col) => (
                  <ColumnHeader
                    key={col.key}
                    column={col}
                    sort={{ dir: query.sortBy === col.key ? query.sortDir : null, onToggle: () => toggleSort(col.key) }}
                    width={colWidth(prefs, col.key, col.primary)}
                    onResize={resize}
                    values={headerValues}
                    onChange={setColumnFilter}
                  />
                ))}
              </tr>
            </thead>
            <tbody>
              {/* The headers stay mounted at zero rows, so an open column popover never vanishes mid-edit. */}
              {visibleRows.length === 0 && (
                <tr>
                  <td colSpan={visibleColumns.length + 1} className="mkt-state-cell">
                    <div className="mkt-state">
                      {emptyBody === "no-starred" ? (
                        <>
                          <p className="muted">
                            No starred items yet. Tap <span aria-hidden="true">☆</span> on any row to keep it here — stars
                            live in this browser, no login needed.
                          </p>
                          <button type="button" className="btn" onClick={() => updateQuery({ starred: false }, { keepsPreset: true })}>
                            Show all items
                          </button>
                        </>
                      ) : emptyBody === "starred-no-match" ? (
                        <p className="muted">
                          None of your {starredIds.size.toLocaleString()} starred item{starredIds.size === 1 ? "" : "s"} match
                          the current search and filters.
                        </p>
                      ) : emptyBody === "preset" && activePreset ? (
                        <>
                          <p>No {activePreset.label} right now.</p>
                          <p className="muted">This view lists {activePreset.hint}.</p>
                        </>
                      ) : (
                        <p className="muted">No items match your current search and filters.</p>
                      )}
                      {hasNonDefaultFilters && emptyBody !== "no-starred" && (
                        <button type="button" className="btn" onClick={resetFilters}>
                          Reset filters
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )}
              {visibleRows.map((item) => {
                const kind = itemKind(item);
                const pct = deltaPct(item);
                const name = itemDisplayName(item);
                const verdict = verdictForItem(item);
                const minLooksBait = item.low30 > 0 && item.min_price > 0 && item.min_price < item.low30 * BAIT_LOW30_RATIO;
                // The fresh floor well above Min: the cheap listing is an older, still-unsold wall, not the clearing price.
                const staleFloor = staleFloorGapPct(item);
                // One cell per column key; hidden columns are simply not rendered.
                const cells: Record<(typeof MARKET_COLUMNS)[number]["key"], ReactNode> = {
                  name: (
                    <HoverTooltip className="mkt-item-cell" content={<ItemTooltipCard item={item} windowLabels={windowLabels} iconBaseUrl={iconBaseUrl} />}>
                      <ItemIcon icon={item.icon} quality={item.quality} iconBaseUrl={iconBaseUrl} />
                      <span className={`mkt-badge mkt-kind-${kind}`}>{kind}</span>
                      <Link
                        to={`/item/${item.item_id}`}
                        className={`mkt-item-link ${qualityClass(item.quality)}`}
                      >
                        {name}
                      </Link>
                      <span className="mkt-item-id">#{item.item_id}</span>
                    </HoverTooltip>
                  ),
                  verdict: (
                    <span
                      title={
                        verdict
                          ? describeVerdict(verdict, effectivePrice(item), item.median_7d, item.sell_price, item.median_24h)
                          : verdictPct(effectivePrice(item), item.median_7d) === null
                            ? "No verdict: no live listing or no 7-day baseline"
                            : undefined
                      }
                    >
                      <VerdictBadge verdict={verdict} />
                    </span>
                  ),
                  low30: item.low30 > 0 ? <Money copper={item.low30} /> : "—",
                  min_price: item.min_price > 0 ? <Money copper={item.min_price} /> : "—",
                  fresh_low: item.fresh_low !== null ? <Money copper={item.fresh_low} /> : "—",
                  median_7d: item.median_7d !== null && item.median_7d > 0 ? <Money copper={item.median_7d} /> : "—",
                  delta_pct:
                    pct !== null ? <span className={deltaClass(pct)}>{formatDeltaPct(pct)}</span> : <span className="muted">—</span>,
                  best_buy_pct: <TimingCell hour={item.best_buy_hour} pct={item.best_buy_pct} side="buy" windowLabels={windowLabels} />,
                  best_sell_pct: <TimingCell hour={item.best_sell_hour} pct={item.best_sell_pct} side="sell" windowLabels={windowLabels} />,
                  supply: item.supply.toLocaleString(),
                  sold_low_day: formatRate(item.sold_low_day),
                  dos: item.dos !== null ? `${item.dos.toFixed(1)}d` : "—",
                  relist_noise: item.relist_noise !== null ? `${item.relist_noise.toFixed(2)}×` : "—",
                  demand_conf: <span className={`mkt-dem mkt-dem-${item.demand_conf}`}>{item.demand_conf}</span>,
                };
                const cellClass: Partial<Record<(typeof MARKET_COLUMNS)[number]["key"], string>> = {
                  min_price: minLooksBait ? "mkt-price-bait" : undefined,
                  fresh_low: staleFloor !== null ? "mkt-stale-floor" : undefined,
                  relist_noise: item.relist_noise !== null && item.relist_noise >= 2 ? "mkt-churn-high" : undefined,
                };
                const cellTitle: Partial<Record<(typeof MARKET_COLUMNS)[number]["key"], string>> = {
                  min_price: minLooksBait ? "Min price is >25% below low30 (possible bait)" : undefined,
                  fresh_low: staleFloor !== null ? `Fresh floor is ${Math.round(staleFloor)}% above Min — the cheapest listing is older than 24h (a stale wall)` : undefined,
                };
                return (
                  <tr key={item.item_id} onClick={(e) => handleRowClick(e, item.item_id)}>
                    <td className="mkt-star-col">
                      <StarButton itemId={item.item_id} name={name} starred={starredIds.has(item.item_id)} onToggle={toggleStar} />
                    </td>
                    {visibleColumns.map((col) => {
                      const width = colWidth(prefs, col.key, col.primary);
                      return (
                        <td
                          key={col.key}
                          className={[col.numeric ? "mkt-num" : undefined, cellClass[col.key], width !== null ? "mkt-col-resized" : undefined].filter(Boolean).join(" ") || undefined}
                          title={cellTitle[col.key]}
                        >
                          {width !== null ? <div className="mkt-col-box" style={{ width }}>{cells[col.key]}</div> : cells[col.key]}
                        </td>
                      );
                    })}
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
      </section>
    </div>
  );
}
