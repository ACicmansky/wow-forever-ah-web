/** Segment 4: Watchlist, Alert Rules Editor, and Last-Run Rejection Inspector (`/alerts`). */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { InspectorPanel } from "../components/alerts/InspectorPanel";
import { RulesPanel } from "../components/alerts/RulesPanel";
import { SaveBar } from "../components/alerts/SaveBar";
import { WatchlistPanel } from "../components/alerts/WatchlistPanel";
import {
  diffConfigs,
  fetchAlertCandidates,
  fetchAlertConfig,
  normalizeConfigForEditor,
  saveAlertConfig,
  validateSharedAlertConfig,
  type EditorAlertConfig,
  type ValidationError,
} from "../lib/alerts";
import { fetchCatalog, fetchItemShard, shardForItem } from "../lib/market";
import { formatTime } from "../lib/useOps";
import type { AlertCandidatesPayload, CatalogItem, ItemShardPayload, SharedAlertConfig } from "../types/ah";
import "../styles/alerts.css";

type Tab = "watchlist" | "rules" | "inspector";

function readAddParam(): number | null {
  const raw = new URLSearchParams(window.location.search).get("add");
  if (!raw || !/^\d+$/.test(raw.trim())) return null;
  const id = Number(raw.trim());
  return Number.isSafeInteger(id) && id >= 1 ? id : null;
}

const describe = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function Alerts() {
  const [tab, setTab] = useState<Tab>("watchlist");
  const [addItemId, setAddItemId] = useState<number | null>(readAddParam);

  const [loadedRaw, setLoadedRaw] = useState<SharedAlertConfig | null>(null);
  const [baseConfig, setBaseConfig] = useState<EditorAlertConfig | null>(null);
  const [draft, setDraft] = useState<EditorAlertConfig | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);

  const [candidates, setCandidates] = useState<AlertCandidatesPayload | null>(null);
  const [candidatesLoading, setCandidatesLoading] = useState(true);
  const [candidatesError, setCandidatesError] = useState<string | null>(null);

  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [shards, setShards] = useState<Map<number, ItemShardPayload | null>>(() => new Map());
  const requestedShards = useRef<Set<number>>(new Set());
  const [shardsLoading, setShardsLoading] = useState(false);

  const [watchlistInputErrors, setWatchlistInputErrors] = useState<Record<string, string>>({});
  const [rulesInputErrors, setRulesInputErrors] = useState<Record<string, string>>({});

  const [saving, setSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ currentVersion: number; currentConfig: SharedAlertConfig | null } | null>(null);

  const loadConfig = useCallback(async () => {
    setConfigLoading(true);
    setConfigError(null);
    try {
      const cfg = await fetchAlertConfig();
      const normalized = normalizeConfigForEditor(cfg);
      setLoadedRaw(cfg);
      setBaseConfig(normalized);
      setDraft(normalizeConfigForEditor(cfg));
      setConflict(null);
      setSaveError(null);
      setResetKey((k) => k + 1);
    } catch (err) {
      setConfigError(describe(err));
    } finally {
      setConfigLoading(false);
    }
  }, []);

  const loadCandidates = useCallback(async () => {
    setCandidatesLoading(true);
    setCandidatesError(null);
    try {
      setCandidates(await fetchAlertCandidates());
    } catch (err) {
      setCandidatesError(describe(err));
    } finally {
      setCandidatesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
    void loadCandidates();
    fetchCatalog()
      .then((rows) => {
        setCatalog(rows);
      })
      .catch(() => {
        // Watchlist and rules remain usable even if market catalog is not yet published.
      });
  }, [loadConfig, loadCandidates]);

  // Fetch only the `items/:shard` buckets needed for watched items to compute live order-book depth.
  const neededShardsKey = useMemo(() => {
    if (!draft) return "";
    const byShard = new Map<number, number>();
    for (const entry of draft.thresholds.watchlist) {
      const shard = shardForItem(entry.item_id);
      if (!byShard.has(shard)) byShard.set(shard, entry.item_id);
    }
    return [...byShard.entries()]
      .sort(([a], [b]) => a - b)
      .map(([shard, itemId]) => `${shard}:${itemId}`)
      .join(",");
  }, [draft]);

  useEffect(() => {
    if (!neededShardsKey) return;
    const missing = neededShardsKey
      .split(",")
      .map((pair) => pair.split(":").map(Number) as [number, number])
      .filter(([shard]) => !requestedShards.current.has(shard));
    if (missing.length === 0) return;

    for (const [shard] of missing) requestedShards.current.add(shard);
    let alive = true;
    let settled = false;
    setShardsLoading(true);
    Promise.all(
      missing.map(async ([shard, itemId]) => {
        try {
          return [shard, await fetchItemShard(itemId)] as const;
        } catch {
          return [shard, null] as const;
        }
      }),
    )
      .then((entries) => {
        settled = true;
        if (!alive) return;
        setShards((prev) => {
          const next = new Map(prev);
          for (const [shard, payload] of entries) next.set(shard, payload);
          return next;
        });
      })
      .finally(() => {
        if (alive) setShardsLoading(false);
      });
    return () => {
      alive = false;
      if (!settled) {
        for (const [shard] of missing) requestedShards.current.delete(shard);
      }
    };
  }, [neededShardsKey]);

  const catalogById = useMemo(() => new Map(catalog.map((item) => [item.item_id, item])), [catalog]);

  // Map unique lowercase item names to IDs for linking rejected candidates where unambiguous.
  const catalogByName = useMemo(() => {
    const map = new Map<string, number>();
    const ambiguous = new Set<string>();
    for (const item of catalog) {
      if (!item.name) continue;
      const key = item.name.toLowerCase();
      if (ambiguous.has(key)) continue;
      if (map.has(key)) {
        map.delete(key);
        ambiguous.add(key);
      } else {
        map.set(key, item.item_id);
      }
    }
    return map;
  }, [catalog]);

  const clearAddParam = useCallback(() => {
    setAddItemId(null);
    if (window.location.search.includes("add=")) {
      const params = new URLSearchParams(window.location.search);
      params.delete("add");
      const qs = params.toString();
      window.history.replaceState(null, "", qs ? `/alerts?${qs}` : "/alerts");
    }
  }, []);

  const diffs = useMemo(() => (baseConfig && draft ? diffConfigs(baseConfig, draft) : []), [baseConfig, draft]);
  const isInitialSetup = !configLoading && !configError && loadedRaw === null;
  const isDirty = diffs.length > 0;

  const validationErrors = useMemo<ValidationError[]>(() => {
    if (!draft) return [];
    const inputErrs: ValidationError[] = [
      ...Object.entries(watchlistInputErrors).map(([path, message]) => ({ path, message })),
      ...Object.entries(rulesInputErrors).map(([path, message]) => ({ path, message })),
    ];
    const schema = validateSharedAlertConfig(draft);
    return schema.ok ? inputErrs : [...inputErrs, ...schema.errors];
  }, [draft, watchlistInputErrors, rulesInputErrors]);

  const handleSave = async () => {
    if (!draft || validationErrors.length > 0) return;
    setSaving(true);
    setSaveError(null);
    setSaveNotice(null);
    setConflict(null);
    try {
      const expectedVersion = loadedRaw?.version ?? 0;
      const res = await saveAlertConfig(expectedVersion, draft);
      if (res.ok) {
        const normalized = normalizeConfigForEditor(res.config);
        setLoadedRaw(res.config);
        setBaseConfig(normalized);
        setDraft(normalizeConfigForEditor(res.config));
        setResetKey((k) => k + 1);
        setSaveNotice(
          `Saved config v${res.config.version}. Workers KV propagates globally in ~60s; the next hourly collector run will use these rules.`,
        );
      } else if (res.kind === "conflict") {
        setConflict({ currentVersion: res.currentVersion, currentConfig: res.currentConfig });
      } else {
        const details = res.errors.map((e) => `${e.path || "config"}: ${e.message}`).join("; ");
        setSaveError(details || res.message || "Validation failed on server.");
      }
    } catch (err) {
      setSaveError(`Save failed: ${describe(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = () => {
    if (!baseConfig) return;
    setDraft(normalizeConfigForEditor(loadedRaw));
    setConflict(null);
    setSaveError(null);
    setResetKey((k) => k + 1);
  };

  const handleLoadLatest = () => {
    if (conflict?.currentConfig) {
      const normalized = normalizeConfigForEditor(conflict.currentConfig);
      setLoadedRaw(conflict.currentConfig);
      setBaseConfig(normalized);
      setDraft(normalizeConfigForEditor(conflict.currentConfig));
      setConflict(null);
      setSaveError(null);
      setResetKey((k) => k + 1);
      return;
    }
    void loadConfig();
  };

  const firingCount = candidates?.firing.length ?? 0;
  const watchlistCount = draft?.thresholds.watchlist.length ?? 0;

  return (
    <div className="alerts-page">
      <header className="alerts-header">
        <div>
          <h1>Alerts &amp; Rules</h1>
          <div className="muted alerts-header-meta num">
            {loadedRaw ? (
              <>
                Config v{loadedRaw.version}
                {loadedRaw.updated_at ? ` · updated ${formatTime(loadedRaw.updated_at * 1000)}` : ""}
              </>
            ) : configLoading ? (
              "Loading shared alert config…"
            ) : configError ? (
              "Could not load config"
            ) : (
              "First-time setup · no config in KV yet"
            )}
          </div>
        </div>

        <div className="alerts-tabs" role="tablist" aria-label="Alerts sections">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "watchlist"}
            className={`alerts-tab ${tab === "watchlist" ? "is-active" : ""}`}
            onClick={() => setTab("watchlist")}
          >
            Watchlist ({watchlistCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "rules"}
            className={`alerts-tab ${tab === "rules" ? "is-active" : ""}`}
            onClick={() => setTab("rules")}
          >
            Alert Rules
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "inspector"}
            className={`alerts-tab ${tab === "inspector" ? "is-active" : ""}`}
            onClick={() => setTab("inspector")}
          >
            Last Run{firingCount > 0 ? ` (${firingCount} firing)` : ""}
          </button>
        </div>
      </header>

      {configError && (
        <section className="card">
          <p className="error" role="alert">
            Failed to load <code>/api/admin/config</code>: {configError}
          </p>
          <button type="button" className="btn" onClick={() => void loadConfig()}>
            Retry
          </button>
        </section>
      )}

      {!configError && isInitialSetup && tab !== "inspector" && (
        <div className="alerts-notice alerts-notice-info" role="status">
          No shared alert config exists in Workers KV yet. Defaults are loaded below — customize them and save to create v1.
        </div>
      )}

      {tab === "watchlist" && draft && (
        <WatchlistPanel
          watchlist={draft.thresholds.watchlist}
          catalog={catalog}
          catalogById={catalogById}
          shards={shards}
          shardsLoading={shardsLoading}
          addItemId={addItemId}
          resetKey={resetKey}
          onClearAddParam={clearAddParam}
          onChange={(next) =>
            setDraft((prev) => (prev ? { ...prev, thresholds: { ...prev.thresholds, watchlist: next } } : prev))
          }
          onInputErrorsChange={setWatchlistInputErrors}
        />
      )}

      {tab === "rules" && draft && (
        <RulesPanel
          draft={draft}
          catalog={catalog}
          resetKey={resetKey}
          onChange={(updater) => setDraft((prev) => (prev ? updater(prev) : prev))}
          onInputErrorsChange={setRulesInputErrors}
        />
      )}

      {tab === "inspector" && (
        <InspectorPanel
          candidates={candidates}
          loading={candidatesLoading}
          error={candidatesError}
          catalogByName={catalogByName}
          onReload={() => void loadCandidates()}
        />
      )}

      {draft && (
        <SaveBar
          isDirty={isDirty}
          isInitialSetup={isInitialSetup}
          diffs={diffs}
          draft={draft}
          validationErrors={validationErrors}
          saving={saving}
          saveNotice={saveNotice}
          saveError={saveError}
          conflict={conflict}
          onSave={() => void handleSave()}
          onDiscard={handleDiscard}
          onLoadLatest={handleLoadLatest}
          onDismissNotice={() => setSaveNotice(null)}
        />
      )}
    </div>
  );
}
