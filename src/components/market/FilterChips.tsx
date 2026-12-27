/** The removable chips of a table's active column filters, with a Clear all. */
import type { ActiveChip } from "../../lib/columnFilters";

export function FilterChips({ chips, onRemove, onClearAll }: { chips: readonly ActiveChip[]; onRemove: (key: string) => void; onClearAll: () => void }) {
  if (chips.length === 0) return null;
  return (
    <div className="mkt-chips" role="group" aria-label="Active column filters">
      {chips.map(({ filter, text }) => (
        <span key={filter.key} className="mkt-chip">
          <span className="mkt-chip-label">{filter.label}</span>
          <span className="mkt-chip-sep">:</span>
          <span className="mkt-chip-text">{text}</span>
          <button type="button" className="mkt-chip-x" aria-label={`Remove ${filter.label} filter`} title={`Remove filter: ${filter.label} ${text}`} onClick={() => onRemove(filter.key)}>
            ×
          </button>
        </span>
      ))}
      <button type="button" className="btn mkt-chip-clear" onClick={onClearAll}>
        Clear all
      </button>
    </div>
  );
}
