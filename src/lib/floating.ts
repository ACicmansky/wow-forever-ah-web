/**
 * Placement of the fixed-position floating UI — column filter popovers and the cursor-following tooltip —
 * inside the viewport. Pure: the components measure and apply the result.
 */

export interface Size {
  width: number;
  height: number;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const VIEWPORT_MARGIN = 8;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

/**
 * Where a popover anchored below `anchor` goes: under its left edge, or aligned to its right edge when that
 * would run off the screen (the rightmost columns), flipped above when it would run off the bottom, and
 * always kept `margin` inside the viewport (a tiny viewport pins it to the margin and CSS caps its width).
 */
export function placePopover(anchor: Rect, size: Size, viewport: Size, margin = VIEWPORT_MARGIN, gap = 6): { left: number; top: number } {
  const maxLeft = viewport.width - margin - size.width;
  let left = anchor.left;
  if (left > maxLeft) left = anchor.right - size.width;
  left = clamp(left, margin, Math.max(margin, maxLeft));
  const maxTop = viewport.height - margin - size.height;
  let top = anchor.bottom + gap;
  if (top > maxTop) top = anchor.top - gap - size.height;
  top = clamp(top, margin, Math.max(margin, maxTop));
  return { left, top };
}

/**
 * Where the tooltip goes relative to the pointer (or a focused element's bottom-left corner): `offset` down
 * and right of it, flipped to the left above the right viewport edge and up above the bottom edge, and kept
 * `margin` inside the viewport.
 */
export function placeTooltip(point: { x: number; y: number }, size: Size, viewport: Size, offset = 14, margin = VIEWPORT_MARGIN): { left: number; top: number } {
  let left = point.x + offset;
  if (left + size.width > viewport.width - margin) left = point.x - offset - size.width;
  left = clamp(left, margin, Math.max(margin, viewport.width - margin - size.width));
  let top = point.y + offset;
  if (top + size.height > viewport.height - margin) top = point.y - offset - size.height;
  top = clamp(top, margin, Math.max(margin, viewport.height - margin - size.height));
  return { left, top };
}
