/**
 * A thin horizontal scrollbar directly above a table's scroll container, shown only while the table is wider
 * than the container — so nobody scrolls a hundred rows down to reach the native scrollbar at the bottom. The
 * two stay in step both ways (a scroll on either moves the other; setting an unchanged position fires nothing,
 * so there is no feedback loop), re-measured with a ResizeObserver on the container and the table. Focusable,
 * so the keyboard can pan too. Purely presentational over `targetRef`; no layout of the table changes.
 */
import { useEffect, useRef, useState, type RefObject } from "react";

export function TopScrollbar({ targetRef }: { targetRef: RefObject<HTMLElement | null> }) {
  const barRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ overflow: boolean; width: number }>({ overflow: false, width: 0 });

  useEffect(() => {
    const wrap = targetRef.current;
    const bar = barRef.current;
    if (!wrap || !bar) return;
    const measure = () => {
      const overflow = wrap.scrollWidth > wrap.clientWidth + 1;
      setSize((prev) => (prev.overflow === overflow && prev.width === wrap.scrollWidth ? prev : { overflow, width: wrap.scrollWidth }));
      if (bar.scrollLeft !== wrap.scrollLeft) bar.scrollLeft = wrap.scrollLeft;
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(wrap);
    if (wrap.firstElementChild) observer?.observe(wrap.firstElementChild); // the table itself: rows come and go
    const onWrapScroll = () => {
      if (bar.scrollLeft !== wrap.scrollLeft) bar.scrollLeft = wrap.scrollLeft;
    };
    wrap.addEventListener("scroll", onWrapScroll);
    return () => {
      observer?.disconnect();
      wrap.removeEventListener("scroll", onWrapScroll);
    };
  }, [targetRef]);

  return (
    <div
      ref={barRef}
      className="mkt-top-scroll"
      role="region"
      aria-label="Scroll the table sideways"
      tabIndex={0}
      hidden={!size.overflow}
      onScroll={(event) => {
        const wrap = targetRef.current;
        if (wrap && wrap.scrollLeft !== event.currentTarget.scrollLeft) wrap.scrollLeft = event.currentTarget.scrollLeft;
      }}
    >
      <div className="mkt-top-scroll-spacer" style={{ width: size.width || undefined }} />
    </div>
  );
}
