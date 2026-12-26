import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { MAX_LIST_ENTRIES, MAX_WATCHLIST_COPPER } from "../../../functions/_lib/config-validation";
import {
  evaluateWatchlistTarget,
  isStaleCap,
  searchCatalog,
  suggestedCapCopper,
  suggestedMinDepth,
} from "../../lib/alerts";
import { shardForItem } from "../../lib/market";
import { formatMoney, parseMoney } from "../../lib/money";
import { Link } from "../../lib/router";
import type { CatalogItem, ItemShardPayload, WatchlistEntry } from "../../types/ah";
import { Money } from "../Money";

interface WatchlistPanelProps {
  watchlist: WatchlistEntry[];
  catalog: CatalogItem[];
  catalogById: Map<number, CatalogItem>;
  shards: Map<number, ItemShardPayload | null>;
  shardsLoading: boolean;
  addItemId: number | null;
  resetKey: number;
  onClearAddParam: () => void;
  onChange: (next: WatchlistEntry[]) => void;
  onInputErrorsChange: (errors: Record<string, string>) => void;
}

const STATUS_LABEL: Record<ReturnType<typeof evaluateWatchlistTarget>["status"], string> = {
  would_trigger: "WOULD TRIGGER",
  thin_depth: "Thin depth",
  above_cap: "Above cap",
  no_book: "No book",
};

export function WatchlistPanel({
  watchlist,
  catalog,
  catalogById,
  shards,
  shardsLoading,
  addItemId,
  resetKey,
  onClearAddParam,
  onChange,
  onInputErrorsChange,
}: WatchlistPanelProps) {
  const [addOpen, setAddOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [addName, setAddName] = useState("");
  const [addCapText, setAddCapText] = useState("");
  const [addDepthText, setAddDepthText] = useState("1");
  const [addError, setAddError] = useState<string | null>(null);
  const [alreadyWatchedId, setAlreadyWatchedId] = useState<number | null>(null);

  const [rawCaps, setRawCaps] = useState<Record<number, string>>({});
  const [rawDepths, setRawDepths] = useState<Record<number, string>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});

  // Clear local raw text buffers whenever parent reloads/discards/saves config.
  useEffect(() => {
    setRawCaps({});
    setRawDepths({});
    setRowErrors({});
  }, [resetKey]);

  useEffect(() => {
    onInputErrorsChange(rowErrors);
  }, [rowErrors, onInputErrorsChange]);

  useEffect(() => () => onInputErrorsChange({}), [onInputErrorsChange]);

  const watchedIds = useMemo(() => new Set(watchlist.map((entry) => entry.item_id)), [watchlist]);
  const prefillState = useRef<{ id: number; withCatalog: boolean } | null>(null);

  // Pre-fill Add Target when navigated via `/alerts?add=<item_id>` from ItemDetail.
  useEffect(() => {
    if (addItemId === null) {
      prefillState.current = null;
      return;
    }
    const item = catalogById.get(addItemId);
    const hasCatalog = item !== undefined;
    if (prefillState.current?.id === addItemId && (prefillState.current.withCatalog || !hasCatalog)) {
      return;
    }
    prefillState.current = { id: addItemId, withCatalog: hasCatalog };
    if (watchedIds.has(addItemId)) {
      setAlreadyWatchedId(addItemId);
      setAddOpen(false);
      return;
    }
    setAlreadyWatchedId(null);
    setAddOpen(true);
    setSelectedId(addItemId);
    setQuery(item?.name ?? String(addItemId));
    setAddName(item?.name ?? "");
    setAddCapText(item ? formatMoney(suggestedCapCopper(item)) : "");
    setAddDepthText(String(item ? suggestedMinDepth(item) : 1));
    setAddError(null);
  }, [addItemId, catalogById, watchedIds]);

  const matches = useMemo(() => searchCatalog(catalog, query, 15), [catalog, query]);
  const selectedItem = selectedId !== null ? catalogById.get(selectedId) : undefined;
  const parsedAddCap = addCapText.trim() ? parseMoney(addCapText) : null;
  const addCapValid =
    parsedAddCap !== null && Number.isSafeInteger(parsedAddCap) && parsedAddCap >= 1 && parsedAddCap <= MAX_WATCHLIST_COPPER;
  const addStale = addCapValid && isStaleCap(parsedAddCap, selectedItem?.median_7d);

  const selectCatalogItem = (item: CatalogItem) => {
    setSelectedId(item.item_id);
    setQuery(item.name ? `${item.name} (#${item.item_id})` : `#${item.item_id}`);
    setAddName(item.name ?? "");
    setAddCapText(formatMoney(suggestedCapCopper(item)));
    setAddDepthText(String(suggestedMinDepth(item)));
    setAddError(null);
    setAlreadyWatchedId(watchedIds.has(item.item_id) ? item.item_id : null);
  };

  const handleQueryChange = (value: string) => {
    setQuery(value);
    setAddError(null);
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const id = Number(trimmed);
      if (Number.isSafeInteger(id) && id >= 1) {
        setSelectedId(id);
        const found = catalogById.get(id);
        if (found) {
          setAddName(found.name ?? "");
        }
        return;
      }
    }
    setSelectedId(null);
  };

  const resetAddForm = () => {
    setAddOpen(false);
    setQuery("");
    setSelectedId(null);
    setAddName("");
    setAddCapText("");
    setAddDepthText("1");
    setAddError(null);
    if (addItemId !== null) onClearAddParam();
  };

  const handleAddSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (watchlist.length >= MAX_LIST_ENTRIES) {
      setAddError(`Watchlist is limited to ${MAX_LIST_ENTRIES} items.`);
      return;
    }
    if (selectedId === null || !Number.isSafeInteger(selectedId) || selectedId < 1) {
      setAddError("Pick an item from the catalog or enter a positive numeric item ID.");
      return;
    }
    if (watchedIds.has(selectedId)) {
      setAddError(`Item #${selectedId} is already in your watchlist.`);
      setAlreadyWatchedId(selectedId);
      return;
    }
    if (!addCapValid || parsedAddCap === null) {
      setAddError("Enter a valid max unit cap (e.g. 16g, 19s, 7s50c, or copper >= 1).");
      return;
    }
    const minDepth = Number(addDepthText.trim());
    if (!Number.isSafeInteger(minDepth) || minDepth < 1) {
      setAddError("Min depth must be a whole number >= 1.");
      return;
    }
    const name = (addName.trim() || selectedItem?.name || "").slice(0, 200);
    onChange([
      ...watchlist,
      {
        item_id: selectedId,
        name,
        max_unit_copper: parsedAddCap,
        min_depth: minDepth,
        enabled: true,
      },
    ]);
    resetAddForm();
  };

  const setRowError = (key: string, message: string | null) => {
    setRowErrors((prev) => {
      if (message === null) {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      if (prev[key] === message) return prev;
      return { ...prev, [key]: message };
    });
  };

  const updateEntry = (itemId: number, patch: Partial<WatchlistEntry>) => {
    onChange(watchlist.map((entry) => (entry.item_id === itemId ? { ...entry, ...patch } : entry)));
  };

  const removeEntry = (itemId: number) => {
    setRawCaps((prev) => {
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
    setRawDepths((prev) => {
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
    setRowError(`wl-cap-${itemId}`, null);
    setRowError(`wl-depth-${itemId}`, null);
    onChange(watchlist.filter((entry) => entry.item_id !== itemId));
  };

  return (
    <div className="alerts-stack">
      <section className="card">
        <div className="alerts-section-head">
          <div>
            <h2>Watchlist Targets ({watchlist.length})</h2>
            <p className="muted alerts-sub">
              Phone alerts fire when live listings at or below your max cap meet your minimum depth.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => (addOpen ? resetAddForm() : setAddOpen(true))}
          >
            {addOpen ? "Close" : "+ Add target"}
          </button>
        </div>

        {alreadyWatchedId !== null && (
          <div className="alerts-notice alerts-notice-amber" role="status">
            <span>
              Item #{alreadyWatchedId} ({catalogById.get(alreadyWatchedId)?.name ?? "watched"}) is already in your watchlist — edit it inline below.
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setAlreadyWatchedId(null);
                if (addItemId !== null) onClearAddParam();
              }}
            >
              Dismiss
            </button>
          </div>
        )}

        {addOpen && (
          <form className="alerts-add-box" onSubmit={handleAddSubmit}>
            <div className="alerts-add-grid">
              <div className="alerts-picker">
                <label>
                  Search item (name or ID)
                  <input
                    type="text"
                    value={query}
                    placeholder="e.g. Black Lotus, Thorium Bar, or 13468"
                    onChange={(event) => handleQueryChange(event.target.value)}
                    autoComplete="off"
                  />
                </label>
                {query.trim() && selectedItem === undefined && matches.length > 0 && (
                  <ul className="alerts-suggestions" role="listbox" aria-label="Catalog matches">
                    {matches.map((item) => {
                      const watched = watchedIds.has(item.item_id);
                      return (
                        <li key={item.item_id}>
                          <button
                            type="button"
                            className="alerts-suggestion-btn"
                            disabled={watched}
                            onClick={() => selectCatalogItem(item)}
                          >
                            <span>
                              {item.name ?? `Item #${item.item_id}`} <span className="muted num">#{item.item_id}</span>
                              {watched && <span className="muted"> · watched</span>}
                            </span>
                            <span className="num muted">
                              low30 <Money copper={item.low30} />
                              {item.median_7d != null && (
                                <>
                                  {" · 7d "}
                                  <Money copper={item.median_7d} />
                                </>
                              )}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <label>
                Label (optional)
                <input
                  type="text"
                  value={addName}
                  maxLength={200}
                  placeholder={selectedItem?.name ?? "Item display name"}
                  onChange={(event) => setAddName(event.target.value)}
                />
              </label>

              <label>
                Max unit cap
                <input
                  type="text"
                  value={addCapText}
                  placeholder="16g, 19s, 7s50c, or copper"
                  onChange={(event) => {
                    setAddCapText(event.target.value);
                    setAddError(null);
                  }}
                />
                <span className="alerts-hint num">
                  {addCapText.trim()
                    ? addCapValid && parsedAddCap !== null
                      ? `= ${formatMoney(parsedAddCap)} (${parsedAddCap.toLocaleString()}c)`
                      : "Invalid price — try 16g, 19s, 7s50c, or copper"
                    : "Accepts 16g, 19s, 7s50c, or copper"}
                </span>
              </label>

              <label>
                Min depth
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={addDepthText}
                  onChange={(event) => {
                    setAddDepthText(event.target.value);
                    setAddError(null);
                  }}
                />
                <span className="alerts-hint">Minimum units available at &lt;= cap</span>
              </label>
            </div>

            {selectedItem && (
              <div className="alerts-ref-strip num">
                <span>
                  Selected: <strong>{selectedItem.name ?? `#${selectedItem.item_id}`}</strong> (#{selectedItem.item_id})
                </span>
                <span>Current low30: <Money copper={selectedItem.low30} /></span>
                <span>7d median: {selectedItem.median_7d != null ? <Money copper={selectedItem.median_7d} /> : "—"}</span>
                <span>Suggested cap: <Money copper={suggestedCapCopper(selectedItem)} /></span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setAddCapText(formatMoney(suggestedCapCopper(selectedItem)));
                    setAddDepthText(String(suggestedMinDepth(selectedItem)));
                  }}
                >
                  Use suggested
                </button>
                {addStale && (
                  <span className="badge badge-warn" title="Your cap is at or above the 7-day median">
                    STALE CAP
                  </span>
                )}
              </div>
            )}

            {addError && (
              <p className="error alerts-inline-err" role="alert">
                {addError}
              </p>
            )}

            <div className="alerts-add-actions">
              <button type="submit" className="btn btn-primary" disabled={selectedId === null || !addCapValid}>
                Add to watchlist
              </button>
              <button type="button" className="btn" onClick={resetAddForm}>
                Cancel
              </button>
            </div>
          </form>
        )}

        {watchlist.length === 0 ? (
          <p className="muted alerts-empty">
            No watchlist targets yet. Click <strong>+ Add target</strong> above or use <strong>+ Watchlist</strong> on any item page.
          </p>
        ) : (
          <div className="alerts-table-wrap">
            <table className="alerts-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="num">Low30</th>
                  <th className="num">7d Median</th>
                  <th>Max Cap</th>
                  <th>Min Depth</th>
                  <th className="num">Live Depth</th>
                  <th>Cap Check</th>
                  <th>Active</th>
                  <th aria-label="Remove" />
                </tr>
              </thead>
              <tbody>
                {watchlist.map((entry) => {
                  const cat = catalogById.get(entry.item_id);
                  const shard = shards.get(shardForItem(entry.item_id));
                  const book = shard?.books[String(entry.item_id)];
                  const evalResult = evaluateWatchlistTarget(entry, cat, book);
                  const capRaw = rawCaps[entry.item_id] ?? formatMoney(entry.max_unit_copper);
                  const depthRaw = rawDepths[entry.item_id] ?? String(entry.min_depth);
                  const capErr = rowErrors[`wl-cap-${entry.item_id}`];
                  const depthErr = rowErrors[`wl-depth-${entry.item_id}`];
                  const highlighted = alreadyWatchedId === entry.item_id;

                  return (
                    <tr
                      key={entry.item_id}
                      className={`${!entry.enabled ? "alerts-row-dim" : ""} ${highlighted ? "alerts-row-highlight" : ""}`}
                    >
                      <td>
                        <div className="alerts-item-cell">
                          <Link to={`/item/${entry.item_id}`} className="alerts-item-link">
                            {entry.name || cat?.name || `Item #${entry.item_id}`}
                          </Link>
                          <span className="muted num alerts-id">#{entry.item_id}</span>
                        </div>
                      </td>
                      <td className="num">{cat ? <Money copper={cat.low30} /> : <span className="muted">—</span>}</td>
                      <td className="num">
                        {cat?.median_7d != null ? <Money copper={cat.median_7d} /> : <span className="muted">—</span>}
                      </td>
                      <td>
                        <input
                          type="text"
                          aria-label={`Max cap for ${entry.name || entry.item_id}`}
                          className={`alerts-inline-input alerts-money-input num ${capErr ? "alerts-input-invalid" : ""}`}
                          value={capRaw}
                          onChange={(event) => {
                            const text = event.target.value;
                            setRawCaps((prev) => ({ ...prev, [entry.item_id]: text }));
                            const parsed = parseMoney(text);
                            if (
                              parsed === null ||
                              !Number.isSafeInteger(parsed) ||
                              parsed < 1 ||
                              parsed > MAX_WATCHLIST_COPPER
                            ) {
                              setRowError(
                                `wl-cap-${entry.item_id}`,
                                `Watchlist #${entry.item_id} cap must be valid money (e.g. 16g, 19s, 7s50c)`,
                              );
                            } else {
                              setRowError(`wl-cap-${entry.item_id}`, null);
                              updateEntry(entry.item_id, { max_unit_copper: parsed });
                            }
                          }}
                          onBlur={() => {
                            if (!capErr) {
                              setRawCaps((prev) => {
                                const next = { ...prev };
                                delete next[entry.item_id];
                                return next;
                              });
                            }
                          }}
                        />
                      </td>
                      <td>
                        <input
                          type="number"
                          min={1}
                          step={1}
                          aria-label={`Min depth for ${entry.name || entry.item_id}`}
                          className={`alerts-inline-input alerts-depth-input num ${depthErr ? "alerts-input-invalid" : ""}`}
                          value={depthRaw}
                          onChange={(event) => {
                            const text = event.target.value;
                            setRawDepths((prev) => ({ ...prev, [entry.item_id]: text }));
                            const parsed = Number(text);
                            if (!text.trim() || !Number.isSafeInteger(parsed) || parsed < 1) {
                              setRowError(
                                `wl-depth-${entry.item_id}`,
                                `Watchlist #${entry.item_id} min depth must be an integer >= 1`,
                              );
                            } else {
                              setRowError(`wl-depth-${entry.item_id}`, null);
                              updateEntry(entry.item_id, { min_depth: parsed });
                            }
                          }}
                          onBlur={() => {
                            if (!depthErr) {
                              setRawDepths((prev) => {
                                const next = { ...prev };
                                delete next[entry.item_id];
                                return next;
                              });
                            }
                          }}
                        />
                      </td>
                      <td className="num">
                        {evalResult.depthAtCap !== null ? (
                          <span>
                            {evalResult.depthAtCap.toLocaleString()}{" "}
                            <span className="muted">/ {entry.min_depth.toLocaleString()}</span>
                          </span>
                        ) : shardsLoading && !shards.has(shardForItem(entry.item_id)) ? (
                          <span className="muted">loading…</span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        <div className="alerts-badges">
                          <span className={`badge badge-${evalResult.status}`}>
                            {STATUS_LABEL[evalResult.status]}
                          </span>
                          {!entry.enabled && <span className="badge badge-muted">Paused</span>}
                          {evalResult.staleCap && (
                            <span
                              className="badge badge-warn"
                              title={`Cap ${formatMoney(entry.max_unit_copper)} >= 7d median ${cat?.median_7d != null ? formatMoney(cat.median_7d) : ""}`}
                            >
                              STALE CAP
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          className="alerts-check"
                          aria-label={`Enable ${entry.name || entry.item_id}`}
                          checked={entry.enabled}
                          onChange={(event) => updateEntry(entry.item_id, { enabled: event.target.checked })}
                        />
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => removeEntry(entry.item_id)}
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
