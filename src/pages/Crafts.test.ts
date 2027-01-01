/** @vitest-environment happy-dom */
/**
 * The `/crafts` board under a real DOM with the sample payload: the honest default view, the Leatherworking
 * 250–300 filter, the expandable reagent breakdown, the money bound, the chips, the zero-row states, the URL
 * written back and read again, and the page's own loading / 404 / error notices.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement as h, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { catalogItems } from "../types/ah";
import type { CraftsPayload } from "../types/ah";
import { Router } from "../lib/router";
import { CRAFT_CSV_HEADER, CRAFT_REAGENT_CSV_HEADER } from "../lib/crafts";
import { downloadCsv } from "../lib/export";
import { clearMarketCache } from "../lib/market";
import { TABLE_PREFS_KEY } from "../lib/tablePrefs";
import { Crafts, CraftsBoard } from "./Crafts";

vi.mock("../lib/export", async (original) => ({ ...(await original<typeof import("../lib/export")>()), downloadCsv: vi.fn() }));

const PAYLOAD = JSON.parse(readFileSync(resolve(process.cwd(), "fixtures/crafts.json"), "utf8")) as CraftsPayload;
const CATALOG_JSON = readFileSync(resolve(process.cwd(), "fixtures/catalog.json"), "utf8");
const CATALOG = catalogItems(JSON.parse(CATALOG_JSON));
const BASE = "https://render.worldofwarcraft.com/forever-eu/icons/56";
const NOW = 1797703374 * 1000 + 12 * 60 * 1000; // twelve minutes after the fixture's snapshot
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const settle = () => act(async () => new Promise((done) => setTimeout(done, 15)));

/** Polls until the predicate holds (the page's own fetch → json → state chain is a few ticks long). */
async function waitFor(predicate: () => boolean, ms = 2000) {
  const until = Date.now() + ms;
  while (!predicate() && Date.now() < until) await settle();
  expect(predicate(), "timed out waiting for the page").toBe(true);
}

async function mount(node: ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(node));
  await settle();
  return {
    container,
    $: <T extends Element = HTMLElement>(selector: string) => container.querySelector(selector) as T | null,
    $$: (selector: string) => [...container.querySelectorAll(selector)],
    click: async (el: Element | null) => {
      if (!el) throw new Error("nothing to click");
      await act(async () => el.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true })));
      await settle();
    },
    /** Types into a controlled input the way React hears it (the native value setter + an `input` / `change` event). */
    type: async (input: HTMLInputElement | HTMLSelectElement, value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
        input.dispatchEvent(new window.Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
      });
      await settle();
    },
    key: async (el: Element, key: string) => {
      await act(async () => el.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
      await settle();
    },
    url: () => window.location.pathname + window.location.search,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

/** The board at a `/crafts` URL: the URL wins on mount, and every edit is written straight back. */
async function renderBoard(search = "", payload: CraftsPayload = PAYLOAD) {
  window.history.replaceState(null, "", `/crafts${search}`);
  const ui = await mount(h(Router, null, h(CraftsBoard, { payload, catalog: CATALOG, iconBaseUrl: BASE, now: NOW })));
  const rowEls = () => ui.$$("tbody tr:not(.mkt-craft-detail)");
  const nameOf = (row: Element) => row.querySelector("td .mkt-item-link")!.textContent!;
  return {
    ...ui,
    rows: rowEls,
    names: () => rowEls().map(nameOf),
    row: (name: string) => rowEls().find((row) => nameOf(row) === name)!,
    labels: () => ui.$$("thead th .mkt-sort-btn").map((b) => b.textContent!.replace(/[↑↓]/g, "").trim()),
    header: (label: string) => ui.$$("thead .mkt-sort-btn").find((b) => b.textContent!.replace(/[↑↓]/g, "").trim() === label)!,
    button: (text: string) => ui.$$("button").find((b) => b.textContent!.trim() === text) ?? null,
    chips: () => ui.$$(".mkt-chip").map((c) => c.textContent),
  };
}

const json = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "application/json" } });
const marketFetch = (crafts: () => Response, catalog: () => Response = () => json(CATALOG_JSON)) =>
  vi.fn(async (input: RequestInfo | URL) =>
    String(input).includes("/api/market/crafts") ? crafts() : String(input).includes("/api/market/catalog") ? catalog() : json("{}", 404),
  );

beforeEach(() => {
  process.env.TZ = "UTC"; // fixed clock so the local sell-window labels are deterministic
  window.localStorage.clear();
  clearMarketCache();
  vi.mocked(downloadCsv).mockReset();
});
afterEach(() => {
  delete process.env.TZ;
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

test("the honest default view: five proven, profitable, tradeable crafts by net profit; everything else is counted, not shown", async () => {
  const ui = await renderBoard("");
  expect(ui.names()).toEqual(["Living Leggings", "Devilsaur Gauntlets", "Arcanite Skeleton Key", "Arcanite Bar", "Cured Rugged Hide"]);
  expect(ui.labels()).toEqual(["Craft", "Profession", "Skill", "Mat Cost", "Sale Price", "Net Profit", "Margin", "Demand", "Sold/day", "DoS", "Depth Cap", "Best Sell", "Spec", "Source", "Reagents"]);
  expect(ui.$$("thead button.mkt-filter-btn")).toHaveLength(13); // every column but Demand and Reagents has a funnel
  expect(ui.container.textContent).toContain("Showing 5 of 21 crafts · 16 hidden by the demand / profit / BoP gates");
  expect(ui.container.textContent).toContain("21 recipes");
  expect(ui.container.textContent).toContain("12m old");
  expect(ui.$('section[aria-label="Crafts"]')).not.toBeNull();
  expect(ui.$$(".mkt-top-scroll[role=region]")).toHaveLength(1);
  // No BoP, unverified, or unknown-deposit craft is on screen by default (the controls and the notes do mention them).
  expect(ui.$$("tbody .mkt-craft-unverified")).toHaveLength(0);
  expect(ui.$$("tbody .mkt-craft-bop")).toHaveLength(0);
  expect(ui.$$("tbody .mkt-craft-deposit-unknown")).toHaveLength(0);
  expect(ui.$$("tbody .mkt-craft-expand")).toHaveLength(5);
  expect(ui.$$("tbody tr.mkt-craft-detail")).toHaveLength(0);
  expect(ui.url()).toBe("/crafts"); // the default view needs no parameters
  // The disclosure notes: base vendor price without the reputation discount, profession-scoped sub-crafts, no cooldowns.
  const notes = ui.$(".mkt-craft-notes")!.textContent!;
  for (const part of ["base vendor price", "no reputation discount", "Honored would take 10% off", "own profession", "cooldown recipes never count", "5% AH cut", "8-hour deposit"]) expect(notes, part).toContain(part);
  // The demand bar marks the honest default; both toggles read the same way.
  expect(ui.$('.mkt-seg-btn[aria-pressed="true"]')!.textContent).toBe("Med+");
  expect(ui.$$("input[type=checkbox]").map((c) => (c as HTMLInputElement).checked)).toEqual([true, false]);
  await ui.unmount();
});

test("a row: skill coloured at the crafter's skill, money, margin, demand, sales, depth, the sell window, the source badge, and the inline reagents with their tags", async () => {
  const ui = await renderBoard("?prof=Leatherworking&skill_min=250&skill_max=300");
  expect(ui.names()).toEqual(["Living Leggings", "Devilsaur Gauntlets", "Cured Rugged Hide"]);
  const devilsaur = ui.row("Devilsaur Gauntlets");
  const cells = [...devilsaur.querySelectorAll("td")].map((td) => td.textContent);
  expect(cells[0]).toContain("Devilsaur Gauntlets");
  expect(cells[1]).toBe("Leatherworking");
  expect(cells[2]).toBe("290");
  expect(devilsaur.querySelectorAll("td")[2]!.querySelector(".mkt-skill-orange")).not.toBeNull(); // orange at 300
  expect(ui.row("Living Leggings").querySelectorAll("td")[2]!.querySelector(".mkt-skill-yellow")).not.toBeNull(); // 275 is yellow at 300
  expect(cells[3]).toBe("15g 33s 28c"); // 153328c of reagents
  expect(cells[4]).toBe("42g 50s"); // 425000c
  expect(cells[5]).toBe("24g 80s 82c"); // net of the 5% cut and the 23s 40c deposit
  expect(cells[6]).toBe("+161.8%");
  expect(cells[7]).toBe("HIGH");
  expect(cells[8]).toBe("6.20");
  expect(cells[9]).toBe("2.3d");
  expect(cells[10]).toBe("24"); // 96 Ironweb Spider Silk ÷ 4
  expect(cells[11]).toContain("19:00"); // UTC here
  expect(cells[11]).toContain("+8%");
  expect(cells[12]).toBe("—"); // no specialization
  expect(cells[13]).toBe("Drop");
  const reagents = devilsaur.querySelector(".mkt-craft-reagents")!;
  for (const part of ["Rugged Leather", "Cured Rugged Hide", "Ironweb Spider Silk", "+1 more"]) expect(reagents.textContent, part).toContain(part); // Rugged Thread is the fourth
  expect(reagents.querySelectorAll(".mkt-deals-subcraft")).toHaveLength(1); // Cured Rugged Hide is cheaper to craft
  expect(reagents.querySelectorAll(".mkt-deals-vendor")).toHaveLength(0); // the vendor-bought thread is the one left out
  expect(devilsaur.querySelector('a[href="/item/15063"]')).not.toBeNull();
  expect(devilsaur.querySelector('a[href="/item/8170"]')).not.toBeNull();
  expect(devilsaur.querySelector(`img[src="${BASE}/134927.jpg"]`)).not.toBeNull();
  expect(devilsaur.querySelector('img[loading="lazy"]')).not.toBeNull();
  // A recipe with a specialization shows it in its own column.
  expect(ui.row("Living Leggings").querySelectorAll("td")[12]!.textContent).toBe("Elemental Leatherworking");
  // The top-level controls reflect the URL, and the shared filters are chipped.
  expect((ui.$('select[aria-label="Profession"]') as HTMLSelectElement).value).toBe("Leatherworking");
  expect((ui.$("#craft-skill-min") as HTMLInputElement).value).toBe("250");
  expect((ui.$("#craft-skill-max") as HTMLInputElement).value).toBe("300");
  expect(ui.chips()).toEqual(["Profession:Leatherworking×", "Skill:250 – 300×"]);
  expect(ui.url()).toBe("/crafts?prof=Leatherworking&skill_min=250&skill_max=300");
  await ui.unmount();
});

test("the chevron expands the full reagent breakdown under the row (the tooltip's card), and folds it back", async () => {
  const ui = await renderBoard("");
  expect(ui.$(".mkt-craft-detail")).toBeNull();
  const toggle = ui.row("Living Leggings").querySelector<HTMLButtonElement>(".mkt-craft-expand")!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.getAttribute("aria-controls")).toMatch(/^craft-detail-/);
  await ui.click(toggle);
  const detail = ui.$("tr.mkt-craft-detail")!;
  expect(detail.id).toBe(toggle.getAttribute("aria-controls"));
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const text = detail.textContent!;
  for (const part of ["Recipe", "Leatherworking", "Req 275", "Yellow 300", "Green 325", "Gray 350", "Elemental Leatherworking", "iLvl 56", "Drop", "Economics", "Mat Cost", "129g 02s 88c", "Sale", "175g 00s", "AH Cut (5%)", "8g 75s", "Deposit", "27s 28c", "Net Profit", "36g 94s 84c", "Margin", "+28.6%", "Depth Cap", "63 crafts", "Reagents", "#8170 · 20 ×", "#7078 · 6 ×", "#15407 · 4 ×", "#14341 · 2 ×", "Liquidity", "HIGH", "3.40", "2.6d", "20:00"]) {
    expect(text, part).toContain(part);
  }
  expect(detail.querySelectorAll(".mkt-badge.mkt-deals-subcraft")).toHaveLength(1);
  expect(detail.querySelectorAll(".mkt-badge.mkt-deals-vendor")).toHaveLength(1);
  expect(detail.querySelectorAll(".mkt-badge.mkt-deals-med")).toHaveLength(2); // Rugged Leather and Essence of Water off the AH
  expect(detail.querySelector(".mkt-craft-deposit-unknown")).toBeNull(); // a known deposit
  // Two rows can be open at once; each folds independently, and the craft rows themselves never change.
  await ui.click(ui.row("Cured Rugged Hide").querySelector(".mkt-craft-expand")!);
  expect(ui.$$("tr.mkt-craft-detail")).toHaveLength(2);
  await ui.click(toggle);
  expect(ui.$$("tr.mkt-craft-detail")).toHaveLength(1);
  expect(ui.names()).toHaveLength(5);
  await ui.unmount();
});

test("hovering a row shows the wide breakdown card; expanding the row switches the duplicate card off, folding brings it back", async () => {
  const ui = await renderBoard("");
  const cell = ui.row("Living Leggings").querySelector(".mkt-item-cell")!;
  const enter = () => act(async () => cell.dispatchEvent(new window.MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body })));
  const leave = () => act(async () => cell.dispatchEvent(new window.MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body })));
  const card = () => document.querySelector('[role="tooltip"]');
  await enter();
  await settle();
  expect(card()).not.toBeNull(); // portaled to the body, never inside the table
  expect(card()!.classList.contains("mkt-tooltip-wide")).toBe(true);
  expect(card()!.textContent).toContain("AH Cut (5%)");
  expect(card()!.querySelectorAll(".mkt-tip-reagent")).toHaveLength(4);
  // The chevron sits inside the hovered cell: expanding the row puts the same facts inline, so the card goes.
  await ui.click(ui.row("Living Leggings").querySelector(".mkt-craft-expand")!);
  expect(ui.$("tr.mkt-craft-detail")).not.toBeNull();
  expect(card()).toBeNull();
  // Fold it and move the mouse: the card is back.
  await ui.click(ui.row("Living Leggings").querySelector(".mkt-craft-expand")!);
  expect(ui.$("tr.mkt-craft-detail")).toBeNull();
  await leave();
  await enter();
  await settle();
  expect(card()).not.toBeNull();
  await leave();
  await settle();
  expect(card()).toBeNull();
  await ui.unmount();
});

test("a break-even, an unverified custom item with an unknown deposit, and a BoP loss appear only when the gates open", async () => {
  const ui = await renderBoard("?demand=all&profit=0&bop=1");
  expect(ui.names()).toEqual(["Living Leggings", "Devilsaur Gauntlets", "Item #9375", "Arcanite Skeleton Key", "Arcanite Bar", "Cured Rugged Hide", "Rugged Leather", "Charger's Belt", "Tough Jerky", "Item #0", "Item #15993", "Item #14529", "Item #14047", "Item #12400", "Item #12401", "Item #12402", "Item #12403", "Item #12404", "Item #16000", "Item #16001", "Item #15064"]);
  const custom = ui.row("Item #9375");
  expect(custom.querySelector(".mkt-craft-unverified")!.textContent).toBe("Unverified");
  expect(custom.querySelector(".mkt-craft-deposit-unknown")!.textContent).toBe("Deposit ?");
  expect(custom.querySelectorAll("td")[5]!.textContent).toBe("24g 24s 18c"); // the unknown deposit is not deducted
  const belt = ui.row("Charger's Belt");
  expect(belt.querySelector(".mkt-craft-bop")!.textContent).toBe("BoP");
  expect(belt.querySelectorAll("td")[5]!.textContent).toBe("-48s 67c");
  expect(belt.querySelectorAll("td")[5]!.querySelector(".mkt-craft-loss")).not.toBeNull();
  expect(belt.querySelectorAll("td")[7]!.textContent).toBe("LOW");
  const jerky = ui.row("Tough Jerky");
  expect([...jerky.querySelectorAll("td")].slice(3, 12).map((td) => td.textContent)).toEqual(Array(9).fill("—")); // unsolved: every figure unknown
  expect(jerky.querySelector(".mkt-craft-deposit-unknown")).toBeNull(); // …but not "deposit unknown": nothing priced at all
  expect(jerky.querySelector(".mkt-craft-reagents")!.textContent).toContain("Item #4316"); // a reagent the catalog does not carry
  expect(ui.row("Rugged Leather").querySelectorAll("td")[5]!.textContent).toBe("0c"); // break-even, no loss colour
  expect(ui.row("Rugged Leather").querySelectorAll("td")[5]!.querySelector(".mkt-craft-loss")).toBeNull();
  const enchant = ui.row("Item #0");
  expect(enchant.querySelector('a[href="/item/0"]')).toBeNull();
  expect(enchant.querySelector("span.mkt-item-link")!.textContent).toBe("Item #0");
  expect(ui.container.textContent).toContain("Showing 21 of 21 crafts");
  expect(ui.container.textContent).not.toContain("hidden by the demand");
  const jerkyToggle = jerky.querySelector<HTMLButtonElement>(".mkt-craft-expand")!;
  await ui.click(jerkyToggle);
  const jerkyDetail = ui.$(`#${jerkyToggle.getAttribute("aria-controls")!}`)!;
  expect([...jerkyDetail.querySelectorAll(".mkt-tip-section")[1]!.querySelectorAll(".mkt-tip-v")].map((v) => v.textContent)).toEqual(Array(7).fill("—"));
  expect(jerkyDetail.querySelector(".mkt-craft-deposit-unknown")).toBeNull();
  expect(jerkyDetail.textContent).not.toContain("no AH price");
  expect(jerkyDetail.querySelector('[title*="No reagent is bought off the AH"]')).toBeNull();
  const customToggle = custom.querySelector<HTMLButtonElement>(".mkt-craft-expand")!;
  await ui.click(customToggle);
  const customDetail = ui.$(`#${customToggle.getAttribute("aria-controls")!}`)!;
  expect(customDetail.querySelector(".mkt-craft-deposit-unknown")!.textContent).toBe("unknown — not deducted");
  await ui.unmount();
});

test("the controls write the URL: demand bar, profession, skill interval, specialization, source, toggles, sort, search", async () => {
  const ui = await renderBoard("");
  await ui.click(ui.button("All (incl. illiquid)"));
  expect(ui.url()).toBe("/crafts?demand=all");
  expect(ui.names()).toHaveLength(6);
  await ui.click(ui.button("High"));
  expect(ui.url()).toBe("/crafts?demand=high");
  await ui.type(ui.$<HTMLSelectElement>('select[aria-label="Profession"]')!, "Leatherworking");
  expect(ui.url()).toBe("/crafts?prof=Leatherworking&demand=high");
  await ui.type(ui.$<HTMLInputElement>("#craft-skill-min")!, "275");
  await ui.type(ui.$<HTMLInputElement>("#craft-skill-max")!, "300");
  expect(ui.url()).toBe("/crafts?prof=Leatherworking&skill_min=275&skill_max=300&demand=high");
  expect(ui.names()).toEqual(["Living Leggings", "Devilsaur Gauntlets"]);
  await ui.type(ui.$<HTMLSelectElement>('select[aria-label="Specialization"]')!, "Elemental Leatherworking");
  expect(ui.names()).toEqual(["Living Leggings"]);
  expect(ui.url()).toBe("/crafts?prof=Leatherworking&skill_min=275&skill_max=300&demand=high&spec=Elemental+Leatherworking");
  await ui.type(ui.$<HTMLSelectElement>('select[aria-label="Pattern source"]')!, "drop");
  expect(ui.url()).toContain("&src=drop");
  await ui.click(ui.$$("input[type=checkbox]")[0]!); // Profitable only off
  expect(ui.url()).toContain("&profit=0");
  await ui.click(ui.$$("input[type=checkbox]")[1]!); // Show BoP on
  expect(ui.url()).toContain("&bop=1");
  // The Craft header sorts A→Z, then Z→A; `dir` is left out when it is the column's own first-click direction.
  await ui.click(ui.header("Craft"));
  expect(ui.url()).toContain("&sort=name");
  expect(ui.header("Craft").textContent).toContain("↑");
  await ui.click(ui.header("Craft"));
  expect(ui.url()).toContain("&sort=name&dir=desc");
  expect(ui.header("Craft").getAttribute("aria-sort")).toBeNull(); // the button, not the cell, carries the arrow
  expect(ui.$('th[aria-sort="descending"] .mkt-sort-btn')!.textContent).toContain("Craft");
  // The search box matches an output name, an item ID, or a reagent name.
  await ui.type(ui.$('input[name="q"]')!, "essence");
  expect(ui.url()).toMatch(/^\/crafts\?q=essence&/);
  expect(ui.names()).toEqual(["Living Leggings"]); // Essence of Water is a reagent
  await ui.click(ui.button("Reset filters"));
  expect(ui.names()).toEqual(["Living Leggings", "Devilsaur Gauntlets", "Cured Rugged Hide", "Arcanite Skeleton Key", "Arcanite Bar"]); // Z→A: the sort stayed
  expect(ui.url()).toBe("/crafts?sort=name&dir=desc");
  await ui.unmount();
});

test("the Specialization dropdown and Spec header funnel are scoped to the picked profession — all of them with every profession shown, none for a profession without — and a spec the new profession lacks is cleared on either control", async () => {
  const options = (ui: Awaited<ReturnType<typeof renderBoard>>) => [...ui.$$('select[aria-label="Specialization"] option')].map((o) => o.textContent);
  const specFunnelOptions = async (ui: Awaited<ReturnType<typeof renderBoard>>) => {
    await ui.click(ui.$('button[aria-label="Filter Spec"]')!);
    const labels = [...document.querySelectorAll<HTMLInputElement>('[role=dialog] input[name="filter-spec"]')].map((box) => box.parentElement!.textContent);
    await ui.click(ui.$('button[aria-label="Filter Spec"]')!);
    return labels;
  };
  // Every profession shown: every specialization is a meaningful filter in both the dropdown and the Spec header funnel.
  const all = await renderBoard("");
  expect(options(all)).toEqual(["Any specialization", "Elemental Leatherworking", "Tribal Leatherworking", "Dragonscale Leatherworking", "Armorsmith", "Weaponsmith", "Master Axesmith", "Master Swordsmith", "Master Hammersmith", "Goblin Engineer", "Gnomish Engineer"]);
  expect(await specFunnelOptions(all)).toEqual(["Elemental Leatherworking", "Tribal Leatherworking", "Dragonscale Leatherworking", "Armorsmith", "Weaponsmith", "Master Axesmith", "Master Swordsmith", "Master Hammersmith", "Goblin Engineer", "Gnomish Engineer"]);
  // Alchemy has none: no dropdown and no Spec header funnel, and a `?spec=` beside it is dropped and the URL rewritten.
  await all.type(all.$<HTMLSelectElement>('select[aria-label="Profession"]')!, "Alchemy");
  expect(all.$('select[aria-label="Specialization"]')).toBeNull();
  expect(all.$('button[aria-label="Filter Spec"]')).toBeNull();
  expect(all.$$("thead button.mkt-filter-btn")).toHaveLength(12);
  expect(all.url()).toBe("/crafts?prof=Alchemy");
  await all.unmount();
  const stale = await renderBoard("?prof=Alchemy&spec=Elemental+Leatherworking");
  expect(stale.url()).toBe("/crafts?prof=Alchemy");
  expect(stale.$('select[aria-label="Specialization"]')).toBeNull();
  expect(stale.$('button[aria-label="Filter Spec"]')).toBeNull();
  await stale.unmount();

  // Blacksmithing: its five in both controls, nothing of the other professions'; Leatherworking's own three.
  const bs = await renderBoard("?prof=Blacksmithing");
  expect(options(bs)).toEqual(["Any specialization", "Armorsmith", "Weaponsmith", "Master Axesmith", "Master Swordsmith", "Master Hammersmith"]);
  expect(await specFunnelOptions(bs)).toEqual(["Armorsmith", "Weaponsmith", "Master Axesmith", "Master Swordsmith", "Master Hammersmith"]);
  await bs.click(bs.$('button[aria-label="Filter Spec"]')!);
  const bsBoxes = [...document.querySelectorAll<HTMLInputElement>('[role=dialog] input[name="filter-spec"]')];
  await bs.click(bsBoxes[4]!); // Master Hammersmith via the column funnel
  expect(bs.url()).toBe("/crafts?prof=Blacksmithing&spec=Master+Hammersmith");
  expect(bs.$<HTMLSelectElement>('select[aria-label="Specialization"]')!.value).toBe("Master Hammersmith");
  expect(bs.chips()).toEqual(["Profession:Blacksmithing×", "Specialization:Master Hammersmith×"]);
  await bs.click(bs.$('button[aria-label="Filter Spec"]')!); // close popover
  // Leatherworking does not have it: the select clears the spec with the profession and scopes the Spec funnel.
  await bs.type(bs.$<HTMLSelectElement>('select[aria-label="Profession"]')!, "Leatherworking");
  expect(options(bs)).toEqual(["Any specialization", "Elemental Leatherworking", "Tribal Leatherworking", "Dragonscale Leatherworking"]);
  expect(await specFunnelOptions(bs)).toEqual(["Elemental Leatherworking", "Tribal Leatherworking", "Dragonscale Leatherworking"]);
  expect(bs.$<HTMLSelectElement>('select[aria-label="Specialization"]')!.value).toBe("");
  expect(bs.url()).toBe("/crafts?prof=Leatherworking");
  // A Leatherworking spec filters Leatherworking; switching back to every profession keeps it, since it still narrows.
  await bs.type(bs.$<HTMLSelectElement>('select[aria-label="Specialization"]')!, "Elemental Leatherworking");
  expect(bs.names()).toEqual(["Living Leggings"]);
  await bs.type(bs.$<HTMLSelectElement>('select[aria-label="Profession"]')!, "");
  expect(options(bs)).toHaveLength(11);
  expect(await specFunnelOptions(bs)).toHaveLength(10);
  expect(bs.url()).toBe("/crafts?spec=Elemental+Leatherworking");
  expect(bs.names()).toEqual(["Living Leggings"]);
  // The header funnel writes the same filter: Blacksmithing has no Elemental Leatherworking, so the spec goes there too.
  await bs.click(bs.$('button[aria-label="Filter Profession"]')!);
  const boxes = [...document.querySelectorAll<HTMLInputElement>('[role=dialog] input[name="filter-profession"]')];
  expect(boxes.map((box) => box.parentElement!.textContent)).toEqual(["Alchemy", "Blacksmithing", "Cooking", "Enchanting", "Engineering", "First Aid", "Leatherworking", "Tailoring"]);
  await bs.click(boxes[1]!);
  expect(bs.url()).toBe("/crafts?prof=Blacksmithing");
  expect(options(bs)).toEqual(["Any specialization", "Armorsmith", "Weaponsmith", "Master Axesmith", "Master Swordsmith", "Master Hammersmith"]);
  expect(bs.$<HTMLSelectElement>('select[aria-label="Specialization"]')!.value).toBe("");
  await bs.click(bs.$('button[aria-label="Filter Profession"]')!); // close popover
  expect(await specFunnelOptions(bs)).toEqual(["Armorsmith", "Weaponsmith", "Master Axesmith", "Master Swordsmith", "Master Hammersmith"]);
  await bs.unmount();
});

test("Min profit is WoW money: `20g` narrows to the big crafts, reopens as `20g 00s`, chips like a column filter, and junk gets an inline error", async () => {
  const ui = await renderBoard("");
  const input = ui.$("#craft-profit-min") as HTMLInputElement;
  await ui.type(input, "20g");
  await ui.key(input, "Enter");
  expect(ui.url()).toBe("/crafts?profit_min=200000");
  expect(input.value).toBe("20g 00s");
  expect(ui.names()).toEqual(["Living Leggings", "Devilsaur Gauntlets"]);
  expect(ui.chips()).toEqual(["Net Profit:≥ 20g 00s×"]);
  expect(ui.$$("thead .mkt-filter-on")).toHaveLength(1); // the Net Profit funnel lights up
  await ui.type(input, "abc");
  await ui.key(input, "Enter");
  expect(ui.$(".mkt-pop-error")!.textContent).toContain("Enter WoW money");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(ui.url()).toBe("/crafts?profit_min=200000"); // unchanged
  // Removing the chip externally resets both the input text and the stale validation error.
  await ui.click(ui.$(".mkt-chip-x")!);
  expect(ui.url()).toBe("/crafts");
  expect(input.value).toBe("");
  expect(ui.$(".mkt-pop-error")).toBeNull();
  expect(input.getAttribute("aria-invalid")).toBeNull();
  expect(ui.names()).toHaveLength(5);
  await ui.type(input, "1g");
  await ui.key(input, "Enter");
  expect(ui.names()).toEqual(["Living Leggings", "Devilsaur Gauntlets", "Arcanite Skeleton Key"]);
  await ui.type(input, "");
  await ui.key(input, "Enter");
  expect(ui.url()).toBe("/crafts");
  expect(input.value).toBe("");
  await ui.unmount();
});

test("Clear all clears the active search chip alongside column chips; rapid search edits do not revert", async () => {
  const ui = await renderBoard("?prof=Leatherworking");
  const search = ui.$<HTMLInputElement>('input[name="q"]')!;
  const origReplace = window.history.replaceState.bind(window.history);
  let injected = false;
  const replaceSpy = vi.spyOn(window.history, "replaceState").mockImplementation((data, unused, url) => {
    origReplace(data, unused, url);
    if (!injected && String(url) === "?q=d&prof=Leatherworking") {
      injected = true;
      queueMicrotask(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "de");
        search.dispatchEvent(new window.Event("input", { bubbles: true }));
      });
    }
  });
  try {
    await ui.type(search, "d");
    expect(injected).toBe(true);
    expect(search.value).toBe("de");
    expect(ui.url()).toBe("/crafts?q=de&prof=Leatherworking");
    expect(ui.chips()).toEqual(["Craft:de×", "Profession:Leatherworking×"]);
    await ui.click(ui.$(".mkt-chip-clear")!);
    expect(search.value).toBe("");
    expect(ui.chips()).toEqual([]);
    expect(ui.url()).toBe("/crafts");
  } finally {
    replaceSpy.mockRestore();
    await ui.unmount();
  }
});

test("skill popover rejects negative bounds; unknown bands on a learnable skill-0 recipe, non-item reagents, and real -1c / -0.1% losses render honestly", async () => {
  const recipe: CraftsPayload["recipes"][number] = [99999, 15063, 1, 6, 0, -1, -1, -1, 0, 3, 58, [[0, 1]], -1, -1, -1, 1];
  const ev: CraftsPayload["eval"][number] = [99999, 2, 2, 0, -1, -1, 2, 10, 10, 19, 50, 10, [[0, 2, 0]]];
  const bandedZero: CraftsPayload["recipes"][number] = [99998, 15060, 1, 6, 0, 25, 50, 75, 0, 2, 56, [[8170, 1]], -1, 2, -1, 1];
  const solvedNoSale: CraftsPayload["recipes"][number] = [99997, 15407, 1, 6, 250, 275, 300, 325, 4, 1, 50, [[14341, 1]], -1, 8, -1, 1];
  const solvedNoSaleEval: CraftsPayload["eval"][number] = [99997, 5000, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, [[0, 5000, 1]]];
  const customPayload: CraftsPayload = { ...PAYLOAD, recipes: [recipe, bandedZero, solvedNoSale], eval: [ev, PAYLOAD.eval[9]!, solvedNoSaleEval] };
  const ui = await renderBoard("?demand=all&profit=0&skill_max=300", customPayload);
  const row = ui.row("Devilsaur Gauntlets");
  const cells = [...row.querySelectorAll("td")];
  expect(cells[2]!.textContent).toBe("0");
  expect(cells[2]!.querySelector(".mkt-skill-unlearned")).toBeNull();
  expect(cells[5]!.textContent).toBe("-1c");
  expect(cells[5]!.querySelector(".mkt-craft-loss")).not.toBeNull();
  expect(cells[6]!.textContent).toBe("-0.1%");
  expect(cells[13]!.textContent).toBe("—");
  expect(row.querySelector(".mkt-craft-reagents a")).toBeNull();
  expect(row.querySelector(".mkt-craft-reagents")!.textContent).toContain("Item #0");
  await ui.click(row.querySelector(".mkt-craft-expand")!);
  const detail = ui.$("#craft-detail-0")!;
  expect(detail.querySelector(".mkt-skill-bands")!.textContent).toBe("Req 0");
  expect(detail.textContent).toContain("-1c");
  expect(detail.textContent).toContain("-0.1%");
  await ui.click(ui.row("Living Leggings").querySelector(".mkt-craft-expand")!);
  expect(ui.$("#craft-detail-1")!.querySelector(".mkt-skill-bands")!.textContent).toBe("Req 0 · Yellow 25 · Green 50 · Gray 75 · gray at 300");
  await ui.click(ui.row("Cured Rugged Hide").querySelector(".mkt-craft-expand")!);
  const noSaleDetail = ui.$("#craft-detail-2")!;
  expect(noSaleDetail.textContent).toContain("— no AH price");
  expect(noSaleDetail.querySelector(".mkt-craft-deposit-unknown")).toBeNull();
  expect(noSaleDetail.querySelector('[title="No reagent is bought off the AH, so supply caps nothing"]')).not.toBeNull();
  await ui.click(ui.$('button[aria-label="Filter Skill"]')!);
  const [minSkill] = [...document.querySelectorAll<HTMLInputElement>("[role=dialog] input")];
  await ui.type(minSkill!, "-5");
  expect(document.querySelector("[role=dialog]")!.textContent).toContain("Enter 0 or above.");
  expect(document.querySelector<HTMLButtonElement>(".mkt-popover-apply")!.disabled).toBe(true);
  await ui.unmount();
});

test("zero rows keep the headers mounted and explain themselves; an item focus names what it crafts and uses, with a removable chip", async () => {
  const ui = await renderBoard("?prof=Tailoring");
  expect(ui.$$("thead th")).toHaveLength(15);
  expect(ui.$$("thead button.mkt-filter-btn")).toHaveLength(12); // Tailoring has no specializations, so Spec has no funnel
  expect(ui.$('button[aria-label="Filter Spec"]')).toBeNull();
  expect(ui.$$("tbody tr")).toHaveLength(1);
  expect(ui.$("tbody")!.textContent).toContain("No crafts match your current search and filters.");
  expect(ui.$("tbody")!.textContent).toContain("1 recipe is hidden by the demand / profit / BoP gates."); // its one recipe cannot price, so it is never profitable
  await ui.click(ui.button("Reset filters"));
  expect(ui.names()).toHaveLength(5);
  expect(ui.url()).toBe("/crafts");
  await ui.unmount();

  const belt = await renderBoard("?item=15472");
  expect(belt.chips()).toEqual(["Item:Charger's Belt×"]);
  expect(belt.container.textContent).toContain("1 crafts it, 0 use it as a reagent");
  expect(belt.$("tbody")!.textContent).toContain("No craft of Charger's Belt passes the current filters — 1 crafts it, 0 use it.");
  expect(belt.$("tbody")!.textContent).toContain("1 recipe is hidden by the demand / profit / BoP gates.");
  await belt.click(belt.button("Show illiquid & unprofitable"));
  expect(belt.names()).toEqual(["Charger's Belt"]);
  expect(belt.rows()[0]!.querySelector(".mkt-craft-bop")).not.toBeNull();
  expect(belt.url()).toBe("/crafts?demand=all&profit=0&bop=1&item=15472");
  await belt.click(belt.$(".mkt-chip-x")!);
  expect(belt.names()).toHaveLength(21); // every recipe, the item focus gone
  expect(belt.url()).toBe("/crafts?demand=all&profit=0&bop=1");
  await belt.unmount();

  const hide = await renderBoard("?item=15407");
  expect(hide.container.textContent).toContain("1 crafts it, 3 use it as a reagent");
  expect(hide.names()).toEqual(["Living Leggings", "Devilsaur Gauntlets", "Cured Rugged Hide"]);
  await hide.unmount();
});

test("a URL with junk falls back and is rewritten to the canonical form; a Back navigation from outside re-reads the URL", async () => {
  const ui = await renderBoard("?prof=Necromancy&demand=ALL&skill_min=1.5&item=abc&profit_min=5g&sort=name");
  expect(ui.names()).toEqual(["Arcanite Bar", "Arcanite Skeleton Key", "Cured Rugged Hide", "Devilsaur Gauntlets", "Living Leggings"]);
  expect(ui.url()).toBe("/crafts?sort=name");
  // An external navigation while mounted (history Back to the item focus) is taken from the URL, not the state.
  window.history.replaceState(null, "", "/crafts?item=15407");
  window.dispatchEvent(new window.PopStateEvent("popstate"));
  await waitFor(() => ui.names().length === 3);
  expect(ui.names()).toEqual(["Living Leggings", "Devilsaur Gauntlets", "Cured Rugged Hide"]);
  expect(ui.chips()).toEqual(["Item:Cured Rugged Hide×"]);
  expect(ui.url()).toBe("/crafts?item=15407");
  await ui.unmount();
  const fresh = await renderBoard("");
  expect(fresh.names()).toHaveLength(5);
  expect(fresh.url()).toBe("/crafts");
  await fresh.unmount();
});

test("hidden columns and a stored width persist under the `crafts` table id, and a hidden column keeps filtering", async () => {
  window.localStorage.setItem(TABLE_PREFS_KEY, JSON.stringify({ crafts: { hidden: ["spec", "source", "reagents"], widths: { name: 220 } } }));
  const ui = await renderBoard("?src=drop");
  expect(ui.labels()).toEqual(["Craft", "Profession", "Skill", "Mat Cost", "Sale Price", "Net Profit", "Margin", "Demand", "Sold/day", "DoS", "Depth Cap", "Best Sell"]);
  expect(ui.$("button.mkt-columns-btn")!.textContent).toBe("Columns (11/14)");
  expect(ui.chips()).toEqual(["Pattern source:Drop×"]); // the hidden Source column still filters
  expect(ui.names()).toEqual(["Living Leggings", "Devilsaur Gauntlets"]);
  expect(ui.$("thead .mkt-resize")!.getAttribute("aria-valuenow")).toBe("220");
  expect(ui.rows()[0]!.querySelector("td .mkt-col-box")!.getAttribute("style")).toBe("width: 220px;");
  await ui.unmount();
});

test("the page: loading, a 404 before the first export, any other failure, and a missing catalog degrades to Item #ids", async () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {}))); // never resolves
  const loading = await mount(h(Router, null, h(Crafts)));
  expect(loading.container.textContent).toContain("Loading crafts…");
  await loading.unmount();

  vi.stubGlobal("fetch", marketFetch(() => json('{"error":"not_found","key":"crafts"}', 404)));
  clearMarketCache(); // the never-resolving promise above is still cached
  const missing = await mount(h(Router, null, h(Crafts)));
  await waitFor(() => missing.container.textContent!.includes("Crafts snapshot not yet published"));
  expect(missing.container.textContent).toContain("Crafts snapshot not yet published");
  expect(missing.$("[role=status]")).not.toBeNull();
  expect(missing.$("[role=alert]")).toBeNull();
  expect([...missing.$$("button")].some((b) => b.textContent === "Retry")).toBe(true);
  await missing.unmount();

  vi.stubGlobal("fetch", marketFetch(() => new Response("boom", { status: 500 })));
  clearMarketCache();
  const broken = await mount(h(Router, null, h(Crafts)));
  await waitFor(() => broken.container.textContent!.includes("Could not load crafts"));
  expect(broken.container.textContent).toContain("Could not load crafts");
  expect(broken.container.textContent).toContain("API 500");
  expect(broken.$("[role=alert]")).not.toBeNull();
  await broken.unmount();

  vi.stubGlobal("fetch", marketFetch(() => json(JSON.stringify(PAYLOAD)), () => json("{}", 404)));
  clearMarketCache();
  window.history.replaceState(null, "", "/crafts"); // the default view, not whatever URL the previous test left
  const noCatalog = await mount(h(Router, null, h(Crafts)));
  await waitFor(() => noCatalog.$$(".mkt-item-link").length > 0);
  expect([...noCatalog.$$(".mkt-item-link")].map((a) => a.textContent)).toEqual(["Item #15060", "Item #15063", "Item #15872", "Item #12361", "Item #15407"]);
  expect(noCatalog.container.textContent).not.toContain("Could not load"); // a missing catalog is not an error: the board renders
  await noCatalog.unmount();
});

test("Download CSV carries the filtered rows; an expanded row carries its own shopping list (copy, Auctionator searches, CSV); Plan leveling names the profession", async () => {
  const ui = await renderBoard("");
  const button = ui.$<HTMLButtonElement>(".mkt-toolbar-actions button")!;
  expect(button.textContent).toBe("Download CSV (5)");
  await ui.click(button);
  expect(downloadCsv).toHaveBeenCalledTimes(1);
  const [filename, header, rows] = vi.mocked(downloadCsv).mock.calls[0]!;
  expect(filename).toBe("crafts-all.csv");
  expect(header).toEqual(CRAFT_CSV_HEADER);
  expect(rows!.map((row) => [row[1], row[2], row[16]])).toEqual([
    [15060, "Living Leggings", 369484],
    [15063, "Devilsaur Gauntlets", 248082],
    [15872, "Arcanite Skeleton Key", 12842],
    [12361, "Arcanite Bar", 6430],
    [15407, "Cured Rugged Hide", 875],
  ]);
  expect(rows![0]).toHaveLength(25);

  // The export row sits inside the expanded card, above the breakdown, and names its craft.
  await ui.click(ui.row("Devilsaur Gauntlets").querySelector(".mkt-craft-expand")!);
  const detail = ui.$("tr.mkt-craft-detail")!;
  const bar = detail.querySelector(".mkt-tip-export")!;
  expect(bar.getAttribute("aria-label")).toBe("Shopping list for Devilsaur Gauntlets");
  expect(bar.querySelector(".mkt-tip-export-label")!.textContent).toBe("Shopping list");
  expect([...bar.querySelectorAll("button")].map((b) => b.textContent!.trim())).toEqual(["Copy list", "Copy Auctionator searches", "Download (CSV)"]);
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  await ui.click(ui.button("Copy list"));
  expect(writeText).toHaveBeenLastCalledWith(
    "Devilsaur Gauntlets — Leatherworking · 15g 33s 28c of reagents a craft\n40 × Rugged Leather — AH\n4 × Cured Rugged Hide — Self-craft\n4 × Ironweb Spider Silk — AH\n1 × Rugged Thread — Vendor",
  );
  expect(ui.button("Copied ✓")).not.toBeNull();
  await ui.click(ui.button("Copy Auctionator searches"));
  expect(writeText).toHaveBeenLastCalledWith('"Rugged Leather"\n"Ironweb Spider Silk"');
  await ui.click(ui.button("Download (CSV)"));
  expect(vi.mocked(downloadCsv).mock.calls[1]!.slice(0, 2)).toEqual(["craft-15063.csv", CRAFT_REAGENT_CSV_HEADER]);
  expect(vi.mocked(downloadCsv).mock.calls[1]![2]).toEqual([
    [8170, "Rugged Leather", 40, 2, 80, "AH"],
    [15407, "Cured Rugged Hide", 4, 5062, 20248, "Self-craft"],
    [14227, "Ironweb Spider Silk", 4, 32000, 128000, "AH"],
    [14341, "Rugged Thread", 1, 5000, 5000, "Vendor"],
  ]);
  // Two cards open at once: each carries its own export row.
  await ui.click(ui.row("Cured Rugged Hide").querySelector(".mkt-craft-expand")!);
  expect(ui.$$("tr.mkt-craft-detail")).toHaveLength(2);
  expect([...ui.$$("tr.mkt-craft-detail")[1]!.querySelectorAll(".mkt-tip-export button")].map((b) => b.textContent!.trim())).toEqual(["Copy list", "Copy Auctionator searches", "Download (CSV)"]);

  // With no profession picked the link opens the planner's default plan (the bare URL); a picked one is named in it.
  const plan = ui.$<HTMLAnchorElement>(".mkt-toolbar-actions a")!;
  expect(plan.textContent).toBe("Plan leveling →");
  expect(plan.getAttribute("href")).toBe("/leveling");
  expect(plan.getAttribute("title")).toBe("Open the Leveling planner");
  await ui.unmount();

  const cooking = await renderBoard("?prof=Cooking");
  expect(cooking.$<HTMLButtonElement>(".mkt-toolbar-actions button")!.disabled).toBe(true);
  expect(cooking.$<HTMLButtonElement>(".mkt-toolbar-actions button")!.textContent).toBe("Download CSV (0)");
  expect(cooking.$<HTMLAnchorElement>(".mkt-toolbar-actions a")!.getAttribute("href")).toBe("/leveling?prof=Cooking");
  expect(cooking.$<HTMLAnchorElement>(".mkt-toolbar-actions a")!.getAttribute("title")).toBe("The cheapest skill-up path for Cooking, with a shopping list");
  await cooking.unmount();
});
