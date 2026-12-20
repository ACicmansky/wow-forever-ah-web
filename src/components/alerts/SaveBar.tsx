import { useState } from "react";
import type { ConfigDiffEntry, EditorAlertConfig, ValidationError } from "../../lib/alerts";
import type { SharedAlertConfig } from "../../types/ah";

interface SaveBarProps {
  isDirty: boolean;
  isInitialSetup: boolean;
  diffs: ConfigDiffEntry[];
  draft: EditorAlertConfig;
  validationErrors: ValidationError[];
  saving: boolean;
  saveNotice: string | null;
  saveError: string | null;
  conflict: { currentVersion: number; currentConfig: SharedAlertConfig | null } | null;
  onSave: () => void;
  onDiscard: () => void;
  onLoadLatest: () => void;
  onDismissNotice: () => void;
}

export function SaveBar({
  isDirty,
  isInitialSetup,
  diffs,
  draft,
  validationErrors,
  saving,
  saveNotice,
  saveError,
  conflict,
  onSave,
  onDiscard,
  onLoadLatest,
  onDismissNotice,
}: SaveBarProps) {
  const [previewOpen, setPreviewOpen] = useState(false);

  const showBar = isDirty || isInitialSetup || conflict !== null || saveError !== null || saveNotice !== null;
  if (!showBar) return null;

  const canSave = (isDirty || isInitialSetup) && validationErrors.length === 0 && !saving && conflict === null;

  return (
    <div className="alerts-savebar" role="region" aria-label="Save changes">
      {conflict && (
        <div className="alerts-savebar-alert alerts-savebar-conflict" role="alert">
          <div>
            <strong>Version conflict (409):</strong> config was updated to v{conflict.currentVersion} in another tab or
            session. Your draft was not overwritten.
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={onLoadLatest}>
            Load latest &amp; review
          </button>
        </div>
      )}

      {saveError && (
        <div className="alerts-savebar-alert alerts-savebar-error" role="alert">
          {saveError}
        </div>
      )}

      {saveNotice && !isDirty && !isInitialSetup && (
        <div className="alerts-savebar-alert alerts-savebar-ok" role="status">
          <span>{saveNotice}</span>
          <button type="button" className="btn btn-sm" onClick={onDismissNotice}>
            Dismiss
          </button>
        </div>
      )}

      {validationErrors.length > 0 && (
        <div className="alerts-savebar-alert alerts-savebar-error" role="alert">
          <strong>Fix {validationErrors.length} validation error(s) before saving:</strong>
          <ul className="alerts-err-list">
            {validationErrors.slice(0, 6).map((err, idx) => (
              <li key={`${err.path}-${idx}`}>
                {err.path ? <code>{err.path}</code> : "config"}: {err.message}
              </li>
            ))}
            {validationErrors.length > 6 && <li>…and {validationErrors.length - 6} more</li>}
          </ul>
        </div>
      )}

      {(isDirty || isInitialSetup) && (
        <>
          <div className="alerts-savebar-row">
            <div className="alerts-savebar-summary">
              {isInitialSetup ? (
                <span>Initial setup (KV empty) — saving creates v1</span>
              ) : (
                <span>
                  <strong className="num">{diffs.length}</strong> unsaved change{diffs.length === 1 ? "" : "s"}
                </span>
              )}
              <button
                type="button"
                className="btn btn-sm"
                aria-expanded={previewOpen}
                onClick={() => setPreviewOpen((open) => !open)}
              >
                {previewOpen ? "Hide diff" : "Preview diff"}
              </button>
            </div>
            <div className="alerts-savebar-actions">
              {isDirty && (
                <button type="button" className="btn" disabled={saving} onClick={onDiscard}>
                  Discard
                </button>
              )}
              <button type="button" className="btn btn-primary" disabled={!canSave} onClick={onSave}>
                {saving ? "Saving…" : isInitialSetup ? "Save initial config" : "Save changes"}
              </button>
            </div>
          </div>

          {previewOpen && (
            <div className="alerts-diff-drawer">
              {diffs.length > 0 && (
                <ul className="alerts-diff-list num">
                  {diffs.map((entry, idx) => (
                    <li key={`${entry.path}-${idx}`} className={`alerts-diff-${entry.kind}`}>
                      <span className="alerts-diff-sign">
                        {entry.kind === "added" ? "+" : entry.kind === "removed" ? "−" : "~"}
                      </span>
                      <code>{entry.path}</code>
                      {entry.kind === "changed" && (
                        <span>
                          {" "}
                          {entry.before} → <strong>{entry.after}</strong>
                        </span>
                      )}
                      {entry.kind === "added" && entry.after && <span> ({entry.after})</span>}
                      {entry.kind === "removed" && entry.before && <span> ({entry.before})</span>}
                    </li>
                  ))}
                </ul>
              )}
              <details className="alerts-details">
                <summary>Raw JSON payload</summary>
                <pre className="alerts-json-pre">{JSON.stringify(draft, null, 2)}</pre>
              </details>
            </div>
          )}
        </>
      )}
    </div>
  );
}
