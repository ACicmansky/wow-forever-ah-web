/**
 * One sortable, filterable table header: the label (click sorts; hovering or focusing it shows the column's
 * explanation as the WoW tooltip) and, for a column with filters, the funnel popover beside it. `aria-sort`
 * on the cell follows the sort.
 */
import type { Column, ColumnFilter, FilterState, FilterValue, SortDir } from "../../lib/columnFilters";
import { ColumnFilterPopover } from "./ColumnFilterPopover";
import { useHoverTooltip } from "./ItemHoverTooltip";

interface ColumnHeaderProps<T> {
  column: Column<T>;
  /** The sort state and toggle; omitted for a column that does not sort. */
  sort?: { dir: SortDir | null; onToggle: () => void };
  /** Overrides `column.filters` for a column whose filter lives outside the column state (Market's Item and Demand). */
  filters?: readonly ColumnFilter<T>[];
  values?: FilterState;
  onChange?: (key: string, value: FilterValue | undefined) => void;
}

export function ColumnHeader<T>({ column, sort, filters = column.filters, values = {}, onChange = () => {} }: ColumnHeaderProps<T>) {
  const { handlers, tooltip } = useHoverTooltip(column.hint);
  const filterable = !!filters && filters.length > 0;
  const ariaSort = sort?.dir === "asc" ? "ascending" : sort?.dir === "desc" ? "descending" : "none";
  return (
    <th className={column.numeric ? "mkt-num" : undefined} scope="col" aria-sort={ariaSort}>
      <div className={`mkt-th${column.numeric ? " mkt-num" : ""}`}>
        {sort ? (
          <button
            type="button"
            className={`mkt-sort-btn${sort.dir ? " mkt-sort-active" : ""}`}
            onClick={sort.onToggle}
            {...handlers}
          >
            <span>{column.label}</span>
            {sort.dir && <span aria-hidden="true">{sort.dir === "asc" ? "↑" : "↓"}</span>}
            {tooltip}
          </button>
        ) : (
          <span className="mkt-th-label" {...handlers}>
            {column.label}
            {tooltip}
          </span>
        )}
        {filterable && <ColumnFilterPopover label={column.label} filters={filters} values={values} onChange={onChange} />}
      </div>
    </th>
  );
}
