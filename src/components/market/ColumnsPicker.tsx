/**
 * The `Columns` button above a table and its popover: a checkbox per column (the primary column is locked on,
 * so the table can never become empty) and a `Reset columns` action that clears both hidden columns and custom
 * widths. The button reads `Columns (10/12)` while anything is hidden. The panel is portaled and shares the
 * filter popover's positioning and closing rules (`useAnchoredPanel`). Hidden columns keep filtering — their
 * chips stay above the table — so a hidden filter never quietly removes rows.
 */
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Column } from "../../lib/columnFilters";
import { hasPrefs, type TablePrefs } from "../../lib/tablePrefs";
import { useAnchoredPanel } from "./useAnchoredPanel";

interface ColumnsPickerProps {
  /** The table's columns; only the key, label, and primary flag matter here. */
  columns: readonly Pick<Column<never>, "key" | "label" | "primary">[];
  prefs: TablePrefs;
  onToggle: (key: string, primary: boolean) => void;
  onReset: () => void;
}

export function ColumnsPicker({ columns, prefs, onToggle, onReset }: ColumnsPickerProps) {
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };
  const style = useAnchoredPanel({ open, anchorRef: rootRef, panelRef, onClose: close });

  const toggleable = columns.filter((column) => !column.primary).length;
  const hidden = columns.filter((column) => !column.primary && prefs.hidden.includes(column.key)).length;
  const label = hidden > 0 ? `Columns (${toggleable - hidden}/${toggleable})` : "Columns";

  return (
    <span className="mkt-columns" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`btn mkt-columns-btn${hidden > 0 ? " mkt-columns-some-hidden" : ""}`}
        aria-label={hidden > 0 ? `${toggleable - hidden} of ${toggleable} columns shown` : "Choose columns"}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Show or hide columns"
        onClick={() => (open ? close() : setOpen(true))}
      >
        <svg className="mkt-columns-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path d="M2 3h12v10H2zM6.5 3v10M11 3v10" fill="none" stroke="currentColor" strokeWidth="1.3" />
        </svg>
        {label}
      </button>
      {open && typeof document !== "undefined" && createPortal(
        <div ref={panelRef} className="mkt-popover mkt-columns-popover" role="dialog" aria-label="Columns" style={style ?? undefined}>
          <fieldset className="mkt-pop-field mkt-pop-checks">
            <legend className="mkt-pop-label">Show columns</legend>
            {columns.map((column) => (
              <label key={column.key} className="mkt-check">
                <input
                  type="checkbox"
                  name={`column-${column.key}`}
                  checked={column.primary || !prefs.hidden.includes(column.key)}
                  disabled={column.primary}
                  title={column.primary ? "Always shown" : undefined}
                  onChange={() => onToggle(column.key, !!column.primary)}
                />
                <span>{column.label}</span>
              </label>
            ))}
          </fieldset>
          <div className="mkt-popover-actions">
            <button
              type="button"
              className="btn mkt-popover-reset"
              disabled={!hasPrefs(prefs)}
              onClick={() => {
                onReset();
                close(true);
              }}
            >
              Reset columns
            </button>
          </div>
        </div>,
        document.body,
      )}
    </span>
  );
}
