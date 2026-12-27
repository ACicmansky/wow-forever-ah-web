/**
 * The cursor-following WoW tooltip. `HoverTooltip` wraps a cell (it renders the wrapper element);
 * `useHoverTooltip` lends the handlers and the node to an element that already exists, such as a sort button.
 * Fine pointers only — a coarse (touch) pointer never sees it, so a tap goes straight to the item page — and
 * the keyboard gets it on focus. It is portaled to `document.body` so no ancestor stacking context (a sticky
 * `th` is one) can clip it under neighbouring cells: `position: fixed` beside the cursor (+14px), flipped and
 * clamped inside the viewport by `placeTooltip`, `pointer-events: none` so it never intercepts the mouse or
 * flickers. It clears on mouse leave, blur, any scroll, Escape, and — by unmounting — on navigation. No fetches:
 * the content is built from the row already on screen. Nothing shows for empty content.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CSSProperties, FocusEvent as ReactFocusEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { placeTooltip } from "../../lib/floating";

const finePointer = (): boolean =>
  typeof window === "undefined" || typeof window.matchMedia !== "function" || !window.matchMedia("(pointer: coarse)").matches;

export function useHoverTooltip(content: ReactNode, wide = false) {
  const nodeRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const [style, setStyle] = useState<CSSProperties | null>(null);
  const on = Boolean(content) && finePointer(); // no hint, no tooltip box

  // Content that goes empty while hovered (a row expanded, showing the same facts inline) closes the open box.
  useEffect(() => {
    if (!on) setAnchor(null);
  }, [on]);

  // Rendered first (hidden) so it can be measured, then positioned — all before the browser paints.
  useLayoutEffect(() => {
    const node = nodeRef.current;
    if (!anchor || !node) return;
    const rect = node.getBoundingClientRect();
    const next = placeTooltip(anchor, { width: rect.width, height: rect.height }, { width: window.innerWidth, height: window.innerHeight });
    setStyle((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next));
  }, [anchor]);

  useEffect(() => {
    if (!anchor) return;
    const hide = () => setAnchor(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", hide, true); // the page, the table's own horizontal scroll, anything
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", hide, true);
    };
  }, [anchor]);

  const handlers = on
    ? {
        onMouseEnter: (event: ReactMouseEvent<HTMLElement>) => setAnchor({ x: event.clientX, y: event.clientY }),
        onMouseMove: (event: ReactMouseEvent<HTMLElement>) =>
          setAnchor((prev) => (prev && prev.x === event.clientX && prev.y === event.clientY ? prev : { x: event.clientX, y: event.clientY })),
        onMouseLeave: () => setAnchor(null),
        onFocus: (event: ReactFocusEvent<HTMLElement>) => {
          const rect = (event.target as HTMLElement).getBoundingClientRect();
          setAnchor({ x: rect.left, y: rect.bottom });
        },
        onBlur: () => setAnchor(null),
      }
    : {};
  // Portaled past every stacking context; rendered wherever the caller places it (outside any button).
  const tooltip = anchor && typeof document !== "undefined"
    ? createPortal(
        <div ref={nodeRef} role="tooltip" className={`mkt-tooltip${wide ? " mkt-tooltip-wide" : ""}${style ? "" : " mkt-tooltip-placing"}`} style={style ?? undefined}>
          {content}
        </div>,
        document.body,
      )
    : null;
  return { handlers, tooltip };
}

/** A wrapper element that shows `content` in the tooltip while hovered or focused; `wide` suits a denser card (a full breakdown). */
export function HoverTooltip({ content, className = "", wide = false, children }: { content: ReactNode; className?: string; wide?: boolean; children: ReactNode }) {
  const { handlers, tooltip } = useHoverTooltip(content, wide);
  return (
    <div className={className} {...handlers}>
      {children}
      {tooltip}
    </div>
  );
}
