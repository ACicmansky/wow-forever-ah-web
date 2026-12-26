/** Searchable, filterable, multi-column sortable Auction House catalog browser whose whole view lives in the URL. */
import { useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent } from "react";
import {
  BAIT_LOW30_RATIO,
  CATALOG_PRESETS,
  DEFAULT_CATALOG_QUERY,
  DEFAULT_SORT_DIR,
  SORT_LABELS,
  TABLE_SORT_KEYS,
  applyPreset,
  catalogIconBaseUrl,
  clearPreset,
  deltaPct,
  fetchCatalog,
  filterAndSortCatalog,
  formatCompactDeltaPct,
  formatDeltaPct,
  formatRate,
  itemDisplayName,
  itemKind,
  presetById,
} from "../lib/market";
import type { CatalogDemandFilter, CatalogKindFilter, CatalogPreset, CatalogQuery, CatalogSortKey, SortDir } from "../lib/market";
import type { CatalogItem } from "../types/ah";
import { readStarred, toggleStarred } from "../lib/starred";
import { localWindow, timeZoneLabel } from "../lib/timing";
import { marketSearch, parseMarketQuery } from "../lib/url";
import { describeVerdict, effectivePrice, verdictForItem, verdictPct } from "../lib/verdict";
import { ItemIcon } from "../components/ItemIcon";
import { Money } from "../components/Money";
import { StarButton } from "../components/StarButton";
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

const COLUMNS: ColumnDef[] = TABLE_SORT_KEYS.map((key) => ({
  key,
  label: SORT_LABELS[key],
  numeric: key !== "name",
  defaultDir: DEFAULT_SORT_DIR[key],
}));

// The view a visitor left behind when they open an item, used when they come back to the bare `/` (a URL
// that carries Market keys always wins — the URL is the shareable source of truth).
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

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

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
  const updateQuery = (patch: Partial<CatalogQuery>, { keepsPreset = false } = {}) => {
    setQuery((prev) => ({ ...(keepsPreset ? prev : applyPreset(prev, null)), ...patch }));
    setPage(1);
  };

  const toggleSort = (col: ColumnDef) => {
    setQuery((prev) =>
      prev.sortBy === col.key
        ? { ...applyPreset(prev, null), sortDir: prev.sortDir === "asc" ? "desc" : "asc" }
        : { ...applyPreset(prev, null), sortBy: col.key, sortDir: col.defaultDir },
    );
    setPage(1);
  };

  const togglePreset = (id: CatalogPreset) => {
    // Clicking the active preset switches it off: the demand gate and ranking it set go back to the defaults.
    setQuery((prev) => (prev.preset === id ? clearPreset(prev) : applyPreset(prev, id)));
    setPage(1);
  };

  const toggleStar = (itemId: number) => setStarredIds(new Set(toggleStarred(itemId)));

  const hasNonDefaultFilters =
    query.search !== "" ||
    query.kind !== DEFAULT_CATALOG_QUERY.kind ||
    query.demand !== DEFAULT_CATALOG_QUERY.demand ||
    query.quality !== DEFAULT_CATALOG_QUERY.quality ||
    query.hideRandomSuffix !== DEFAULT_CATALOG_QUERY.hideRandomSuffix ||
    query.starred ||
    query.preset !== null;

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

      <section className="mkt-table-card">
        {visibleRows.length === 0 ? (
          <div className="mkt-state">
            {emptyBody === "no-starred" ? (
              <>
                <p className="muted">
                  No starred items yet. Tap <span aria-hidden="true">☆</span> on any row to keep it here — stars live in
                  this browser, no login needed.
                </p>
                <button type="button" className="btn" onClick={() => updateQuery({ starred: false }, { keepsPreset: true })}>
                  Show all items
                </button>
              </>
            ) : emptyBody === "starred-no-match" ? (
              <p className="muted">
                None of your {starredIds.size.toLocaleString()} starred item{starredIds.size === 1 ? "" : "s"} match the
                current search and filters.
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
        ) : (
          <>
            <div className="mkt-table-wrap">
              <table className="mkt-table">
                <thead>
                  <tr>
                    <th className="mkt-star-col" scope="col" aria-label="Starred" />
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
                    const name = itemDisplayName(item);
                    const verdict = verdictForItem(item);
                    const minLooksBait = item.low30 > 0 && item.min_price > 0 && item.min_price < item.low30 * BAIT_LOW30_RATIO;
                    return (
                      <tr key={item.item_id} onClick={(e) => handleRowClick(e, item.item_id)}>
                        <td className="mkt-star-col">
                          <StarButton itemId={item.item_id} name={name} starred={starredIds.has(item.item_id)} onToggle={toggleStar} />
                        </td>
                        <td>
                          <div className="mkt-item-cell">
                            <ItemIcon icon={item.icon} quality={item.quality} iconBaseUrl={iconBaseUrl} />
                            <span className={`mkt-badge mkt-kind-${kind}`}>{kind}</span>
                            <Link
                              to={`/item/${item.item_id}`}
                              className={`mkt-item-link ${qualityClass(item.quality)}`}
                            >
                              {name}
                            </Link>
                            <span className="mkt-item-id">#{item.item_id}</span>
                          </div>
                        </td>
                        <td>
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
