/**
 * The shared mechanics of a small panel anchored under a trigger: portaled to `document.body` by the caller,
 * measured after every render and clamped inside the viewport, closed by a pointer press or focus leaving it,
 * by the page scrolling (its own scroll does not count), and by Escape from anywhere outside it. `onClose`
 * receives whether focus should return to the trigger. Returns the fixed position to style the panel with.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { placePopover } from "../../lib/floating";

interface AnchoredPanelOptions {
  open: boolean;
  /** The element the panel hangs under: the trigger and its wrapper. */
  anchorRef: RefObject<HTMLElement | null>;
  panelRef: RefObject<HTMLElement | null>;
  onClose: (restoreFocus: boolean) => void;
}

export function useAnchoredPanel({ open, anchorRef, panelRef, onClose }: AnchoredPanelOptions): CSSProperties | null {
  const [style, setStyle] = useState<CSSProperties | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Re-measured after every render while open, so a validation line or a longer list keeps it inside the viewport.
  useLayoutEffect(() => {
    if (!open) return;
    const anchor = anchorRef.current?.getBoundingClientRect();
    const panel = panelRef.current?.getBoundingClientRect();
    if (!anchor || !panel) return;
    const next = placePopover(anchor, { width: panel.width, height: panel.height }, { width: window.innerWidth, height: window.innerHeight });
    setStyle((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next));
  });

  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLElement>("input:not(:disabled), button:not(:disabled)")?.focus({ preventScroll: true });
    const outside = (target: EventTarget | null) => !anchorRef.current?.contains(target as Node | null) && !panelRef.current?.contains(target as Node | null);
    const onPointerDown = (event: PointerEvent) => {
      if (outside(event.target)) closeRef.current(false);
    };
    const onFocusIn = (event: FocusEvent) => {
      if (outside(event.target)) closeRef.current(false); // Tabbing out (say, to the next funnel) never leaves two dialogs open
    };
    // The page scrolling moves the anchor away from the panel; the panel's own (capped-height) scroll does not.
    const onScroll = (event: Event) => {
      if (panelRef.current?.contains(event.target as Node | null)) return;
      closeRef.current(false);
    };
    // Escape inside the panel is the caller's (React's tree), with its own focus handling; from anywhere else it lands here.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeRef.current(true);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("focusin", onFocusIn);
    window.addEventListener("scroll", onScroll, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, anchorRef, panelRef]);

  return open ? style : null;
}
