/**
 * One table's column preferences — hidden columns and custom widths — read once on mount, changed through
 * `toggle` / `resize` / `reset`, and persisted as they change (`src/lib/tablePrefs.ts`).
 */
import { useCallback, useEffect, useState } from "react";
import { MIN_COL_WIDTH, NO_PREFS, readTablePrefs, toggleHidden, withWidth, writeTablePrefs } from "../../lib/tablePrefs";

export function useTablePrefs(tableId: string) {
  const [state, setState] = useState(() => ({ id: tableId, prefs: readTablePrefs(tableId) }));
  // The same component can show another table (the Deals tabs): the stored preferences of the new id win.
  if (state.id !== tableId) setState({ id: tableId, prefs: readTablePrefs(tableId) });
  const prefs = state.id === tableId ? state.prefs : NO_PREFS;

  useEffect(() => {
    writeTablePrefs(tableId, state.prefs);
  }, [tableId, state.prefs]);

  const toggle = useCallback((key: string, primary = false) => setState((prev) => ({ id: prev.id, prefs: toggleHidden(prev.prefs, key, primary) })), []);
  const resize = useCallback((key: string, width: number | null, min: number = MIN_COL_WIDTH) =>
    setState((prev) => ({ id: prev.id, prefs: withWidth(prev.prefs, key, width, min) })), []);
  const reset = useCallback(() => setState((prev) => ({ id: prev.id, prefs: NO_PREFS })), []);
  return { prefs, toggle, resize, reset };
}
