import { useMemo, useState } from "react";
import { parseGateTag, parseKeyItemId } from "../../lib/alerts";
import { Link } from "../../lib/router";
import { formatAge, formatTime } from "../../lib/useOps";
import type { AlertCandidatesPayload } from "../../types/ah";

interface InspectorPanelProps {
  candidates: AlertCandidatesPayload | null;
  loading: boolean;
  error: string | null;
  catalogByName: Map<string, number>;
  onReload: () => void;
}

export function InspectorPanel({ candidates, loading, error, catalogByName, onReload }: InspectorPanelProps) {
  const [ruleFilter, setRuleFilter] = useState<string>("all");
  const [search, setSearch] = useState("");

  const ruleCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of candidates?.rejected ?? []) {
      counts.set(row.rule, (counts.get(row.rule) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [candidates]);

  const filteredRejected = useMemo(() => {
    if (!candidates) return [];
    const q = search.trim().toLowerCase();
    return candidates.rejected.filter((row) => {
      if (ruleFilter !== "all" && row.rule !== ruleFilter) return false;
      if (!q) return true;
      return (
        row.name.toLowerCase().includes(q) ||
        row.rule.toLowerCase().includes(q) ||
        row.reason.toLowerCase().includes(q)
      );
    });
  }, [candidates, ruleFilter, search]);

  if (loading && !candidates) {
    return (
      <section className="card">
        <p className="muted">Loading last collector evaluation…</p>
      </section>
    );
  }

  if (error) {
    return (
      <section className="card">
        <div className="alerts-section-head">
          <h2>Last Run (Rejection Inspector)</h2>
          <button type="button" className="btn" onClick={onReload}>
            Retry
          </button>
        </div>
        <p className="error" role="alert">
          Failed to load alert candidates: {error}
        </p>
      </section>
    );
  }

  if (!candidates) {
    return (
      <section className="card">
        <div className="alerts-section-head">
          <h2>Last Run (Rejection Inspector)</h2>
          <button type="button" className="btn" onClick={onReload}>
            Refresh
          </button>
        </div>
        <p className="muted">
          No alert evaluation report is published in KV yet. It appears after the next hourly collector run.
        </p>
      </section>
    );
  }

  const snapshotAge = formatAge(Date.now() / 1000 - candidates.snapshot_ts);

  return (
    <div className="alerts-stack">
      <section className="card">
        <div className="alerts-section-head">
          <div>
            <h2>Last Run (Rejection Inspector)</h2>
            <p className="muted alerts-sub num">
              Snapshot {formatTime(candidates.snapshot_ts * 1000)} ({snapshotAge} ago) · Config v
              {candidates.config_version ?? "—"} ({candidates.config_source})
            </p>
          </div>
          <button type="button" className="btn" disabled={loading} onClick={onReload}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>

        <div className="alerts-stat-row num">
          <span className="badge badge-would_trigger">{candidates.firing.length} firing</span>
          <span className="badge badge-thin_depth">{candidates.suppressed.length} suppressed</span>
          <span className="badge badge-muted">{candidates.rejected.length} rejected</span>
        </div>
      </section>

      {/* Firing */}
      <section className="card alerts-card-firing">
        <h3>Firing ({candidates.firing.length})</h3>
        {candidates.firing.length === 0 ? (
          <p className="muted alerts-sub">No alerts fired on the latest snapshot.</p>
        ) : (
          <ul className="alerts-event-list">
            {candidates.firing.map((item) => (
              <li key={item.key} className="alerts-event alerts-event-firing">
                <div className="alerts-event-meta">
                  <span className="badge badge-would_trigger">{item.rule}</span>
                  <Link to={`/item/${item.itemID}`} className="alerts-item-link">
                    {item.name}
                  </Link>
                  <span className="muted num">#{item.itemID}</span>
                  {item.bypassQuiet && <span className="badge badge-muted">bypass quiet</span>}
                </div>
                <code className="alerts-line">{item.line}</code>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Suppressed */}
      <section className="card alerts-card-suppressed">
        <h3>Suppressed ({candidates.suppressed.length})</h3>
        {candidates.suppressed.length === 0 ? (
          <p className="muted alerts-sub">No alerts were suppressed by quiet hours, cooldown, or digest spacing.</p>
        ) : (
          <ul className="alerts-event-list">
            {candidates.suppressed.map((item, idx) => {
              const itemId = parseKeyItemId(item.key);
              return (
                <li key={`${item.key}-${idx}`} className="alerts-event alerts-event-suppressed">
                  <div className="alerts-event-meta">
                    <span className="badge badge-thin_depth">{item.reason}</span>
                    {itemId !== null ? (
                      <Link to={`/item/${itemId}`} className="alerts-item-link num">
                        {item.key}
                      </Link>
                    ) : (
                      <span className="num">{item.key}</span>
                    )}
                  </div>
                  <code className="alerts-line">{item.line}</code>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Rejected */}
      <section className="card">
        <div className="alerts-section-head">
          <div>
            <h3>Rejected Candidates ({candidates.rejected.length})</h3>
            <p className="muted alerts-sub">Verbatim gate reasons reported by the Python collector.</p>
          </div>
          <input
            type="search"
            className="alerts-search"
            aria-label="Filter rejected candidates"
            placeholder="Search item, rule, or gate (e.g. above_cap, bait_bar)…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>

        {ruleCounts.length > 0 && (
          <div className="alerts-filter-pills" role="group" aria-label="Filter by rule">
            <button
              type="button"
              className={`alerts-filter-pill ${ruleFilter === "all" ? "is-active" : ""}`}
              onClick={() => setRuleFilter("all")}
            >
              All ({candidates.rejected.length})
            </button>
            {ruleCounts.map(([rule, count]) => (
              <button
                key={rule}
                type="button"
                className={`alerts-filter-pill ${ruleFilter === rule ? "is-active" : ""}`}
                onClick={() => setRuleFilter(rule)}
              >
                {rule} ({count})
              </button>
            ))}
          </div>
        )}

        {filteredRejected.length === 0 ? (
          <p className="muted alerts-empty">
            {candidates.rejected.length === 0
              ? "No rejected candidates recorded in this snapshot."
              : "No rejected candidates match the active filter."}
          </p>
        ) : (
          <div className="alerts-table-wrap">
            <table className="alerts-table alerts-rejected-table">
              <thead>
                <tr>
                  <th>Rule</th>
                  <th>Item</th>
                  <th>Reason (verbatim)</th>
                </tr>
              </thead>
              <tbody>
                {filteredRejected.map((row, idx) => {
                  const matchedId = catalogByName.get(row.name.toLowerCase());
                  const { tag, rest } = parseGateTag(row.reason);
                  return (
                    <tr key={`${row.rule}-${row.name}-${idx}`}>
                      <td>
                        <span className="badge badge-muted">{row.rule}</span>
                      </td>
                      <td>
                        {matchedId !== undefined ? (
                          <Link to={`/item/${matchedId}`} className="alerts-item-link">
                            {row.name}
                          </Link>
                        ) : (
                          row.name
                        )}
                      </td>
                      <td>
                        <code className="alerts-reason">
                          {tag ? (
                            <>
                              <span className="alerts-gate-tag">{tag}</span>
                              {rest ? ` ${rest}` : ""}
                            </>
                          ) : (
                            row.reason
                          )}
                        </code>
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
