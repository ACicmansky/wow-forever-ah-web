/**
 * The shared mechanics of a small panel anchored under a trigger: portaled to `document.body` by the caller,
 * measured after every render and clamped inside the viewport, closed by a pointer press or focus leaving it,
 * by the user scrolling the page or an ancestor container (the panel's own scroll, unrelated siblings, and
 * layout-clamp scrolls caused when filtering shrinks the table do not close it), and by Escape from anywhere
 * outside it. `onClose` receives whether focus should return to the trigger. Returns the fixed position to
 * style the panel with.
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

interface ScrollState {
  w: number;
  h: number;
  left: number;
  top: number;
}

const readScroll = (el: HTMLElement): ScrollState => ({
  w: el.scrollWidth,
  h: el.scrollHeight,
  left: el.scrollLeft,
  top: el.scrollTop,
});

/** True only when a container shrank AND the browser clamped its scroll offset downward as a result. */
const shrankAndClamped = (prev: ScrollState | undefined, next: ScrollState): boolean =>
  prev !== undefined && ((next.w < prev.w && next.left < prev.left) || (next.h < prev.h && next.top < prev.top));

/** Ancestors of `anchor` (plus the document scrolling element) whose scroll position moves `anchor`. */
function scrollAncestors(anchor: HTMLElement | null): HTMLElement[] {
  const seen = new Set<HTMLElement>();
  for (let el = anchor?.parentElement ?? null; el; el = el.parentElement) seen.add(el);
  const docEl = (document.scrollingElement ?? document.documentElement) as HTMLElement | null;
  if (docEl) seen.add(docEl);
  return [...seen];
}

/** Runs after the browser's queued layout-clamp scroll event has flushed, with a clean cancel handle. */
function scheduleAfterPaint(fn: () => void): () => void {
  if (typeof requestAnimationFrame !== "function") {
    const id = setTimeout(fn, 0);
    return () => clearTimeout(id);
  }
  let raf2: number | null = null;
  const raf1 = requestAnimationFrame(() => {
    raf2 = requestAnimationFrame(fn);
  });
  return () => {
    cancelAnimationFrame(raf1);
    if (raf2 !== null) cancelAnimationFrame(raf2);
  };
}

export function useAnchoredPanel({ open, anchorRef, panelRef, onClose }: AnchoredPanelOptions): CSSProperties | null {
  const [style, setStyle] = useState<CSSProperties | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const sizesRef = useRef<Map<HTMLElement, ScrollState>>(new Map());
  const clampedRef = useRef<Map<HTMLElement, () => void>>(new Map());

  const reposition = () => {
    const anchor = anchorRef.current?.getBoundingClientRect();
    const panel = panelRef.current?.getBoundingClientRect();
    if (!anchor || !panel) return;
    const next = placePopover(anchor, { width: panel.width, height: panel.height }, { width: window.innerWidth, height: window.innerHeight });
    setStyle((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next));
  };

  const markClamped = (el: HTMLElement) => {
    clampedRef.current.get(el)?.();
    const cancel = scheduleAfterPaint(() => clampedRef.current.delete(el));
    clampedRef.current.set(el, cancel);
  };

  // Re-measured after every render while open, so a validation line, a longer list, or a table shrink keeps
  // the panel anchored inside the viewport without mistaking a layout-clamp scroll for a user scroll.
  useLayoutEffect(() => {
    if (!open) return;
    for (const el of scrollAncestors(anchorRef.current)) {
      const next = readScroll(el);
      if (shrankAndClamped(sizesRef.current.get(el), next)) markClamped(el);
      sizesRef.current.set(el, next);
    }
    reposition();
  });

  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLElement>("input:not(:disabled), button:not(:disabled)")?.focus({ preventScroll: true });
    const outside = (target: EventTarget | null) =>
      !(target instanceof Node) || (!anchorRef.current?.contains(target) && !panelRef.current?.contains(target));
    const onPointerDown = (event: PointerEvent) => {
      if (outside(event.target)) closeRef.current(false);
    };
    const onFocusIn = (event: FocusEvent) => {
      if (outside(event.target)) closeRef.current(false); // Tabbing out (say, to the next funnel) never leaves two dialogs open
    };
    // The page or an ancestor scrolling moves the anchor away from the panel; the panel's own (capped-height)
    // scroll, unrelated sibling scrollbars, and layout-clamp scrolls when filtering shrinks the table do not.
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && panelRef.current?.contains(target)) return;
      const docEl = (document.scrollingElement ?? document.documentElement) as HTMLElement | null;
      const isViewport =
        target === event.currentTarget ||
        target === window ||
        target === document ||
        target === document.documentElement ||
        target === document.body;
      if (!isViewport && !(target instanceof HTMLElement && target.contains(anchorRef.current))) return;
      const scrollEl = isViewport ? docEl : (target as HTMLElement);
      if (scrollEl) {
        const next = readScroll(scrollEl);
        const clamped = shrankAndClamped(sizesRef.current.get(scrollEl), next);
        if (clamped) {
          sizesRef.current.set(scrollEl, next);
          markClamped(scrollEl);
        }
        if (clamped || clampedRef.current.has(scrollEl)) {
          reposition();
          return;
        }
      }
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
      for (const cancel of clampedRef.current.values()) cancel();
      clampedRef.current.clear();
      sizesRef.current.clear();
    };
  }, [open, anchorRef, panelRef]);

  return open ? style : null;
}
