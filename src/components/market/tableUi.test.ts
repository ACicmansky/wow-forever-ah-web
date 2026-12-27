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
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { BuyResellDeal, CatalogItem, CraftDeal, DealsPayload, DisenchantDeal } from "../../types/ah";
import { MARKET_COLUMNS } from "../../lib/market";
import type { Column, ColumnFilter, FilterState } from "../../lib/columnFilters";
import { BUY_RESELL_COLUMNS } from "../../lib/deals";
import { ColumnHeader } from "./ColumnHeader";
import { ColumnFilterPopover, FilterControl } from "./ColumnFilterPopover";
import { FilterChips } from "./FilterChips";
import { HoverTooltip } from "./ItemHoverTooltip";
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
  return { ...ui, onChange, rerender, trigger: ui.container.querySelector("button.mkt-filter-btn")!, get panel() { return ui.container.querySelector("[role=dialog]"); } };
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
    const input = ui.container.querySelector<HTMLInputElement>("input[type=text]")!;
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
    expect(ui.container.querySelector("[role=tooltip]")).toBeNull();
    await click(label);
    expect(onToggle).toHaveBeenCalledTimes(1);
    await ui.render(h(ColumnHeader, { column, sort: { dir: "desc", onToggle } }));
    expect(th.getAttribute("aria-sort")).toBe("descending");
    expect(label.textContent).toContain("↓");
    await ui.render(h(ColumnHeader, { column, sort: { dir: "asc", onToggle } }));
    expect(label.textContent).toContain("↑");
    await mouse(label, "mouseenter", 100, 200);
    const tip = ui.container.querySelector<HTMLElement>("[role=tooltip]")!;
    expect(tip.textContent).toBe(column.hint);
    expect(tip.className).not.toContain("mkt-tooltip-placing"); // measured, then positioned
    expect(tip.style.left).not.toBe("");
    await mouse(label, "mousemove", 110, 210);
    await mouse(label, "mouseleave");
    expect(ui.container.querySelector("[role=tooltip]")).toBeNull();
    // Keyboard focus inside the header shows it too; blur hides it.
    await fire(label, new window.FocusEvent("focusin", { bubbles: true }));
    expect(ui.container.querySelector("[role=tooltip]")).not.toBeNull();
    await fire(label, new window.FocusEvent("focusout", { bubbles: true }));
    expect(ui.container.querySelector("[role=tooltip]")).toBeNull();
    // A column without a sort spec renders a plain label; one without filters has no funnel.
    await ui.render(h(ColumnHeader, { column: { key: "mats", label: "Materials" }, filters: [] }));
    expect(ui.container.querySelector("button.mkt-sort-btn")).toBeNull();
    expect(ui.container.querySelector("button.mkt-filter-btn")).toBeNull();
    await ui.unmount();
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
    expect(ui.container.querySelector("[role=tooltip]")).toBeNull();
    await mouse(cell, "mouseenter", 400, 300);
    const tip = ui.container.querySelector<HTMLElement>("[role=tooltip]")!;
    expect(tip.textContent).toBe("Black Lotus card");
    expect(tip.className).not.toContain("mkt-tooltip-placing");
    expect(tip.style.position).not.toBe("fixed"); // fixed comes from the stylesheet; inline style only places it
    await mouse(cell, "mousemove", 410, 310);
    expect(ui.container.querySelectorAll("[role=tooltip]")).toHaveLength(1);
    await mouse(cell, "mouseleave");
    expect(ui.container.querySelector("[role=tooltip]")).toBeNull();
    await mouse(cell, "mouseenter", 1400, 890);
    expect(ui.container.querySelector("[role=tooltip]")).not.toBeNull();
    await fire(document, new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(ui.container.querySelector("[role=tooltip]")).toBeNull();
    await fire(ui.container.querySelector("a")!, new window.FocusEvent("focusin", { bubbles: true }));
    expect(ui.container.querySelector("[role=tooltip]")).not.toBeNull();
    await fire(window, new window.Event("scroll"));
    expect(ui.container.querySelector("[role=tooltip]")).toBeNull();
    await fire(ui.container.querySelector("a")!, new window.FocusEvent("focusin", { bubbles: true }));
    await fire(ui.container.querySelector("a")!, new window.FocusEvent("focusout", { bubbles: true }));
    expect(ui.container.querySelector("[role=tooltip]")).toBeNull();
    await ui.unmount();
  });

  test("a coarse (touch) pointer never gets a tooltip, so a tap goes straight to the link", async () => {
    coarse();
    const ui = await mount(h(HoverTooltip, { className: "mkt-item-cell", content, children: h("a", { href: "/item/1" }, "Black Lotus") }));
    await mouse(ui.container.querySelector("div")!, "mouseenter", 400, 300);
    await fire(ui.container.querySelector("a")!, new window.FocusEvent("focusin", { bubbles: true }));
    expect(ui.container.querySelector("[role=tooltip]")).toBeNull();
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
