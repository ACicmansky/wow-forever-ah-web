/**
 * One sortable, filterable, resizable table header: the label (click sorts; hovering or focusing it shows the
 * column's explanation as the WoW tooltip), the funnel popover beside it for a column with filters, and a
 * resize handle on the right edge — pointer drag (clamped), ← → with the keyboard, double-click to reset —
 * which never triggers the sort or the popover. `aria-sort` on the cell follows the sort. The tooltip and the
 * popover both portal to `document.body`, so they are placed outside the sort button — a tooltip is never part
 * of a button's accessible name.
 */
import { useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { Column, FilterState, FilterValue, SortDir } from "../../lib/columnFilters";
import { clampColWidth, COL_WIDTH_STEP, colMinWidth, MAX_COL_WIDTH } from "../../lib/tablePrefs";
import { ColumnFilterPopover } from "./ColumnFilterPopover";
import { useHoverTooltip } from "./ItemHoverTooltip";

interface ColumnHeaderProps<T> {
  column: Column<T>;
  /** The sort state and toggle; every column of these tables sorts. */
  sort: { dir: SortDir | null; onToggle: () => void };
  /** The column's custom width in pixels, or none for its natural width. */
  width?: number | null;
  onResize?: (key: string, width: number | null, min: number) => void;
  values?: FilterState;
  onChange?: (key: string, value: FilterValue | undefined) => void;
}

export function ColumnHeader<T>({ column, sort, width, onResize, values = {}, onChange = () => {} }: ColumnHeaderProps<T>) {
  const { handlers, tooltip } = useHoverTooltip(column.hint);
  const filters = column.filters ?? [];
  const ariaSort = sort.dir === "asc" ? "ascending" : sort.dir === "desc" ? "descending" : "none";
  const thRef = useRef<HTMLTableCellElement>(null);
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const min = colMinWidth(column.primary);
  const effectiveWidth = width != null ? clampColWidth(width, min) : null;
  const currentWidth = () => {
    if (effectiveWidth !== null) return effectiveWidth;
    const cell = thRef.current;
    if (!cell) return min;
    const index = cell.parentElement ? [...cell.parentElement.children].indexOf(cell) : -1;
    const bodyCell = index >= 0 ? (cell.closest("table")?.querySelector("tbody tr")?.children[index] as HTMLTableCellElement | undefined) : undefined;
    const padCell = bodyCell?.tagName === "TD" && bodyCell.colSpan === 1 ? bodyCell : cell;
    const style = getComputedStyle(padCell);
    return cell.getBoundingClientRect().width - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  };
  const endDrag = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    event.stopPropagation();
    drag.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // nothing captured
    }
    setDragging(false);
  };

  return (
    <th
      ref={thRef}
      className={`${column.numeric ? "mkt-num" : ""}${dragging ? " mkt-resizing" : ""}`.trim() || undefined}
      scope="col"
      aria-sort={ariaSort}
    >
      <div className={`mkt-th${column.numeric ? " mkt-num" : ""}`}>
        <button
          type="button"
          className={`mkt-sort-btn${sort.dir ? " mkt-sort-active" : ""}`}
          onClick={sort.onToggle}
          {...handlers}
        >
          <span>{column.label}</span>
          {sort.dir && <span aria-hidden="true">{sort.dir === "asc" ? "↑" : "↓"}</span>}
        </button>
        {tooltip}
        {filters.length > 0 && (
          <ColumnFilterPopover
            label={column.label}
            filters={filters}
            values={values}
            onChange={onChange}
            onResetWidth={effectiveWidth !== null && onResize ? () => onResize(column.key, null, min) : undefined}
          />
        )}
      </div>
      {onResize && (
        <span
          className={`mkt-resize${dragging ? " mkt-resize-dragging" : ""}`}
          role="separator"
          aria-orientation="vertical"
          aria-label={`Resize ${column.label} column`}
          aria-valuemin={min}
          aria-valuemax={MAX_COL_WIDTH}
          aria-valuenow={effectiveWidth ?? undefined}
          aria-valuetext={effectiveWidth !== null ? `${effectiveWidth}px` : "default width"}
          tabIndex={0}
          title="Drag to resize · double-click resets · ← → with the keyboard"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault(); // no text selection, no focus steal
            event.stopPropagation();
            drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: currentWidth() };
            try {
              event.currentTarget.setPointerCapture(event.pointerId);
            } catch {
              // capture only keeps the drag alive outside the handle; the move / up handlers work without it
            }
            setDragging(true);
          }}
          onPointerMove={(event) => {
            const state = drag.current;
            if (!state || state.pointerId !== event.pointerId) return;
            event.stopPropagation();
            onResize(column.key, clampColWidth(state.startWidth + event.clientX - state.startX, min), min);
          }}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onResize(column.key, null, min);
          }}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            event.stopPropagation();
            const step = COL_WIDTH_STEP * (event.shiftKey ? 4 : 1);
            onResize(column.key, clampColWidth(currentWidth() + (event.key === "ArrowRight" ? step : -step), min), min);
          }}
        />
      )}
    </th>
  );
}
