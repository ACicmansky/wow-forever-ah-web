/** @vitest-environment happy-dom */
/**
 * The shared table UI under a real DOM: the column filter popover (open / close, Escape, click outside,
 * instant toggles, Apply, validation, reset, the active indicator), the header (sort + hint tooltip), the
 * chips, and the cursor-following tooltip (show on hover / focus, hide on leave / Escape / scroll, off on
 * touch) with its cards for every row type.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement as h, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { BuyResellDeal, CatalogItem, CraftDeal, DealsPayload, DisenchantDeal } from "../../types/ah";
import { MARKET_COLUMNS } from "../../lib/market";
import { PRIMARY_COL_MIN_WIDTH, TABLE_PREFS_KEY } from "../../lib/tablePrefs";
import type { Column, ColumnFilter, FilterState } from "../../lib/columnFilters";
import { BUY_RESELL_COLUMNS } from "../../lib/deals";
import { ColumnHeader } from "./ColumnHeader";
import { ColumnFilterPopover, FilterControl } from "./ColumnFilterPopover";
import { FilterChips } from "./FilterChips";
import { HoverTooltip } from "./ItemHoverTooltip";
import { ColumnsPicker } from "./ColumnsPicker";
import { TopScrollbar } from "./TopScrollbar";
import { useTablePrefs } from "./useTablePrefs";
import { BuyResellTooltipCard, CraftTooltipCard, DisenchantTooltipCard, ItemTooltipCard, itemSubtitle } from "./ItemTooltipCard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function mount(node: ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(node));
  return {
    container,
    render: async (next: ReactNode) => {
      await act(async () => root.render(next));
    },
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

const WINDOW_LABELS = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00–${String((hour + 3) % 24).padStart(2, "0")}:00`);
const fire = async (el: EventTarget, event: Event) => {
  await act(async () => {
    el.dispatchEvent(event);
  });
};
const click = (el: Element) => fire(el, new window.MouseEvent("click", { bubbles: true, cancelable: true }));
const key = (el: EventTarget, k: string) => fire(el, new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
// React synthesizes onMouseEnter / onMouseLeave from native mouseover / mouseout — a raw mouseenter never reaches the
// handlers — so the enter / leave helpers dispatch those instead (relatedTarget null = from / to outside the page).
const mouse = (el: EventTarget, type: "mouseenter" | "mousemove" | "mouseleave", x = 400, y = 300) => {
  const native = type === "mouseenter" ? "mouseover" : type === "mouseleave" ? "mouseout" : "mousemove";
  return fire(el, new window.MouseEvent(native, { bubbles: true, clientX: x, clientY: y }));
};

// The helpers mix Market rows with bare specs, so the row parameter is `any` on purpose (a `never` / `unknown` would not unify).
const col = (key: string): Column<any> => MARKET_COLUMNS.find((c) => c.key === key)!;
const low30 = col("low30").filters![0]!;
const verdict = col("verdict").filters![0]!;
const buy = col("best_buy_pct").filters![0]!;
const supply = col("supply").filters![0]!;
const ref = BUY_RESELL_COLUMNS.find((c) => c.key === "ref_price")!.filters! as readonly ColumnFilter<BuyResellDeal>[];

let spies: ReturnType<typeof vi.spyOn>[] = [];
beforeEach(() => {
  process.env.TZ = "UTC";
  spies = [];
});
afterEach(() => {
  delete process.env.TZ;
  spies.forEach((spy) => spy.mockRestore());
  document.body.replaceChildren();
});

/** A mounted popover with its change spy; `values` re-renders on demand. */
async function popover(filters: readonly ColumnFilter<any>[], values: FilterState, label = "Low30") {
  const onChange = vi.fn();
  const ui = await mount(h(ColumnFilterPopover, { label, filters, values, onChange }));
  const rerender = (next: FilterState) => ui.render(h(ColumnFilterPopover, { label, filters, values: next, onChange }));
  return { ...ui, onChange, rerender, trigger: ui.container.querySelector("button.mkt-filter-btn")!, get panel() { return document.querySelector("[role=dialog]"); } };
}

describe("ColumnFilterPopover", () => {
  test("the trigger is quiet while inactive and antique gold with a dot while the column filters", async () => {
    const off = await popover([low30], {});
    expect(off.trigger.getAttribute("aria-label")).toBe("Filter Low30");
    expect(off.trigger.getAttribute("aria-expanded")).toBe("false");
    expect(off.trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(off.trigger.getAttribute("title")).toBe("Filter by Low30");
    expect(off.trigger.querySelector("svg")).not.toBeNull();
    expect(off.trigger.className).not.toContain("mkt-filter-on");
    expect(off.trigger.querySelector(".mkt-filter-dot")).toBeNull();
    expect(off.panel).toBeNull();
    await off.rerender({ low30: { min: null, max: 25000 } });
    expect(off.trigger.className).toContain("mkt-filter-on");
    expect(off.trigger.querySelector(".mkt-filter-dot")).not.toBeNull();
    expect(off.trigger.getAttribute("title")).toBe("Low30 filter active — edit or reset");
    await off.unmount();
  });

  test("a filter's own hint and placeholder spell out what the cells don't (the sign of a percent, an ID search)", async () => {
    const discount: ColumnFilter<any> = { key: "discount", label: "Discount", type: "pct", value: () => -20, hint: "Negative like the cells: Max -20 means at least 20% off." };
    const mats: ColumnFilter<any> = { key: "mats", label: "Materials", type: "text", value: () => "", placeholder: "Search by name or ID" };
    const ui = await popover([discount, mats], {}, "Discount");
    await click(ui.trigger);
    expect([...ui.panel!.querySelectorAll(".mkt-pop-hint")].map((p) => p.textContent)).toEqual(["Negative like the cells: Max -20 means at least 20% off."]); // the money hint stays out of a percent filter
    expect(ui.panel!.querySelector("input[placeholder='Search by name or ID']")).not.toBeNull();
    expect(ui.panel!.querySelector("input[placeholder='Search by name']")).toBeNull();
    await ui.unmount();
  });

  test("opens a dialog anchored to the header with the first field focused and the bounds as WoW money; Escape closes and returns focus", async () => {
    const ui = await popover([low30], { low30: { min: 10000, max: 25000 } });
    await click(ui.trigger);
    expect(ui.trigger.getAttribute("aria-expanded")).toBe("true");
    const panel = ui.panel!;
    expect(panel.getAttribute("aria-label")).toBe("Low30 filter");
    const [min, max] = [...panel.querySelectorAll("input")];
    expect(min!.value).toBe("1g 00s"); // 10000c, formatted like every Money in the app and parsed straight back
    expect(max!.value).toBe("2g 50s"); // 25000c, which parses straight back
    expect(document.activeElement).toBe(min);
    expect(panel.textContent).toContain("10 = 10g"); // the money hint
    expect(panel.querySelector(".mkt-popover-reset")!.hasAttribute("disabled")).toBe(false);
    await key(min!, "Escape");
    expect(ui.panel).toBeNull();
    expect(document.activeElement).toBe(ui.trigger);
    expect(ui.onChange).not.toHaveBeenCalled();
    await ui.unmount();
  });

  test("a bad money string is never dropped silently: an inline error, Apply disabled", async () => {
    const ui = await popover([low30], {});
    await click(ui.trigger);
    const [min, max] = [...ui.panel!.querySelectorAll("input")];
    await type(min!, "5 g!");
    expect(min!.getAttribute("aria-invalid")).toBe("true");
    const errorId = min!.getAttribute("aria-describedby");
    expect(errorId && ui.panel!.querySelector(`#${CSS.escape(errorId)}`)!.textContent).toMatch(/Enter WoW money/);
    expect(ui.panel!.querySelector(".mkt-popover-apply")!.hasAttribute("disabled")).toBe(true);
    await type(min!, "2g 50s");
    expect(min!.getAttribute("aria-invalid")).toBeNull();
    expect(ui.panel!.querySelector(".mkt-pop-error")).toBeNull();
    await type(max!, "10"); // plain gold
    expect(ui.panel!.querySelector(".mkt-popover-apply")!.hasAttribute("disabled")).toBe(false);
    await ui.unmount();
  });

  test("Enter or Apply commits the parsed bounds and closes; integer columns reject decimals; min above max warns but applies", async () => {
    const ui = await popover([low30], {});
    await click(ui.trigger);
    let [min, max] = [...ui.panel!.querySelectorAll("input")];
    await type(min!, "50s");
    await type(max!, "1.5g");
    await key(max!, "Enter");
    expect(ui.onChange).toHaveBeenCalledWith("low30", { min: 5000, max: 15000 });
    expect(ui.panel).toBeNull();
    expect(ui.onChange).toHaveBeenCalledTimes(1);

    await ui.rerender({ low30: { min: 5000, max: 15000 } });
    await click(ui.trigger);
    [min, max] = [...ui.panel!.querySelectorAll("input")];
    await type(max!, "");
    await click(ui.panel!.querySelector(".mkt-popover-apply")!);
    expect(ui.onChange).toHaveBeenLastCalledWith("low30", { min: 5000, max: null });
    await ui.unmount();

    const counts = await popover([supply], {}, "Supply");
    await click(counts.trigger);
    const [smin] = [...counts.panel!.querySelectorAll("input")];
    await type(smin!, "2.5");
    expect(counts.panel!.textContent).toContain("Enter a whole number");
    expect(counts.panel!.querySelector(".mkt-popover-apply")!.hasAttribute("disabled")).toBe(true);
    await type(smin!, "12");
    await click(counts.panel!.querySelector(".mkt-popover-apply")!);
    expect(counts.onChange).toHaveBeenLastCalledWith("supply", { min: 12, max: null });
    await counts.unmount();

    const warn = await popover([supply], {}, "Supply");
    await click(warn.trigger);
    const [wmin, wmax] = [...warn.panel!.querySelectorAll("input")];
    await type(wmin!, "20");
    await type(wmax!, "10");
    expect(warn.panel!.textContent).toContain("Min is above max");
    await click(warn.panel!.querySelector(".mkt-popover-apply")!);
    expect(warn.onChange).toHaveBeenCalledWith("supply", { min: 20, max: 10 });
    await warn.unmount();
  });

  test("checkboxes filter at once in option order; unchecking the last clears the filter", async () => {
    const ui = await popover([verdict], {}, "Verdict");
    await click(ui.trigger);
    const boxes = [...ui.panel!.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(boxes.map((b) => b.parentElement!.textContent)).toEqual(["INSTANT BUY", "GREAT BUY", "GOOD BUY", "FAIR", "HIGH", "OVERPRICED", "No verdict"]);
    expect(ui.panel!.querySelector(".mkt-popover-apply")).toBeNull(); // nothing to apply
    await click(boxes[3]!); // FAIR
    expect(ui.onChange).toHaveBeenLastCalledWith("verdict", ["FAIR"]);
    await ui.rerender({ verdict: ["FAIR"] }); // the page commits synchronously, so the next click sees it
    await click(boxes[1]!); // GOOD BUY… no, GREAT BUY
    expect(ui.onChange).toHaveBeenLastCalledWith("verdict", ["GREAT BUY", "FAIR"]); // option order, whatever the click order
    await ui.rerender({ verdict: ["GREAT BUY", "FAIR"] });
    const again = [...ui.panel!.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(again.map((b) => b.checked)).toEqual([false, true, false, true, false, false, false]);
    await click(again[1]!);
    await ui.rerender({ verdict: ["FAIR"] }); // committed again before the second click
    await click(again[3]!);
    expect(ui.onChange).toHaveBeenLastCalledWith("verdict", undefined);
    await ui.unmount();
  });

  test("timing: Active now and Has timing toggle at once on top of the committed bounds; the % bounds wait for Apply", async () => {
    const ui = await popover([buy], {}, "Best Buy");
    await click(ui.trigger);
    const [active, has] = [...ui.panel!.querySelectorAll("input")];
    expect([active!.parentElement!.textContent, has!.parentElement!.textContent]).toEqual(["Active now", "Has timing"]);
    await click(active!);
    expect(ui.onChange).toHaveBeenLastCalledWith("buy", { activeNow: true, hasTiming: false, min: null, max: null });
    await ui.rerender({ buy: { activeNow: true, hasTiming: false, min: null, max: null } });
    expect(ui.trigger.className).toContain("mkt-filter-on");
    const [active2, has2, min2] = [...ui.panel!.querySelectorAll<HTMLInputElement>("input")];
    expect(active2!.checked).toBe(true);
    await click(has2!); // instant, keeping the committed (empty) bounds
    expect(ui.onChange).toHaveBeenLastCalledWith("buy", { activeNow: true, hasTiming: true, min: null, max: null });
    await type(min2!, "-15"); // typed: not yet committed
    expect(ui.onChange).toHaveBeenCalledTimes(2);
    await key(min2!, "Enter"); // now everything: toggles + bounds
    expect(ui.onChange).toHaveBeenLastCalledWith("buy", { activeNow: true, hasTiming: true, min: -15, max: null });
    expect(ui.panel).toBeNull();
    await ui.unmount();
  });

  test("Reset column clears every filter of the column (Ref has two) and closes; it is disabled while inactive", async () => {
    const ui = await popover(ref, { ref: { min: null, max: 10000 }, ref_kind: ["vendor_floor"] }, "Ref");
    await click(ui.trigger);
    expect([...ui.panel!.querySelectorAll(".mkt-pop-label")].map((n) => n.textContent)).toEqual(["Ref", "Min", "Max", "Ref"]); // the bound spec (heading, Min, Max), then the kind spec
    await click(ui.panel!.querySelector(".mkt-popover-reset")!);
    expect(ui.onChange).toHaveBeenCalledWith("ref", undefined);
    expect(ui.onChange).toHaveBeenCalledWith("ref_kind", undefined);
    expect(ui.panel).toBeNull();
    await ui.unmount();
    const inactive = await popover([low30], {});
    await click(inactive.trigger);
    expect(inactive.panel!.querySelector(".mkt-popover-reset")!.hasAttribute("disabled")).toBe(true);
    await inactive.unmount();
  });

  test("a click outside closes; the trigger toggles; a scroll closes", async () => {
    const ui = await popover([low30], {});
    await click(ui.trigger);
    expect(ui.panel).not.toBeNull();
    await click(ui.trigger);
    expect(ui.panel).toBeNull();
    await click(ui.trigger);
    await click(ui.panel!.querySelector("input")!); // inside: stays open
    expect(ui.panel).not.toBeNull();
    await fire(document.body, new window.Event("pointerdown", { bubbles: true }));
    expect(ui.panel).toBeNull();
    await click(ui.trigger);
    await fire(window, new window.Event("scroll"));
    expect(ui.panel).toBeNull();
    await ui.unmount();
  });

  test("the text control filters as you type; SSR of a control renders its fields without a DOM", async () => {
    const onChange = vi.fn();
    const ui = await mount(h(ColumnFilterPopover, { label: "Item", filters: [col("name").filters![0]!], values: {}, onChange }));
    await click(ui.container.querySelector("button.mkt-filter-btn")!);
    const input = document.querySelector<HTMLInputElement>("input[type=text]")!; // portaled to the body
    await type(input, "  lotus ");
    expect(onChange).toHaveBeenLastCalledWith("search", "  lotus ");
    await type(input, "   ");
    expect(onChange).toHaveBeenLastCalledWith("search", undefined);
    await ui.unmount();
    const html = renderToStaticMarkup(
      h(FilterControl, { filter: buy, value: undefined, draft: { min: "", max: "-10", activeNow: true, hasTiming: false }, onDraft: () => {}, onCommit: () => {}, parsed: { min: { value: null, error: null }, max: { value: -10, error: null } } }),
    );
    expect(html).toContain("Active now");
    expect(html).toContain("Has timing");
    expect(html.match(/<input/g)).toHaveLength(4);
    expect(html).toContain('value="-10"');
  });
});

describe("ColumnHeader", () => {
  test("sorts on click with aria-sort following, and shows the column's explanation as a tooltip on hover or focus", async () => {
    const onToggle = vi.fn();
    const column = col("dos");
    const ui = await mount(h(ColumnHeader, { column, sort: { dir: null, onToggle } }));
    const th = ui.container.querySelector("th")!;
    expect(th.className).toContain("mkt-num");
    expect(th.getAttribute("aria-sort")).toBe("none");
    const label = th.querySelector("button.mkt-sort-btn")!;
    expect(label.textContent).toContain("DoS");
    expect(th.querySelector("button.mkt-filter-btn")!.getAttribute("aria-label")).toBe("Filter DoS");
    expect(document.querySelector("[role=tooltip]")).toBeNull();
    await click(label);
    expect(onToggle).toHaveBeenCalledTimes(1);
    await ui.render(h(ColumnHeader, { column, sort: { dir: "desc", onToggle } }));
    expect(th.getAttribute("aria-sort")).toBe("descending");
    expect(label.textContent).toContain("↓");
    await ui.render(h(ColumnHeader, { column, sort: { dir: "asc", onToggle } }));
    expect(label.textContent).toContain("↑");
    await mouse(label, "mouseenter", 100, 200);
    const tip = document.querySelector<HTMLElement>("[role=tooltip]")!;
    expect(tip.textContent).toBe(column.hint);
    expect(ui.container.querySelector("[role=tooltip]")).toBeNull(); // portaled to the body: never inside the sort button's name
    expect(tip.parentElement).toBe(document.body);
    expect(tip.className).not.toContain("mkt-tooltip-placing"); // measured, then positioned
    expect(tip.style.left).not.toBe("");
    await mouse(label, "mousemove", 110, 210);
    await mouse(label, "mouseleave");
    expect(document.querySelector("[role=tooltip]")).toBeNull();
    // Keyboard focus inside the header shows it too; blur hides it.
    await fire(label, new window.FocusEvent("focusin", { bubbles: true }));
    expect(document.querySelector("[role=tooltip]")).not.toBeNull();
    await fire(label, new window.FocusEvent("focusout", { bubbles: true }));
    expect(document.querySelector("[role=tooltip]")).toBeNull();
    // A column without filters has no funnel, and one without a hint shows no empty tooltip box.
    await ui.render(h(ColumnHeader, { column: { key: "mats", label: "Materials" }, sort: { dir: null, onToggle: () => {} } }));
    expect(ui.container.querySelector("button.mkt-sort-btn")).not.toBeNull();
    expect(ui.container.querySelector("button.mkt-filter-btn")).toBeNull();
    await mouse(ui.container.querySelector("button.mkt-sort-btn")!, "mouseenter", 100, 200);
    expect(document.querySelector("[role=tooltip]")).toBeNull();
    await ui.unmount();
  });

  test("the panel is portaled past the header's stacking context; focus leaving closes it; its own scroll does not", async () => {
    const ui = await popover([low30], {});
    await click(ui.trigger);
    expect(ui.panel).not.toBeNull();
    expect(ui.panel!.closest("th")).toBeNull(); // no sticky header cell around it
    expect(ui.panel!.parentElement).toBe(document.body);
    // Tabbing out of the panel to the next header's funnel closes it — never two dialogs open.
    await fire(document.body, new window.FocusEvent("focusin", { bubbles: true }));
    expect(ui.panel).toBeNull();
    await click(ui.trigger);
    expect(ui.panel).not.toBeNull();
    // The panel's own (capped-height) scroll keeps it open; the page scrolling closes it.
    await fire(ui.panel!, new window.Event("scroll"));
    expect(ui.panel).not.toBeNull();
    await fire(window, new window.Event("scroll"));
    expect(ui.panel).toBeNull();
    await ui.unmount();
  });

  test("layout-clamp scroll when filtering shrinks the table keeps the popover open, while a real user scroll closes it", async () => {
    let wrapWidth = 1557;
    let wrapLeft = 60;
    let wrapEl: HTMLDivElement | null = null;
    let barEl: HTMLDivElement | null = null;
    const renderTree = (values: FilterState) =>
      h(
        "div",
        null,
        h("div", {
          className: "mkt-top-scroll",
          ref: (node: HTMLDivElement | null) => {
            barEl = node;
          },
        }),
        h(
          "div",
          {
            className: "mkt-table-wrap",
            ref: (node: HTMLDivElement | null) => {
              wrapEl = node;
              if (node) {
                Object.defineProperty(node, "scrollWidth", { configurable: true, get: () => wrapWidth });
                Object.defineProperty(node, "scrollLeft", { configurable: true, get: () => wrapLeft });
              }
            },
          },
          h(ColumnFilterPopover, { label: "Demand", filters: [col("demand_conf").filters![0]!], values, onChange: () => {} }),
        ),
      );
    const ui = await mount(renderTree({}));
    const trigger = ui.container.querySelector("button.mkt-filter-btn")!;
    await click(trigger);
    expect(document.querySelector(".mkt-popover")).not.toBeNull();

    // A scroll event on an unrelated sibling container (e.g. synced TopScrollbar) never closes the popover.
    await fire(barEl!, new window.Event("scroll"));
    expect(document.querySelector(".mkt-popover")).not.toBeNull();

    // Filtering narrows the table (e.g. to zero rows), shrinking wrap.scrollWidth and clamping wrap.scrollLeft.
    wrapWidth = 1301;
    wrapLeft = 0;
    await ui.render(renderTree({ demand: ["LOW"] }));
    await fire(wrapEl!, new window.Event("scroll"));
    expect(document.querySelector(".mkt-popover")).not.toBeNull();

    // Once the layout-clamp frame settles, a genuine user scroll of the table container closes the popover.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    wrapLeft = 40;
    await fire(wrapEl!, new window.Event("scroll"));
    expect(document.querySelector(".mkt-popover")).toBeNull();
    await ui.unmount();
  });

  test("no Apply for a timing spec with only its two toggles; the money and percent keyboards keep their letters and minus", async () => {
    const sell = BUY_RESELL_COLUMNS.find((c) => c.key === "best_sell_hour")!.filters!; // no % accessor
    const ui = await popover(sell as readonly ColumnFilter<any>[], {}, "Best Sell");
    await click(ui.trigger);
    expect([...ui.panel!.querySelectorAll("label")].map((n) => n.textContent)).toEqual(["Active now", "Has timing"]);
    expect(ui.panel!.querySelector(".mkt-popover-apply")).toBeNull(); // nothing typed, nothing to apply
    expect(ui.panel!.querySelector(".mkt-popover-reset")).not.toBeNull();
    await ui.unmount();
    const money = await popover([low30], {});
    await click(money.trigger);
    expect([...money.panel!.querySelectorAll<HTMLInputElement>("input")].map((i) => i.inputMode)).toEqual(["", ""]); // `50s`, `2g 50s`
    await money.unmount();
    const counts = await popover([supply], {}, "Supply");
    await click(counts.trigger);
    expect(counts.panel!.querySelector<HTMLInputElement>("input")!.inputMode).toBe("numeric");
    await counts.unmount();
    const pcts = await popover([buy], {}, "Best Buy");
    await click(pcts.trigger);
    expect([...pcts.panel!.querySelectorAll<HTMLInputElement>("input[type=text]")].map((i) => i.inputMode)).toEqual(["", ""]); // `-15`
    await pcts.unmount();
  });
});

describe("FilterChips", () => {
  test("renders nothing without active filters", () => {
    const html = renderToStaticMarkup(h(FilterChips, { chips: [], onRemove: () => {}, onClearAll: () => {} }));
    expect(html).toBe("");
  });

  test("one labelled chip per active filter; × removes only that key, Clear all clears everything", async () => {
    const onRemove = vi.fn();
    const onClearAll = vi.fn();
    const chips = [
      { filter: verdict, text: "GREAT BUY, GOOD BUY" },
      { filter: low30, text: "≤ 5g" },
    ];
    const ui = await mount(h(FilterChips, { chips, onRemove, onClearAll }));
    const group = ui.container.querySelector('[role="group"][aria-label="Active column filters"]')!;
    const rendered = Array.from(group.querySelectorAll(".mkt-chip"));
    expect(rendered.map((c) => c.textContent?.replace("×", "").trim())).toEqual([
      "Verdict:GREAT BUY, GOOD BUY",
      "Low30:≤ 5g",
    ]);
    expect(rendered.map((c) => c.querySelector(".mkt-chip-x")?.getAttribute("aria-label"))).toEqual([
      "Remove Verdict filter",
      "Remove Low30 filter",
    ]);

    await click(rendered[1]!.querySelector(".mkt-chip-x")!);
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledWith("low30");
    expect(onClearAll).not.toHaveBeenCalled();

    await click(group.querySelector(".mkt-chip-clear")!);
    expect(onClearAll).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledTimes(1);
    await ui.unmount();
  });
});

describe("HoverTooltip", () => {
  const content = h("b", null, "Black Lotus card");
  const coarse = () => spies.push(vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList));

  test("follows the mouse beside the cursor, clears on leave, Escape, blur, and scroll; never intercepts the pointer", async () => {
    const ui = await mount(h(HoverTooltip, { className: "mkt-item-cell", content, children: h("a", { href: "/item/1" }, "Black Lotus") }));
    const cell = ui.container.querySelector("div.mkt-item-cell")!;
    expect(document.querySelector("[role=tooltip]")).toBeNull();
    await mouse(cell, "mouseenter", 400, 300);
    const tip = document.querySelector<HTMLElement>("[role=tooltip]")!;
    expect(tip.textContent).toBe("Black Lotus card");
    expect(tip.className).not.toContain("mkt-tooltip-placing");
    expect(tip.style.position).not.toBe("fixed"); // fixed comes from the stylesheet; inline style only places it
    await mouse(cell, "mousemove", 410, 310);
    expect(document.querySelectorAll("[role=tooltip]")).toHaveLength(1);
    await mouse(cell, "mouseleave");
    expect(document.querySelector("[role=tooltip]")).toBeNull();
    await mouse(cell, "mouseenter", 1400, 890);
    expect(document.querySelector("[role=tooltip]")).not.toBeNull();
    await fire(document, new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector("[role=tooltip]")).toBeNull();
    await fire(ui.container.querySelector("a")!, new window.FocusEvent("focusin", { bubbles: true }));
    expect(document.querySelector("[role=tooltip]")).not.toBeNull();
    await fire(window, new window.Event("scroll"));
    expect(document.querySelector("[role=tooltip]")).toBeNull();
    await fire(ui.container.querySelector("a")!, new window.FocusEvent("focusin", { bubbles: true }));
    await fire(ui.container.querySelector("a")!, new window.FocusEvent("focusout", { bubbles: true }));
    expect(document.querySelector("[role=tooltip]")).toBeNull();
    await ui.unmount();
  });

  test("a coarse (touch) pointer never gets a tooltip, so a tap goes straight to the link", async () => {
    coarse();
    const ui = await mount(h(HoverTooltip, { className: "mkt-item-cell", content, children: h("a", { href: "/item/1" }, "Black Lotus") }));
    await mouse(ui.container.querySelector("div")!, "mouseenter", 400, 300);
    await fire(ui.container.querySelector("a")!, new window.FocusEvent("focusin", { bubbles: true }));
    expect(document.querySelector("[role=tooltip]")).toBeNull();
    await ui.unmount();
  });
});

describe("tooltip cards", () => {
  const item = (overrides: Partial<CatalogItem> = {}): CatalogItem => ({
    item_id: 13468,
    name: "Black Lotus",
    quality: "UNCOMMON",
    class_id: 7,
    subclass_id: 0,
    sell_price: 0,
    item_level: 0,
    required_level: 0,
    is_stackable: 1,
    is_equippable: 0,
    house_id: 0,
    min_price: 100000,
    low30: 100000,
    median_7d: 100000,
    supply: 781,
    sold_low_day: 2107.92,
    relist_noise: 0.11,
    dos: 0.4,
    demand_conf: "HIGH",
    is_random_suffix: false,
    best_buy_hour: null,
    best_buy_pct: null,
    best_sell_hour: null,
    best_sell_pct: null,
    median_24h: null,
    icon: "132889",
    fresh_low: null,
    ...overrides,
  });
  const BASE = "https://render.worldofwarcraft.com/forever-eu/icons/56";
  // happy-dom rewrites import.meta.url to an http:// URL, so resolve the fixture from the project root instead.
  const deals = JSON.parse(readFileSync(resolve(process.cwd(), "fixtures/deals.json"), "utf8")) as DealsPayload;

  test("a Market item: framed 32px icon, quality-colored name, #id and kind, verdict line, prices with bait and ±%, timing, liquidity", () => {
    const html = renderToStaticMarkup(
      h(ItemTooltipCard, {
        item: item({ min_price: 70000, median_24h: 99000, median_7d: 120000, sell_price: 50000, best_buy_hour: 5, best_buy_pct: -12.5, best_sell_hour: 19, best_sell_pct: 9 }),
        windowLabels: WINDOW_LABELS,
        iconBaseUrl: BASE,
      }),
    );
    expect(html).toContain('src="https://render.worldofwarcraft.com/forever-eu/icons/56/132889.jpg"');
    expect(html).toContain("width:32px;height:32px");
    expect(html).toContain("mkt-tip-name mkt-q-UNCOMMON\">Black Lotus");
    expect(html).toContain("#13468 · Commodity");
    expect(html).toContain("GREAT BUY"); // −16.7 % vs 120000
    expect(html).toMatch(/17% below the 7d median \(24h median 9g 90s\)/);
    expect(html).toContain("Now (Low30)");
    expect(html).toContain("mkt-price-bait"); // 70000 < 75 % of 100000
    expect(html).toContain("bait?");
    expect(html).toContain("24h Med");
    expect(html).toContain("7d Med");
    expect(html).toContain("-16.7%");
    expect(html).toContain("Vendor");
    expect(html).toContain("05:00–08:00");
    expect(html).toContain("-12%"); // −12.5 % as a compact whole %
    expect(html).toContain("19:00–22:00");
    expect(html).toContain("+9%");
    for (const label of ["Supply", "Sold/day", "DoS", "Relist", "Demand"]) expect(html).toContain(label);
    expect(html).toContain("2,108");
    expect(html).toContain("0.11×");
    expect(html).toContain("mkt-dem-HIGH\">HIGH");
  });

  test("missing optional fields: no verdict line, dashes instead of prices and timing, a placeholder icon, equipment subtitle", () => {
    expect(itemSubtitle(item({ house_id: 111, is_equippable: 1, item_level: 40, required_level: 25 }))).toBe("Equipment · iLvl 40 · Req 25");
    expect(itemSubtitle(item({ house_id: 111, item_level: 3 }))).toBe("Item · iLvl 3");
    expect(itemSubtitle(item())).toBe("Commodity");
    const html = renderToStaticMarkup(h(ItemTooltipCard, { item: item({ name: null, quality: null, icon: null, house_id: 111, is_equippable: 1, item_level: 40, required_level: 5, low30: 0, min_price: 0, median_7d: null, dos: null, relist_noise: null }), windowLabels: WINDOW_LABELS, iconBaseUrl: null }));
    expect(html).toContain("Item #13468");
    expect(html).toContain("#13468 · Equipment · iLvl 40 · Req 5");
    expect(html).toContain("mkt-q-UNKNOWN");
    expect(html).toContain("mkt-icon-placeholder");
    expect(html).toContain("No verdict — no live listing or no 7-day baseline.");
    expect(html).not.toContain("24h Med");
    expect(html).not.toContain("Vendor");
    expect(html).not.toContain("bait?");
    // now, min, 7d med, best buy, best sell, DoS, relist (the "No verdict —" sentence is not a value cell)
    expect(html.match(/mkt-tip-v num[^"]*">(?:<span class="muted">)?—</g)).toHaveLength(7);
  });

  test("Buy & Resell card: the deal's numbers, the exit kind, the sell window, liquidity", () => {
    const deal = deals.buy_resell[0] as BuyResellDeal;
    const html = renderToStaticMarkup(h(BuyResellTooltipCard, { deal, windowLabels: WINDOW_LABELS, iconBaseUrl: BASE }));
    expect(html).toContain("#13468 · Resell · 7d Median");
    expect(html).toContain("Buy At");
    expect(html).toContain(">9g</span>");
    expect(html).toContain("Ref");
    expect(html).toContain("7d med");
    expect(html).toContain("-12%");
    expect(html).toContain("Net Profit");
    expect(html).toContain(">72s</span>");
    expect(html).toContain("+8%");
    expect(html).toContain("19:00–22:00");
    expect(html).toContain("+19%");
    expect(html).toContain("781");
    expect(html).toContain("2,108");
    expect(html).toContain("0.4d");
    expect(html).toContain("mkt-dem-HIGH");
    // The potion exits at the vendor floor; a null premium shows the window alone.
    const potion = deals.buy_resell[1] as BuyResellDeal;
    const floor = renderToStaticMarkup(h(BuyResellTooltipCard, { deal: { ...potion, best_sell_pct: null, dos: null }, windowLabels: WINDOW_LABELS, iconBaseUrl: null }));
    expect(floor).toContain("Resell · Vendor Floor");
    expect(floor).toContain("Vendor Floor");
    expect(floor).toContain("15:00–18:00");
    expect(floor).not.toContain("+20%");
    expect(floor).toContain("mkt-icon-placeholder");
  });

  test("Disenchant card: ilvl, the buy, the DE value, profit, margin, and the top materials with chance × qty × unit", () => {
    const deal = deals.disenchant[0] as DisenchantDeal;
    const html = renderToStaticMarkup(h(DisenchantTooltipCard, { deal, iconBaseUrl: null }));
    expect(html).toContain("Item #9375");
    expect(html).toContain("#9375 · Disenchant · iLvl 40");
    expect(html).toContain("DE Value");
    expect(html).toContain(">46g</span>");
    expect(html).toContain("+51.7%");
    expect(html).toContain("Large Brilliant Shard");
    expect(html).toContain("50% × 1 × ");
    expect(html).toContain("75% × 1.5 × ");
    expect(html).not.toContain("more");
    const many = renderToStaticMarkup(h(DisenchantTooltipCard, { deal: { ...deal, mats: Array.from({ length: 6 }, (_, i) => ({ ...deal.mats[0]!, item_id: i })) }, iconBaseUrl: null }));
    expect(many).toContain("+2 more");
    const none = renderToStaticMarkup(h(DisenchantTooltipCard, { deal: { ...deal, mats: [] }, iconBaseUrl: null }));
    expect(none).not.toContain("Materials");
  });

  test("Known Crafts card: profession, reagent cost → sale, profit, margin, the sell window, and the top reagents", () => {
    const deal = deals.crafts[1] as CraftDeal;
    const html = renderToStaticMarkup(h(CraftTooltipCard, { deal, windowLabels: WINDOW_LABELS, iconBaseUrl: null }));
    expect(html).toContain("Arcanite Skeleton Key");
    expect(html).toContain("#15872 · Craft · Blacksmithing");
    expect(html).toContain("Mat Cost");
    expect(html).toContain("Sale");
    expect(html).toContain(">13g</span>");
    expect(html).toContain("+1.6%");
    expect(html).toContain(">115</span>"); // 114.82 sold/day, rounded like the column
    expect(html).toContain("0.4d");
    expect(html).toContain("15:00–18:00");
    expect(html).toContain("Thorium Ore");
    expect(html).toContain("Arcanite Bar");
    expect(html).toContain(" (subcraft)");
    expect(html).not.toContain("Supply");
    const blank = renderToStaticMarkup(h(CraftTooltipCard, { deal: { ...deal, name: "  ", sold_low_day: 0, dos: null, mats: [] }, windowLabels: WINDOW_LABELS, iconBaseUrl: null }));
    expect(blank).toContain("Item #15872");
    expect(blank).toContain("0");
    expect(blank).toContain("—"); // DoS
    expect(blank).not.toContain("Reagents");
  });
});

describe("column resizing", () => {
  const header = async (key: string, onResize: ReturnType<typeof vi.fn>, width: number | null = 200) => {
    const onToggle = vi.fn();
    const ui = await mount(h(ColumnHeader, { column: col(key), sort: { dir: null, onToggle }, width, onResize: onResize as (key: string, width: number | null, min: number) => void }));
    return { ...ui, onToggle, handle: ui.container.querySelector<HTMLElement>(".mkt-resize")!, th: ui.container.querySelector("th")! };
  };
  const pointer = (el: Element, type: string, x: number, button = 0) =>
    fire(el, new (window.PointerEvent ?? window.MouseEvent)(type, { bubbles: true, cancelable: true, clientX: x, pointerId: 7, button }));

  test("the handle is a vertical separator with the width as its value, and the header wears the width", async () => {
    const onResize = vi.fn();
    const ui = await header("low30", onResize, 180);
    expect(ui.handle.getAttribute("role")).toBe("separator");
    expect(ui.handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(ui.handle.getAttribute("aria-label")).toBe("Resize Low30 column");
    expect(ui.handle.getAttribute("aria-valuenow")).toBe("180");
    expect(ui.handle.getAttribute("aria-valuemin")).toBe("64");
    expect(ui.handle.getAttribute("aria-valuemax")).toBe("480");
    expect(ui.container.querySelector(".mkt-sort-btn")).not.toBeNull(); // the sort stays where it was
    await ui.render(h(ColumnHeader, { column: col("low30"), sort: { dir: null, onToggle: () => {} }, width: null, onResize }));
    expect(ui.handle.getAttribute("aria-valuenow")).toBeNull();
    expect(ui.handle.getAttribute("aria-valuetext")).toBe("default width");
    await ui.unmount();
    const clampedPrimary = await header("name", onResize, 80);
    expect(clampedPrimary.handle.getAttribute("aria-valuemin")).toBe(String(PRIMARY_COL_MIN_WIDTH));
    expect(clampedPrimary.handle.getAttribute("aria-valuenow")).toBe(String(PRIMARY_COL_MIN_WIDTH));
    expect(clampedPrimary.handle.getAttribute("aria-valuetext")).toBe(`${PRIMARY_COL_MIN_WIDTH}px`);
    await clampedPrimary.unmount();
  });

  test("non-primary mouse buttons do not start a resize drag, and initial resize subtracts body cell padding", async () => {
    const onResize = vi.fn();
    const ui = await header("low30", onResize, 200);
    await pointer(ui.handle, "pointerdown", 100, 2);
    await pointer(ui.handle, "pointermove", 180, 2);
    expect(onResize).not.toHaveBeenCalled();
    await ui.unmount();

    const table = await mount(
      h(
        "table",
        null,
        h("thead", null, h("tr", null, h(ColumnHeader, { column: col("low30"), sort: { dir: null, onToggle: () => {} }, width: null, onResize }))),
        h("tbody", null, h("tr", null, h("td", { style: { paddingLeft: "8px", paddingRight: "8px" } }, "1g"))),
      ),
    );
    const th = table.container.querySelector("th")!;
    const handle = table.container.querySelector<HTMLElement>(".mkt-resize")!;
    spies.push(vi.spyOn(th, "getBoundingClientRect").mockReturnValue({ width: 200, height: 32, top: 0, left: 0, right: 200, bottom: 32, x: 0, y: 0, toJSON: () => ({}) }));
    await key(handle, "ArrowLeft");
    expect(onResize).toHaveBeenLastCalledWith("low30", 168, 64);
    await key(handle, "ArrowRight");
    expect(onResize).toHaveBeenLastCalledWith("low30", 200, 64);
    await table.unmount();
  });

  test("Reset column in the filter popover also resets a custom width without firing spurious filter edits", async () => {
    const onResize = vi.fn();
    const onChange = vi.fn();
    const ui = await mount(h(ColumnHeader, { column: col("low30"), sort: { dir: null, onToggle: () => {} }, width: 180, onResize, values: {}, onChange }));
    const funnel = ui.container.querySelector("button.mkt-filter-btn")!;
    expect(funnel.className).not.toContain("mkt-filter-on");
    await click(funnel);
    const resetBtn = document.querySelector<HTMLButtonElement>(".mkt-popover-reset")!;
    expect(resetBtn.disabled).toBe(false);
    await click(resetBtn);
    expect(onResize).toHaveBeenCalledWith("low30", null, 64);
    expect(onChange).not.toHaveBeenCalled();
    expect(document.querySelector("[role=dialog]")).toBeNull();

    await ui.render(h(ColumnHeader, { column: col("low30"), sort: { dir: null, onToggle: () => {} }, width: 180, onResize, values: { low30: { min: 1000, max: null } }, onChange }));
    await click(funnel);
    await click(document.querySelector<HTMLButtonElement>(".mkt-popover-reset")!);
    expect(onChange).toHaveBeenCalledWith("low30", undefined);
    expect(onResize).toHaveBeenLastCalledWith("low30", null, 64);
    await ui.unmount();
  });

  test("pointer drag resizes live, clamped to the bounds, and never sorts", async () => {
    const onResize = vi.fn();
    const ui = await header("low30", onResize, 200);
    await pointer(ui.handle, "pointerdown", 100);
    await pointer(ui.handle, "pointermove", 150);
    expect(onResize).toHaveBeenLastCalledWith("low30", 250, 64);
    await pointer(ui.handle, "pointermove", 5000); // far past the maximum
    expect(onResize).toHaveBeenLastCalledWith("low30", 480, 64);
    await pointer(ui.handle, "pointermove", -5000); // far under the minimum
    expect(onResize).toHaveBeenLastCalledWith("low30", 64, 64);
    await pointer(ui.handle, "pointerup", -5000);
    await pointer(ui.handle, "pointermove", 300); // released: ignored
    expect(onResize).toHaveBeenLastCalledWith("low30", 64, 64);
    await click(ui.handle);
    expect(ui.onToggle).not.toHaveBeenCalled(); // a press on the handle is not a sort
    await ui.unmount();
    // The primary column has a higher floor.
    const item = await header("name", onResize, 200);
    expect(item.handle.getAttribute("aria-valuemin")).toBe(String(PRIMARY_COL_MIN_WIDTH));
    await pointer(item.handle, "pointerdown", 0);
    await pointer(item.handle, "pointermove", -5000);
    expect(onResize).toHaveBeenLastCalledWith("name", PRIMARY_COL_MIN_WIDTH, PRIMARY_COL_MIN_WIDTH);
    await ui.unmount();
    await item.unmount();
  });

  test("← → step the width (Shift steps further); double-click resets to the natural width", async () => {
    const onResize = vi.fn();
    const ui = await header("low30", onResize, 200);
    await key(ui.handle, "ArrowRight");
    expect(onResize).toHaveBeenLastCalledWith("low30", 216, 64);
    await fire(ui.handle, new window.KeyboardEvent("keydown", { key: "ArrowLeft", shiftKey: true, bubbles: true, cancelable: true }));
    expect(onResize).toHaveBeenLastCalledWith("low30", 136, 64);
    await fire(ui.handle, new window.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    expect(onResize).toHaveBeenLastCalledWith("low30", null, 64);
    expect(ui.onToggle).not.toHaveBeenCalled();
    await ui.unmount();
  });
});

describe("ColumnsPicker", () => {
  const picker = async (prefs: { hidden: string[]; widths: Record<string, number> }) => {
    const onToggle = vi.fn();
    const onReset = vi.fn();
    const ui = await mount(h(ColumnsPicker, { columns: MARKET_COLUMNS, prefs, onToggle, onReset }));
    const rerender = (next: { hidden: string[]; widths: Record<string, number> }) =>
      ui.render(h(ColumnsPicker, { columns: MARKET_COLUMNS, prefs: next, onToggle, onReset }));
    return { ...ui, onToggle, onReset, rerender, button: ui.container.querySelector("button.mkt-columns-btn")!, get dialog() { return document.querySelector("[role=dialog]"); } };
  };

  test("lists every column with the primary one locked on; hiding one renames the button; reset clears and closes", async () => {
    const ui = await picker({ hidden: [], widths: {} });
    expect(ui.button.textContent).toBe("Columns");
    expect(ui.button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(ui.dialog).toBeNull();
    await click(ui.button);
    expect(ui.button.getAttribute("aria-expanded")).toBe("true");
    const dialog = ui.dialog!;
    expect(dialog.parentElement).toBe(document.body); // portaled past the toolbar
    const boxes = [...dialog.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(boxes).toHaveLength(MARKET_COLUMNS.length);
    const item = boxes.find((b) => b.closest("label")!.textContent!.includes("Item"))!;
    expect([item.disabled, item.checked]).toEqual([true, true]); // the table can never become empty
    await click(boxes.find((b) => b.closest("label")!.textContent!.includes("DoS"))!);
    expect(ui.onToggle).toHaveBeenLastCalledWith("dos", false);
    expect(dialog.querySelector<HTMLButtonElement>(".mkt-popover-reset")!.disabled).toBe(true); // nothing customized yet
    await ui.rerender({ hidden: ["dos"], widths: {} });
    expect(ui.button.textContent).toBe("Columns (12/13)");
    expect(ui.dialog!.querySelector<HTMLButtonElement>(".mkt-popover-reset")!.disabled).toBe(false);
    await click(dialog.querySelector(".mkt-popover-reset")!);
    expect(ui.onReset).toHaveBeenCalledTimes(1);
    expect(ui.dialog).toBeNull();
    expect(document.activeElement).toBe(ui.button); // focus comes back to the trigger
    await ui.unmount();
  });

  test("opening moves focus to the first enabled checkbox so keyboard users can tab and press Escape", async () => {
    const ui = await picker({ hidden: [], widths: {} });
    await click(ui.button);
    const boxes = [...ui.dialog!.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(boxes[0]!.disabled).toBe(true);
    expect(document.activeElement).toBe(boxes[1]);
    await key(document.activeElement!, "Escape");
    expect(ui.dialog).toBeNull();
    expect(document.activeElement).toBe(ui.button);
    await click(ui.button);
    await fire(document.body, new window.Event("pointerdown", { bubbles: true }));
    expect(ui.dialog).toBeNull();
    await ui.unmount();
  });
});

describe("TopScrollbar", () => {
  const metrics = { scrollWidth: 1506, clientWidth: 351 };
  const left = new WeakMap<Element, number>();
  beforeAll(() => {
    Object.defineProperty(window.HTMLElement.prototype, "scrollWidth", { configurable: true, get: () => metrics.scrollWidth });
    Object.defineProperty(window.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => metrics.clientWidth });
  });

  test("appears only while the table is wider than its container, and the two positions stay in step both ways", async () => {
    const wrapRef = { current: null as HTMLElement | null };
    const ui = await mount(h("div", null, h(TopScrollbar, { targetRef: wrapRef }), h("div", { className: "mkt-table-wrap", ref: wrapRef }, h("table"))));
    const bar = ui.container.querySelector<HTMLElement>(".mkt-top-scroll")!;
    const wrap = ui.container.querySelector<HTMLElement>(".mkt-table-wrap")!;
    // happy-dom owns `scrollLeft` per element, so the two positions are tracked per instance here.
    for (const el of [bar, wrap]) {
      Object.defineProperty(el, "scrollLeft", { configurable: true, get: () => left.get(el) ?? 0, set: (value: number) => void left.set(el, value) });
    }
    expect(bar.hidden).toBe(false); // 1506 > 351
    expect(bar.querySelector<HTMLElement>(".mkt-top-scroll-spacer")!.style.width).toBe("1506px");
    expect(bar.getAttribute("role")).toBe("region");
    left.set(wrap, 400);
    await fire(wrap, new window.Event("scroll"));
    expect(left.get(bar)).toBe(400); // the table scrolled → the bar follows
    left.set(bar, 900);
    await fire(bar, new window.Event("scroll"));
    expect(left.get(wrap)).toBe(900); // the bar scrolled → the table follows
    await ui.render(h("div", null)); // unmount the pair
    // A table that fits hides the bar.
    metrics.scrollWidth = 300;
    const fits = await mount(h("div", null, h(TopScrollbar, { targetRef: wrapRef }), h("div", { className: "mkt-table-wrap", ref: wrapRef }, h("table"))));
    expect(fits.container.querySelector<HTMLElement>(".mkt-top-scroll")!.hidden).toBe(true);
    metrics.scrollWidth = 1506;
    await fits.unmount();
    await ui.unmount();
  });

  test("async scroll echoes never snap an actively scrolled bar or table backwards, and hidden-to-visible sync preserves scrollLeft", async () => {
    const wrapRef = { current: null as HTMLElement | null };
    const ui = await mount(h("div", null, h(TopScrollbar, { targetRef: wrapRef }), h("div", { className: "mkt-table-wrap", ref: wrapRef }, h("table"))));
    const bar = ui.container.querySelector<HTMLElement>(".mkt-top-scroll")!;
    const wrap = ui.container.querySelector<HTMLElement>(".mkt-table-wrap")!;
    for (const el of [bar, wrap]) {
      Object.defineProperty(el, "scrollLeft", { configurable: true, get: () => left.get(el) ?? 0, set: (value: number) => void left.set(el, value) });
    }

    // Rapid bar scroll (100 → 180) before wrap's queued echo for 100 fires.
    left.set(bar, 100);
    await fire(bar, new window.Event("scroll"));
    expect(left.get(wrap)).toBe(100);
    left.set(bar, 180);
    await fire(wrap, new window.Event("scroll"));
    expect(left.get(bar)).toBe(180);

    // Symmetrically, rapid wrap scroll (200 → 280) before bar's queued echo for 200 fires.
    left.set(wrap, 200);
    await fire(wrap, new window.Event("scroll"));
    expect(left.get(bar)).toBe(200);
    left.set(wrap, 280);
    await fire(bar, new window.Event("scroll"));
    expect(left.get(wrap)).toBe(280);
    await ui.unmount();

    // When bar transitions from hidden to visible while wrap is already scrolled, bar syncs after layout commits.
    let barPos = 0;
    let wrapPos = 320;
    let observedBar: HTMLElement | null = null;
    const HiddenSync = () =>
      h(
        "div",
        null,
        h(TopScrollbar, { targetRef: wrapRef }),
        h("div", {
          className: "mkt-table-wrap",
          ref: (node: HTMLElement | null) => {
            wrapRef.current = node;
            if (!node) return;
            Object.defineProperty(node, "scrollLeft", { configurable: true, get: () => wrapPos, set: (v: number) => { wrapPos = v; } });
            observedBar = node.parentElement?.querySelector<HTMLElement>(".mkt-top-scroll") ?? null;
            if (observedBar) {
              const b = observedBar;
              Object.defineProperty(b, "scrollLeft", {
                configurable: true,
                get: () => barPos,
                set: (v: number) => {
                  barPos = b.hidden ? 0 : v;
                },
              });
            }
          },
        }, h("table")),
      );
    const synced = await mount(h(HiddenSync));
    expect(observedBar!.hidden).toBe(false);
    expect(barPos).toBe(320);
    await synced.unmount();
  });
});

describe("useTablePrefs", () => {
  test("persists per table as it changes and reads it back on the next mount", async () => {
    window.localStorage.removeItem(TABLE_PREFS_KEY);
    const Probe = ({ tableId }: { tableId: string }) => {
      const { prefs, toggle, resize, reset } = useTablePrefs(tableId);
      return h("button", { className: "probe", onClick: () => (prefs.hidden.length ? reset() : (toggle("dos"), resize("low30", 123))) }, `${prefs.hidden.join(",") || "none"} ${prefs.widths.low30 ?? 0}`);
    };
    const ui = await mount(h(Probe, { tableId: "market" }));
    const button = ui.container.querySelector("button")!;
    expect(button.textContent).toBe("none 0");
    await click(button);
    expect(button.textContent).toBe("dos 123");
    expect(JSON.parse(window.localStorage.getItem(TABLE_PREFS_KEY)!)).toEqual({ market: { hidden: ["dos"], widths: { low30: 123 } } });
    await ui.unmount();
    const again = await mount(h(Probe, { tableId: "market" }));
    expect(again.container.querySelector("button")!.textContent).toBe("dos 123"); // read back from storage
    await click(again.container.querySelector("button")!); // reset
    expect(again.container.querySelector("button")!.textContent).toBe("none 0");
    expect(JSON.parse(window.localStorage.getItem(TABLE_PREFS_KEY)!)).toEqual({ market: { hidden: [], widths: {} } });
    await again.unmount();
    // Another table under the same component reloads its own preferences.
    window.localStorage.setItem(TABLE_PREFS_KEY, JSON.stringify({ "deals:crafts": { hidden: ["mats"], widths: {} } }));
    const other = await mount(h(Probe, { tableId: "market" }));
    await other.render(h(Probe, { tableId: "deals:crafts" }));
    expect(other.container.querySelector("button")!.textContent).toBe("mats 0");
    await other.unmount();
  });
});
