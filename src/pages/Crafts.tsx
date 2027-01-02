/**
 * `/crafts` — the deterministic crafts board (KV `crafts`): every tracked recipe priced once by the collector,
 * joined with the catalog, behind an honest default view (no BoP, an AH sale price, proven demand, a profit).
 * The whole view lives in the URL; the per-column header filters, the sort, resizable / hideable columns, the
 * chips and the top scrollbar are the shared table UI. Hovering a row shows the full reagent cost breakdown and
 * the chevron expands the same breakdown under the row, for touch.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ApiError } from "../lib/api";
import { boundInputText, parseBoundInput } from "../lib/columnFilters";
import type { ActiveChip, BoundSpec, ColumnFilter, FilterValue, RangeFilter } from "../lib/columnFilters";
import { CopyButton } from "../components/CopyButton";
import { csvFilename, downloadCsv } from "../lib/export";
import { formatDealPct } from "../lib/deals";
import {
  CRAFT_CSV_HEADER,
  CRAFT_MAT_SOURCE_LABEL,
  CRAFT_REAGENT_CSV_HEADER,
  DEFAULT_CRAFTS_QUERY,
  DEFAULT_CRAFT_SORT_DIR,
  UNKNOWN,
  buildCraftRows,
  craftAuctionatorLines,
  craftChips,
  craftCsvRows,
  craftFilterState,
  craftItemRole,
  craftName,
  craftReagentCsvRows,
  craftShoppingListText,
  craftSourceLabel,
  craftsColumns,
  depthCap,
  dosDays,
  filterCrafts,
  marginPct,
  netProfit,
  openCraftsGates,
  resetCraftsFilters,
  sellHour,
  sellPct,
  setCraftFilter,
  skillBand,
  soldPerDay,
  sortCrafts,
  type CraftDemandGate,
  type CraftRow,
  type CraftsMeta,
  type CraftsQuery,
  type CraftSortKey,
} from "../lib/crafts";
import { DEFAULT_LEVELING_QUERY, specsForProfession } from "../lib/leveling";
import { catalogIconBaseUrl, fetchCatalog, fetchCrafts, formatCompactDeltaPct, formatRate, itemDisplayName, qualityClass } from "../lib/market";
import { localWindow, timeZoneLabel } from "../lib/timing";
import { craftsSearch, levelingSearch, parseCraftsQuery } from "../lib/url";
import { formatAge } from "../lib/useOps";
import { colWidth } from "../lib/tablePrefs";
import { generatedAtMs } from "../types/ah";
import type { CatalogItem, CraftsPayload, DemandConfidence } from "../types/ah";
import { ItemIcon } from "../components/ItemIcon";
import { Money } from "../components/Money";
import { ColumnHeader } from "../components/market/ColumnHeader";
import { ColumnsPicker } from "../components/market/ColumnsPicker";
import { FilterChips } from "../components/market/FilterChips";
import { HoverTooltip } from "../components/market/ItemHoverTooltip";
import { CraftBreakdown, CraftRowTooltipCard } from "../components/market/ItemTooltipCard";
import { SellWindow } from "../components/market/TimingCell";
import { TopScrollbar } from "../components/market/TopScrollbar";
import { useTablePrefs } from "../components/market/useTablePrefs";
import { Link, useRouter } from "../lib/router";
import "../styles/market.css";

type Load =
  | { status: "loading" }
  | { status: "error"; error: string; notPublished: boolean }
  | { status: "ready"; payload: CraftsPayload; catalog: CatalogItem[] };

const DEMAND_OPTIONS: { value: CraftDemandGate; label: string }[] = [
  { value: "high", label: "High" },
  { value: "med+", label: "Med+" },
  { value: "all", label: "All (incl. illiquid)" },
];
const MONEY: BoundSpec = { type: "money" };
const ITEM_CHIP: ColumnFilter<never> = { key: "item", label: "Item", type: "text", value: () => null };
/** The reagents shown inline in a row (name × qty, tagged); the tooltip and the expanded row list them all. */
const REAGENTS_SHOWN = 3;

const describe = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const wholeOrNull = (text: string): number | null => (/^\d+$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : null);

export function Crafts() {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoad({ status: "loading" });
    // The catalog is only the join (names, icons): without it the board still renders `Item #<id>`.
    void Promise.allSettled([fetchCrafts(), fetchCatalog()]).then(([crafts, catalog]) => {
      if (!alive) return;
      if (crafts.status === "rejected") {
        setLoad({ status: "error", error: describe(crafts.reason), notPublished: crafts.reason instanceof ApiError && crafts.reason.status === 404 });
        return;
      }
      setLoad({ status: "ready", payload: crafts.value, catalog: catalog.status === "fulfilled" ? catalog.value : [] });
    });
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  return (
    <div className="mkt-stack">
      <header className="mkt-page-head">
        <h1>Crafts</h1>
        <p className="muted">Every tracked recipe priced against the live Auction House — reagent cost, conservative sale price, net profit — for crafters who sell.</p>
      </header>
      {load.status === "loading" && (
        <section className="card mkt-state">
          <p className="muted">Loading crafts…</p>
        </section>
      )}
      {load.status === "error" && (
        <section className="card mkt-deals-notice" role={load.notPublished ? "status" : "alert"}>
          <h2>{load.notPublished ? "Crafts snapshot not yet published" : "Could not load crafts"}</h2>
          <p className="muted">
            {load.notPublished ? "Crafts snapshot not yet published — refreshes on the next hourly collector run." : load.error}
          </p>
          <button type="button" className="btn btn-primary" onClick={() => setReloadTick((n) => n + 1)}>
            Retry
          </button>
        </section>
      )}
      {load.status === "ready" && <CraftsBoard payload={load.payload} catalog={load.catalog} iconBaseUrl={catalogIconBaseUrl()} />}
    </div>
  );
}

interface CraftsBoardProps {
  payload: CraftsPayload;
  catalog: readonly CatalogItem[];
  iconBaseUrl: string | null;
  /** Epoch ms, for the snapshot age (injectable in tests). */
  now?: number;
}

/** The filters and the table over an already loaded payload. Pure: no fetching. */
export function CraftsBoard({ payload, catalog, iconBaseUrl, now = Date.now() }: CraftsBoardProps) {
  const { search, navigate } = useRouter();
  const meta: CraftsMeta = useMemo(
    () => ({ professions: payload.professions ?? [], specs: payload.specs ?? [], sources: payload.sources ?? [] }),
    [payload],
  );
  const rows = useMemo(() => buildCraftRows(payload, catalog), [payload, catalog]);
  const specsOf = (profession: string): string[] => specsForProfession(payload, profession);
  // On mount the URL wins; the bare `/crafts` is the default view (a `spec=` the picked profession lacks is dropped).
  const [initial] = useState(() => parseCraftsQuery(search, meta, specsOf) ?? { ...DEFAULT_CRAFTS_QUERY });
  const [query, setQuery] = useState<CraftsQuery>(initial);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set());
  // The 24 possible windows on the viewer's clock; the zone does not change while the page is open.
  const { windowLabels, zone } = useMemo(() => {
    const ref = new Date();
    return { windowLabels: Array.from({ length: 24 }, (_, hour) => localWindow(hour, ref).label), zone: timeZoneLabel(ref) };
  }, []);

  // URL ⇄ state. A `search` that changed since the last run is an external navigation (Back, the Item Detail
  // badge): the URL wins. Otherwise the state changed locally and is mirrored into the URL with replaceState,
  // so `/crafts` stays clean and a copied URL reopens the same view.
  const lastSearch = useRef(search);
  useEffect(() => {
    const searchChanged = lastSearch.current !== search;
    lastSearch.current = search;
    if (searchChanged) {
      const target = parseCraftsQuery(search, meta, specsOf) ?? { ...DEFAULT_CRAFTS_QUERY };
      if (craftsSearch(target) !== craftsSearch(query)) {
        setQuery(target);
        return;
      }
    }
    // State in sync with the URL's meaning: rewrite it to the canonical form whenever the raw query differs
    // (a bare `/crafts` after returning from an item, or a hand-edited URL with stray or unknown parameters).
    const canonical = craftsSearch(query);
    if (canonical !== search) {
      lastSearch.current = canonical;
      navigate(canonical || "/crafts", { replace: true });
    }
  }, [search, query, navigate, meta]);

  const nowUtcHour = new Date().getUTCHours();
  const shown = useMemo(
    () => sortCrafts(filterCrafts(rows, query, meta, nowUtcHour), meta, { key: query.sortBy, dir: query.sortDir }),
    [rows, query, meta, nowUtcHour],
  );
  // What the honest gates (demand, profitable only, BoP) hide under the current filters.
  const relaxed = useMemo(() => filterCrafts(rows, openCraftsGates(query), meta, nowUtcHour).length, [rows, query, meta, nowUtcHour]);
  const gatedHidden = relaxed - shown.length;

  const update = (patch: Partial<CraftsQuery> | ((prev: CraftsQuery) => Partial<CraftsQuery>)) =>
    setQuery((prev) => ({ ...prev, ...(typeof patch === "function" ? patch(prev) : patch) }));
  // Picking another profession drops a specialization it does not have, on either control.
  const setColumnFilter = (key: string, value: FilterValue | undefined) => update((prev) => setCraftFilter(prev, key, value, specsOf));
  const toggleSort = (key: CraftSortKey) =>
    update((prev) => ({ sortBy: key, sortDir: prev.sortBy === key ? (prev.sortDir === "asc" ? "desc" : "asc") : DEFAULT_CRAFT_SORT_DIR[key] }));

  // `?item=<id>`: the recipes that craft or use the item, said plainly, with its own removable chip.
  const item = query.item !== null ? (catalog.find((i) => i.item_id === query.item) ?? null) : null;
  const itemLabel = query.item !== null ? (item ? itemDisplayName(item) : `Item #${query.item}`) : null;
  const itemCounts = useMemo(
    () =>
      query.item === null
        ? null
        : {
            crafted: rows.filter((row) => row.outputItemId === query.item).length,
            used: rows.filter((row) => craftItemRole(row, query.item!) === "reagent").length,
          },
    [rows, query.item],
  );
  // `/leveling` for the picked profession (the payload's first one when the board shows them all).
  const levelingPath = `/leveling${levelingSearch({ ...DEFAULT_LEVELING_QUERY, profession: query.profession ?? meta.professions[0] ?? "" }, meta, meta.professions[0] ?? "")}`;
  const chips: ActiveChip[] = [...craftChips(query, meta), ...(itemLabel ? [{ filter: ITEM_CHIP, text: itemLabel }] : [])];
  const removeChip = (key: string) => (key === "item" ? update({ item: null }) : setColumnFilter(key, undefined));
  const clearColumnFilters = () => update({ search: "", columns: {}, profession: null, skillMin: null, skillMax: null, spec: null, source: null, item: null });

  const profitBounds: RangeFilter = (query.columns.profit as RangeFilter | undefined) ?? { min: null, max: null };
  const hasFilters = craftsSearch(resetCraftsFilters(query)) !== craftsSearch(query);
  const headerValues = craftFilterState(query);
  // Every profession shown keeps every specialization a filter; one picked offers only its own, or none.
  const professionSpecs = useMemo(
    () => (query.profession === null ? meta.specs : specsForProfession(payload, query.profession)),
    [payload, meta.specs, query.profession],
  );
  const columns = useMemo(() => craftsColumns({ ...meta, specs: professionSpecs }), [meta, professionSpecs]);

  // Hidden columns and custom widths live per table in the browser; a hidden column still filters (its chip stays above the table).
  const { prefs, toggle, resize, reset } = useTablePrefs("crafts");
  const wrapRef = useRef<HTMLDivElement>(null);
  const visibleColumns = useMemo(() => columns.filter((col) => col.primary || !prefs.hidden.includes(col.key)), [columns, prefs.hidden]);
  const toggleExpanded = (index: number) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(index)) next.add(index);
      return next;
    });

  const skill = query.skillMax;
  const skillClass = (row: CraftRow): string => {
    if (skill === null || row.req === UNKNOWN) return "";
    if (skill < row.req) return "mkt-skill-unlearned";
    const band = skillBand(row.req, row.yellow, row.green, row.gray, skill);
    return band ? `mkt-skill-${band}` : "";
  };
  const skillTitle = (row: CraftRow): string | undefined =>
    row.req === UNKNOWN ? undefined : `Required skill ${row.req} · Yellow ${row.yellow >= 0 ? row.yellow : "—"} · Green ${row.green >= 0 ? row.green : "—"} · Gray ${row.gray >= 0 ? row.gray : "—"}`;

  return (
    <>
      <p className="muted mkt-deals-meta num">
        Exported {new Date(generatedAtMs(payload.generated_at)).toLocaleString()} · snapshot{" "}
        {payload.latest_snapshot_ts > 0 ? `${formatAge(Math.max(0, now / 1000 - payload.latest_snapshot_ts))} old` : "pending"} · house {payload.house_id} ·{" "}
        {payload.recipes.length.toLocaleString()} recipe{payload.recipes.length === 1 ? "" : "s"} · best-sell windows in local time ({zone})
      </p>

      <section className="mkt-controls" aria-label="Crafts filters">
        <div className="mkt-search-row">
          <div className="mkt-search-wrap">
            <input
              type="text"
              name="q"
              className="mkt-search-input"
              aria-label="Search crafts by output name, item ID, or reagent"
              placeholder="Search: output, item ID, or reagent"
              value={query.search}
              onChange={(e) => update({ search: e.target.value })}
            />
            {query.search && (
              <button type="button" className="mkt-search-clear" aria-label="Clear search" onClick={() => update({ search: "" })}>
                ×
              </button>
            )}
          </div>
        </div>
        {itemLabel && itemCounts && (
          <p className="mkt-preset-hint muted" role="status">
            Showing the recipes that craft or use <strong>{itemLabel}</strong> — {itemCounts.crafted.toLocaleString()} craft{itemCounts.crafted === 1 ? "s" : ""} it,{" "}
            {itemCounts.used.toLocaleString()} use{itemCounts.used === 1 ? "s" : ""} it as a reagent.
          </p>
        )}
        <div className="mkt-filters">
          <div className="mkt-seg" role="group" aria-label="Demand">
            {DEMAND_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className="mkt-seg-btn"
                aria-pressed={query.demand === opt.value}
                title={
                  opt.value === "high"
                    ? "HIGH demand with at least one confident sale"
                    : opt.value === "med+"
                      ? "MED or HIGH demand with at least one confident sale — the honest default"
                      : "Every priced recipe, including LOW demand and outputs with no confident sale"
                }
                onClick={() => update({ demand: opt.value })}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <select name="prof" className="mkt-select" aria-label="Profession" value={query.profession ?? ""} onChange={(e) => update((prev) => setCraftFilter(prev, "profession", e.target.value ? [e.target.value] : [], specsOf))}>
            <option value="">All professions</option>
            {meta.professions.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>

          <div className="mkt-skill-inputs" role="group" aria-label="Skill interval">
            <label htmlFor="craft-skill-min">Min skill</label>
            <input id="craft-skill-min" type="number" inputMode="numeric" min={0} max={999} placeholder="250" value={query.skillMin ?? ""} onChange={(e) => update({ skillMin: wholeOrNull(e.target.value) })} />
            <span aria-hidden="true">–</span>
            <label htmlFor="craft-skill-max">Max skill</label>
            <input id="craft-skill-max" type="number" inputMode="numeric" min={0} max={999} placeholder="300" value={query.skillMax ?? ""} onChange={(e) => update({ skillMax: wholeOrNull(e.target.value) })} />
          </div>

          <MoneyInput
            id="craft-profit-min"
            label="Min profit"
            value={profitBounds.min}
            onCommit={(min) => setColumnFilter("profit", min === null && profitBounds.max === null ? undefined : { min, max: profitBounds.max })}
          />

          {professionSpecs.length > 0 && (
            <select name="spec" className="mkt-select" aria-label="Specialization" value={query.spec ?? ""} onChange={(e) => setColumnFilter("spec", e.target.value ? [e.target.value] : [])}>
              <option value="">Any specialization</option>
              {professionSpecs.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          )}

          <select name="src" className="mkt-select" aria-label="Pattern source" value={query.source ?? ""} onChange={(e) => update({ source: e.target.value || null })}>
            <option value="">Any pattern source</option>
            {meta.sources.map((value) => (
              <option key={value} value={value}>
                {craftSourceLabel(value)}
              </option>
            ))}
          </select>

          <label className="mkt-check">
            <input type="checkbox" checked={query.profitableOnly} onChange={(e) => update({ profitableOnly: e.target.checked })} />
            <span>Profitable only</span>
          </label>
          <label className="mkt-check">
            <input type="checkbox" checked={query.showBop} onChange={(e) => update({ showBop: e.target.checked })} />
            <span>Show BoP</span>
          </label>

          {hasFilters && (
            <button type="button" className="btn mkt-reset-btn" onClick={() => update(resetCraftsFilters)}>
              Reset filters
            </button>
          )}
        </div>
      </section>

      <p className="muted mkt-craft-notes">
        Prices are the collector's own. Each reagent costs the cheapest of the AH going price, the <strong>base vendor price</strong> (no reputation
        discount — Honored would take 10% off), or a sub-craft from the recipe's <em>own</em> profession (cooldown recipes never count as a source). The
        sale price is the lower of the going price and the 7-day median, net of the 5% AH cut; gear also pays the expected 8-hour deposit.
      </p>

      <div className="mkt-summary">
        <span className="num">
          Showing <strong>{shown.length.toLocaleString()}</strong> of <strong>{rows.length.toLocaleString()}</strong> crafts
          {gatedHidden > 0 && <span className="muted"> · {gatedHidden.toLocaleString()} hidden by the demand / profit / BoP gates</span>}
        </span>
        <span>
          Sorted by <strong>{columns.find((col) => col.key === query.sortBy)?.label}</strong> {query.sortDir === "asc" ? "↑" : "↓"}
        </span>
        <span className="mkt-tz-hint">Times in local time ({zone})</span>
      </div>

      <div className="mkt-table-toolbar">
        <FilterChips chips={chips} onRemove={removeChip} onClearAll={clearColumnFilters} />
        <ColumnsPicker columns={columns} prefs={prefs} onToggle={toggle} onReset={reset} />
        <span className="mkt-toolbar-actions">
          <button
            type="button"
            className="btn"
            disabled={shown.length === 0}
            onClick={() => downloadCsv(csvFilename("crafts", query.profession ?? "all"), CRAFT_CSV_HEADER, craftCsvRows(shown))}
          >
            Download CSV ({shown.length.toLocaleString()})
          </button>
          <Link className="btn" to={levelingPath} title={query.profession ? `The cheapest skill-up path for ${query.profession}, with a shopping list` : "Open the Leveling planner"}>
            Plan leveling →
          </Link>
        </span>
      </div>

      <section className="mkt-table-card" aria-label="Crafts">
        <TopScrollbar targetRef={wrapRef} />
        <div className="mkt-table-wrap" ref={wrapRef}>
          <table className="mkt-table mkt-crafts-table">
            <thead>
              <tr>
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
              {shown.length === 0 && (
                <tr>
                  <td colSpan={visibleColumns.length} className="mkt-state-cell">
                    <div className="mkt-state">
                      {itemLabel && itemCounts ? (
                        <p>
                          No craft of {itemLabel} passes the current filters — {itemCounts.crafted.toLocaleString()} craft{itemCounts.crafted === 1 ? "s" : ""} it,{" "}
                          {itemCounts.used.toLocaleString()} use{itemCounts.used === 1 ? "s" : ""} it.
                        </p>
                      ) : rows.length === 0 ? (
                        <p className="muted">The crafts snapshot carries no recipes yet.</p>
                      ) : (
                        <p className="muted">No crafts match your current search and filters.</p>
                      )}
                      {gatedHidden > 0 && (
                        <>
                          <p className="muted">
                            {gatedHidden.toLocaleString()} recipe{gatedHidden === 1 ? " is" : "s are"} hidden by the demand / profit / BoP gates.
                          </p>
                          <button type="button" className="btn" onClick={() => update(openCraftsGates)}>
                            Show illiquid &amp; unprofitable
                          </button>
                        </>
                      )}
                      {hasFilters && (
                        <button type="button" className="btn" onClick={() => update(resetCraftsFilters)}>
                          Reset filters
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )}
              {shown.map((row) => {
                const name = craftName(row);
                const isExpanded = expanded.has(row.index);
                const net = netProfit(row);
                const margin = marginPct(row);
                const sold = soldPerDay(row);
                const dos = dosDays(row);
                const pct = sellPct(row);
                const cap = depthCap(row);
                const priced = row.matCost !== UNKNOWN;
                const breakdown = <CraftBreakdown row={row} windowLabels={windowLabels} skill={skill} />;
                // One cell per column key; hidden columns are simply not rendered.
                const cells: Record<CraftSortKey, ReactNode> = {
                  name: (
                    <HoverTooltip
                      className="mkt-item-cell"
                      wide
                      // An expanded row already shows this card under it: no second copy on hover.
                      content={isExpanded ? null : <CraftRowTooltipCard row={row} windowLabels={windowLabels} iconBaseUrl={iconBaseUrl} skill={skill} />}
                    >
                      <button
                        type="button"
                        className="mkt-craft-expand"
                        aria-expanded={isExpanded}
                        aria-controls={`craft-detail-${row.index}`}
                        aria-label={`${isExpanded ? "Hide" : "Show"} the reagent breakdown for ${name}`}
                        title="Reagent breakdown"
                        onClick={() => toggleExpanded(row.index)}
                      >
                        {isExpanded ? "▾" : "▸"}
                      </button>
                      <ItemIcon icon={row.icon} quality={row.quality} iconBaseUrl={iconBaseUrl} />
                      {row.outputItemId > 0 ? (
                        <Link to={`/item/${row.outputItemId}`} className={`mkt-item-link ${qualityClass(row.quality)}`}>
                          {name}
                        </Link>
                      ) : (
                        <span className={`mkt-item-link ${qualityClass(row.quality)}`}>{name}</span>
                      )}
                      {row.boe === -1 && (
                        <span className="mkt-badge mkt-craft-unverified" title="Custom Forever item: Blizzard's data cannot verify that it binds when equipped">
                          Unverified
                        </span>
                      )}
                      {row.boe === 0 && (
                        <span className="mkt-badge mkt-craft-bop" title="Binds when picked up — never sold on the AH, so no AH profit">
                          BoP
                        </span>
                      )}
                      {net !== null && row.deposit === UNKNOWN && (
                        <span
                          className="mkt-badge mkt-craft-deposit-unknown"
                          title="Deposit unknown: a custom item Blizzard's static API does not know has no vendor sell price, so the expected deposit is not deducted"
                        >
                          Deposit ?
                        </span>
                      )}
                    </HoverTooltip>
                  ),
                  profession: row.profession ? <span className="mkt-badge mkt-kind-ITM">{row.profession}</span> : <span className="muted">—</span>,
                  skill: (
                    <span className={["num", skillClass(row)].filter(Boolean).join(" ")} title={skillTitle(row)}>
                      {row.req === UNKNOWN ? "—" : row.req}
                    </span>
                  ),
                  mat_cost: priced ? <Money copper={row.matCost} /> : <span className="muted">—</span>,
                  sale_price: row.salePrice > 0 ? (
                    <span className="mkt-craft-qty">
                      <Money copper={row.salePrice} />
                      {row.outputQty > 1 && <span className="muted"> × {row.outputQty}</span>}
                    </span>
                  ) : (
                    <span className="muted">—</span>
                  ),
                  net_profit:
                    net === null ? (
                      <span className="muted">—</span>
                    ) : (
                      <span className={net > 0 ? "mkt-deals-profit" : net < 0 ? "mkt-craft-loss" : undefined}>
                        <Money copper={net} />
                      </span>
                    ),
                  margin_pct: margin === null ? <span className="muted">—</span> : formatDealPct(margin),
                  demand: row.demand ? <Demand value={row.demand} /> : <span className="muted">—</span>,
                  sold_day: sold === null ? <span className="muted">—</span> : formatRate(sold),
                  dos: dos === null ? <span className="muted">—</span> : `${dos.toFixed(1)}d`,
                  depth: cap === null ? <span className="muted">—</span> : cap.toLocaleString(),
                  sell_hour: (
                    <SellWindow hour={sellHour(row)} windowLabels={windowLabels}>
                      {pct !== null ? formatCompactDeltaPct(pct) : ""}
                    </SellWindow>
                  ),
                  spec: row.spec || <span className="muted">—</span>,
                  source:
                    row.sources.length > 0 ? (
                      <span className="mkt-craft-sources">
                        {row.sources.map((value) => (
                          <span key={value} className="mkt-badge mkt-meta-badge">
                            {craftSourceLabel(value)}
                          </span>
                        ))}
                      </span>
                    ) : (
                      <span className="muted">—</span>
                    ),
                  reagents: (
                    <ul className="mkt-craft-reagents">
                      {row.reagents.slice(0, REAGENTS_SHOWN).map((reagent, i) => (
                        <li key={`${reagent.itemId}:${i}`}>
                          {reagent.itemId > 0 ? (
                            <Link to={`/item/${reagent.itemId}`}>{reagent.name ?? `Item #${reagent.itemId}`}</Link>
                          ) : (
                            <span>{reagent.name ?? `Item #${reagent.itemId}`}</span>
                          )}
                          <span className="muted">× {reagent.qty}</span>
                          {reagent.source === "vendor" && (
                            <span className="mkt-badge mkt-deals-vendor" title="Bought from a vendor: base price, no reputation discount">
                              {CRAFT_MAT_SOURCE_LABEL.vendor}
                            </span>
                          )}
                          {reagent.source === "subcraft" && (
                            <span className="mkt-badge mkt-deals-subcraft" title="Cheaper to craft from this profession's own recipes than to buy">
                              {CRAFT_MAT_SOURCE_LABEL.subcraft}
                            </span>
                          )}
                        </li>
                      ))}
                      {row.reagents.length > REAGENTS_SHOWN && (
                        <li className="muted">+{row.reagents.length - REAGENTS_SHOWN} more</li>
                      )}
                    </ul>
                  ),
                };
                return (
                  <Fragment key={row.index}>
                    <tr>
                      {visibleColumns.map((col) => {
                        const width = colWidth(prefs, col.key, col.primary);
                        return (
                          <td
                            key={col.key}
                            className={[col.numeric ? "mkt-num" : undefined, width !== null ? "mkt-col-resized" : undefined].filter(Boolean).join(" ") || undefined}
                          >
                            {width !== null ? <div className="mkt-col-box" style={{ width }}>{cells[col.key]}</div> : cells[col.key]}
                          </td>
                        );
                      })}
                    </tr>
                    {isExpanded && (
                      <tr className="mkt-craft-detail" id={`craft-detail-${row.index}`}>
                        <td colSpan={visibleColumns.length}>
                          <div className="mkt-tip mkt-tip-inline">
                            <div className="mkt-tip-export" aria-label={`Shopping list for ${name}`}>
                              <span className="mkt-tip-export-label">Shopping list</span>
                              <CopyButton label="Copy list" text={craftShoppingListText(row)} />
                              {row.reagents.some((reagent) => reagent.source === "ah") && (
                                <CopyButton label="Copy Auctionator searches" text={craftAuctionatorLines(row)} copiedLabel="Searches copied ✓" />
                              )}
                              <button type="button" className="btn" onClick={() => downloadCsv(csvFilename("craft", row.outputItemId), CRAFT_REAGENT_CSV_HEADER, craftReagentCsvRows(row))}>
                                Download (CSV)
                              </button>
                            </div>
                            {breakdown}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function Demand({ value }: { value: DemandConfidence }) {
  return <span className={`mkt-dem mkt-dem-${value}`}>{value}</span>;
}

/** A WoW-money bound typed as a person writes it (`50s`, `1g`, `5g`), applied on Enter or blur; it reopens in the canonical coins. */
function MoneyInput({ id, label, value, onCommit }: { id: string; label: string; value: number | null; onCommit: (next: number | null) => void }) {
  const [text, setText] = useState(() => boundInputText(MONEY, value));
  const [error, setError] = useState<string | null>(null);
  // A change from outside (the chip removed, the column popover edited) reopens the input in its canonical form.
  useEffect(() => {
    setText(boundInputText(MONEY, value));
    setError(null);
  }, [value]);
  const commit = () => {
    const parsed = parseBoundInput(MONEY, text);
    setError(parsed.error);
    if (parsed.error !== null || parsed.value === value) return;
    onCommit(parsed.value);
  };
  const errorId = `${id}-error`;
  return (
    <div className="mkt-money-field">
      <label className="mkt-pop-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type="text"
        className={`mkt-pop-input${error ? " mkt-pop-invalid" : ""}`}
        value={text}
        placeholder="e.g. 50s, 1g"
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          commit();
        }}
      />
      {error && (
        <span id={errorId} className="mkt-pop-error">
          {error}
        </span>
      )}
    </div>
  );
}
