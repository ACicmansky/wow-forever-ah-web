/**
 * Browser-local star toggle (localStorage, no login — the signed-in `+ Watchlist` is a separate list).
 * Compact `★ / ☆` in a table row, or with a text label on Item Detail.
 */
interface StarButtonProps {
  itemId: number;
  name: string;
  starred: boolean;
  onToggle: (itemId: number) => void;
  withLabel?: boolean;
  className?: string;
}

export function StarButton({ itemId, name, starred, onToggle, withLabel = false, className = "" }: StarButtonProps) {
  const label = starred ? `Remove ${name} from starred` : `Star ${name}`;
  return (
    <button
      type="button"
      className={`mkt-star${starred ? " mkt-star-on" : ""}${withLabel ? " mkt-star-labeled" : ""}${className ? ` ${className}` : ""}`}
      aria-pressed={starred}
      aria-label={label}
      title={label}
      onClick={() => onToggle(itemId)}
    >
      <span aria-hidden="true">{starred ? "★" : "☆"}</span>
      {withLabel && <span>{starred ? "Starred" : "Star"}</span>}
    </button>
  );
}
