import { describe, expect, test } from "vitest";
import { placePopover, placeTooltip } from "./floating";

const VIEWPORT = { width: 1440, height: 900 };
const POP = { width: 240, height: 180 };

describe("placePopover", () => {
  test("under the header's left edge when there is room", () => {
    expect(placePopover({ left: 100, top: 20, right: 160, bottom: 50 }, POP, VIEWPORT)).toEqual({ left: 100, top: 56 });
  });

  test("the rightmost columns align right instead of clipping off-screen, then clamp inside the margin", () => {
    // Demand's header ends 40px from the right edge: 240px would overflow, so the panel hangs left of the right edge.
    expect(placePopover({ left: 1240, top: 20, right: 1400, bottom: 50 }, POP, VIEWPORT)).toEqual({ left: 1160, top: 56 });
    // A header that starts further right than the panel's right-aligned position still clamps to the margin.
    expect(placePopover({ left: 1430, top: 20, right: 1438, bottom: 50 }, POP, VIEWPORT)).toEqual({ left: 1192, top: 56 });
    // Left edge never goes below the margin.
    expect(placePopover({ left: 0, top: 20, right: 10, bottom: 50 }, POP, VIEWPORT)).toEqual({ left: 8, top: 56 });
  });

  test("flips above a header near the bottom, and stays inside on a tiny viewport", () => {
    expect(placePopover({ left: 100, top: 860, right: 160, bottom: 890 }, POP, VIEWPORT)).toEqual({ left: 100, top: 674 }); // 860 − 6 − 180
    // A tall panel has no room below or above: it pins to the top margin (CSS caps its height to the viewport).
    expect(placePopover({ left: 100, top: 20, right: 160, bottom: 50 }, { width: 240, height: 870 }, VIEWPORT)).toEqual({ left: 100, top: 8 });
    // A viewport smaller than the panel: pinned to the margin (CSS caps the width).
    expect(placePopover({ left: 300, top: 100, right: 360, bottom: 130 }, POP, { width: 200, height: 150 })).toEqual({ left: 8, top: 8 });
  });
});

describe("placeTooltip", () => {
  const TIP = { width: 300, height: 200 };

  test("down and right of the cursor in open space", () => {
    expect(placeTooltip({ x: 400, y: 300 }, TIP, VIEWPORT)).toEqual({ left: 414, top: 314 });
  });

  test("flips left near the right edge and up near the bottom edge, clamped 8px inside on both axes", () => {
    expect(placeTooltip({ x: 1300, y: 300 }, TIP, VIEWPORT)).toEqual({ left: 986, top: 314 }); // 1300 − 14 − 300
    expect(placeTooltip({ x: 400, y: 850 }, TIP, VIEWPORT)).toEqual({ left: 414, top: 636 }); // 850 − 14 − 200
    expect(placeTooltip({ x: 1439, y: 899 }, TIP, VIEWPORT)).toEqual({ left: 1125, top: 685 }); // both edges at once
    expect(placeTooltip({ x: 0, y: 0 }, TIP, VIEWPORT)).toEqual({ left: 14, top: 14 });
  });

  test("a tiny viewport pins the tooltip to the margin instead of a negative offset", () => {
    expect(placeTooltip({ x: 150, y: 90 }, TIP, { width: 160, height: 100 })).toEqual({ left: 8, top: 8 });
  });
});
