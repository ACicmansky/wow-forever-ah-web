/**
 * A thin horizontal scrollbar directly above a table's scroll container, shown only while the table is wider
 * than the container — so nobody scrolls a hundred rows down to reach the native scrollbar at the bottom. The
 * two stay in step both ways without echoing back, re-measured with a ResizeObserver on the container and the
 * table. Focusable, so the keyboard can pan too. Purely presentational over `targetRef`; no layout of the
 * table changes.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

export function TopScrollbar({ targetRef }: { targetRef: RefObject<HTMLElement | null> }) {
  const barRef = useRef<HTMLDivElement>(null);
  const expected = useRef<{ bar: number | null; wrap: number | null }>({ bar: null, wrap: null });
  const [size, setSize] = useState<{ overflow: boolean; width: number }>({ overflow: false, width: 0 });

  const sync = (from: HTMLElement, to: HTMLElement, target: "bar" | "wrap") => {
    const before = to.scrollLeft;
    if (before === from.scrollLeft) return;
    to.scrollLeft = from.scrollLeft;
    if (to.scrollLeft !== before) expected.current[target] = to.scrollLeft;
  };

  useLayoutEffect(() => {
    const wrap = targetRef.current;
    const bar = barRef.current;
    if (!wrap || !bar) return;
    if (!size.overflow) {
      expected.current.bar = null;
      return;
    }
    sync(wrap, bar, "bar");
  }, [targetRef, size]);

  useEffect(() => {
    const wrap = targetRef.current;
    const bar = barRef.current;
    if (!wrap || !bar) return;
    const measure = () => {
      const overflow = wrap.scrollWidth > wrap.clientWidth + 1;
      setSize((prev) => (prev.overflow === overflow && prev.width === wrap.scrollWidth ? prev : { overflow, width: wrap.scrollWidth }));
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(wrap);
    if (wrap.firstElementChild) observer?.observe(wrap.firstElementChild); // the table itself: rows come and go
    const onWrapScroll = () => {
      if (expected.current.wrap !== null && wrap.scrollLeft === expected.current.wrap) {
        expected.current.wrap = null;
        return;
      }
      expected.current.wrap = null;
      if (!bar.hidden) sync(wrap, bar, "bar");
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
        const bar = event.currentTarget;
        if (expected.current.bar !== null && bar.scrollLeft === expected.current.bar) {
          expected.current.bar = null;
          return;
        }
        expected.current.bar = null;
        const wrap = targetRef.current;
        if (wrap) sync(bar, wrap, "wrap");
      }}
    >
      <div className="mkt-top-scroll-spacer" style={{ width: size.width || undefined }} />
    </div>
  );
}
