/** The compact price verdict badge (ForeverAHTooltip's labels); a muted dash when the item has no verdict. */
import { verdictClass, type Verdict } from "../../lib/verdict";

export function VerdictBadge({ verdict, className = "" }: { verdict: Verdict | null; className?: string }) {
  if (!verdict) return <span className="muted">—</span>;
  return <span className={`${verdictClass(verdict)}${className ? ` ${className}` : ""}`}>{verdict}</span>;
}
