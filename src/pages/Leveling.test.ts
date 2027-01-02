/** @vitest-environment happy-dom */
/**
 * The `/leveling` planner under a real DOM with the sample payload: the default plan and its gaps, the controls
 * writing the URL, planning around a recipe, the shopping list and its copy / download buttons, the empty states,
 * and the page's own loading / 404 / error notices.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement as h, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { catalogItems } from "../types/ah";
import type { CraftsPayload } from "../types/ah";
import { Router } from "../lib/router";
import { clearMarketCache } from "../lib/market";
import { downloadCsv } from "../lib/export";
import { Leveling, LevelingBoard } from "./Leveling";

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
    url: () => window.location.pathname + window.location.search,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

/** The board at a `/leveling` URL: the URL wins on mount, and every edit is written straight back. */
async function renderBoard(search = "", payload: CraftsPayload = PAYLOAD) {
  window.history.replaceState(null, "", `/leveling${search}`);
  const ui = await mount(h(Router, null, h(LevelingBoard, { payload, catalog: CATALOG, iconBaseUrl: BASE, now: NOW })));
  const stepEls = () => ui.$$(".mkt-lvl-table tbody tr");
  const textOf = (row: Element) => row.textContent ?? "";
  return {
    ...ui,
    steps: stepEls,
    /** `[skill, craft, colour, chance, crafts]` per step row. */
    plan: () => stepEls().map((row) => [...row.querySelectorAll("td")].slice(0, 5).map((td) => td.textContent)),
    step: (craft: string) => stepEls().find((row) => textOf(row).includes(craft)) ?? null,
    button: (text: string) => ui.$$("button").find((b) => b.textContent!.trim() === text) ?? null,
    pressed: (text: string) => ui.$$(".mkt-seg-btn").find((b) => b.textContent!.trim() === text)?.getAttribute("aria-pressed"),
  };
}

const json = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "application/json" } });
const marketFetch = (crafts: () => Response, catalog: () => Response = () => json(CATALOG_JSON)) =>
  vi.fn(async (input: RequestInfo | URL) =>
    String(input).includes("/api/market/crafts") ? crafts() : String(input).includes("/api/market/catalog") ? catalog() : json("{}", 404),
  );

beforeEach(() => {
  window.localStorage.clear();
  clearMarketCache();
  vi.mocked(downloadCsv).mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

test("the default plan: the first profession, skill 1–300, net of resale — one orange step, the gap before it said plainly, the URL left bare", async () => {
  const ui = await renderBoard("");
  expect(ui.container.textContent).toContain("21 recipes");
  expect(ui.container.textContent).toContain("12m old");
  expect(ui.plan()).toEqual([["275 → 300", "Arcanite Bar spell #17580", "orange", "100%", "≈ 25"]]);
  expect(ui.container.textContent).toContain("1 step · ≈ 25 crafts · 1 of 1 recipe usable");
  expect(ui.container.textContent).toContain("mats 280g 80s");
  expect(ui.container.textContent).toContain("resale 296g 87s 50c");
  expect(ui.container.textContent).toContain("net -16g 07s 50c"); // it sells: the plan is paid to level
  expect(ui.$(".mkt-summary .mkt-deals-profit")!.textContent).toContain("-16g 07s 50c");
  const gap = ui.$('[role="alert"][aria-label="Skill gaps"]')!;
  expect(gap.textContent).toContain("Skill 1–274 cannot be gained under these filters");
  expect(gap.textContent).toContain("The plan covers the rest.");
  expect(ui.$$("tbody .mkt-meta-badge").map((b) => b.textContent)).toEqual(["Trainer"]);
  expect(ui.$(".mkt-lvl-table")!.querySelector('a[href="/item/12361"]')!.textContent).toBe("Arcanite Bar");
  expect(ui.$('a[href="/crafts?prof=Alchemy"]')!.textContent).toBe("these recipes on the Crafts board →");
  expect(ui.$("nav, .nav")).toBeNull(); // the page itself carries no nav: the shell does
  expect(ui.url()).toBe("/leveling");
  // The objective bar marks the default; every pattern source is allowed; both toggles are off.
  expect(ui.pressed("Net of resale")).toBe("true");
  expect(ui.pressed("Mat cost")).toBe("false");
  expect(ui.$$('.mkt-seg-btn[aria-pressed="true"]').map((b) => b.textContent)).toEqual(["Net of resale", "Vendor", "Drop", "Quest", "Trainer", "Favor", "Crafted", "Fishing"]);
  expect(ui.$$('input[type="checkbox"]').map((c) => (c as HTMLInputElement).checked)).toEqual([false, false]);
  for (const part of ["orange always", "yellow falling from 100 % to 50 %", "base vendor price", "Transmutations are left out by default"]) expect(ui.$(".mkt-craft-notes")!.textContent!, part).toContain(part);
  // The shopping list: the step's reagents off the AH, rounded up, and the copy-ready text.
  expect(ui.$$(".mkt-lvl-shopping tbody tr").map((row) => [...row.querySelectorAll("td")].map((td) => td.textContent))).toEqual([
    [], // the group header row
    ["Arcane Crystal#12363", "AH", "25", "25", "11g 00s", "275g 00s"],
    ["Thorium Ore#12360", "AH", "25", "25", "23s 20c", "5g 80s"],
  ]);
  expect(ui.$(".mkt-lvl-shopping .mkt-lvl-group th")!.textContent).toBe("Buy on the Auction House");
  expect(ui.$<HTMLTextAreaElement>("#leveling-shopping-text")!.value.split("\n")).toEqual([
    "Shopping list — Alchemy 1–300 (net of resale)",
    "Buy on the Auction House:",
    "  25 × Arcane Crystal — 11g 00s each, 275g 00s for 25.0 expected",
    "  25 × Thorium Ore — 23s 20c each, 5g 80s for 25.0 expected",
    "Expected crafts 25.0 · mats 280g 80s · resale 296g 87s 50c · net -16g 07s 50c",
  ]);
  expect(ui.$('a[href="/crafts?item=12361"]')).toBeNull(); // nothing is self-crafted here
  await ui.unmount();
});

test("the controls write the URL: profession, skill range, objective, pattern sources, specialization, toggles, reset", async () => {
  const ui = await renderBoard("");
  await ui.type(ui.$<HTMLSelectElement>('select[aria-label="Profession"]')!, "Leatherworking");
  expect(ui.url()).toBe("/leveling?prof=Leatherworking");
  expect(ui.plan()).toEqual([
    ["100 → 170", "Charger's Belt spell #19055", "orange → yellow → green", "100% → 2%", "≈ 245"],
    ["250 → 275", "Cured Rugged Hide spell #19053", "orange", "100%", "≈ 25"],
    ["275 → 300", "Living Leggings spell #19067", "orange", "100%", "≈ 25"],
  ]);
  expect(ui.$('[aria-label="Skill gaps"]')!.textContent).toContain("Skill 1–99, 170–249 cannot be gained");
  expect(ui.$$(".mkt-lvl-shopping .mkt-lvl-group th").map((th) => th.textContent)).toEqual(["Buy on the Auction House", "Vendor", "Craft yourself (cheaper than buying)"]);
  expect(ui.$$(".mkt-lvl-shopping .mkt-lvl-actions")).toEqual([]); // the plan-level exports live in the summary row only
  expect(ui.$(".mkt-lvl-shopping")!.textContent).toContain("Cured Rugged Hide#15407"); // the sub-craft line
  expect(ui.$('a[href="/crafts?item=15407"]')!.textContent).toBe("which recipe →");
  expect(ui.$("#leveling-shopping-text")!.textContent).toContain("Living Leggings — drop"); // the pattern to pick up
  expect(ui.$$(".mkt-lvl-table tbody .mkt-meta-badge").map((b) => b.textContent)).toEqual(["Trainer", "Trainer", "Elemental Leatherworking", "Drop"]);

  await ui.type(ui.$<HTMLInputElement>("#level-from")!, "250");
  expect(ui.url()).toBe("/leveling?prof=Leatherworking&from=250");
  expect(ui.$('[aria-label="Skill gaps"]')).toBeNull();
  await ui.type(ui.$<HTMLInputElement>("#level-to")!, "275");
  expect(ui.url()).toBe("/leveling?prof=Leatherworking&from=250&to=275");
  expect(ui.plan()).toEqual([["250 → 275", "Cured Rugged Hide spell #19053", "orange", "100%", "≈ 25"]]);
  // An emptied field keeps the last value and comes back on blur; out-of-range integers clamp to [1, 999].
  const from = ui.$<HTMLInputElement>("#level-from")!;
  const to = ui.$<HTMLInputElement>("#level-to")!;
  await ui.type(from, "");
  expect(ui.url()).toContain("from=250");
  await act(async () => from.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true })));
  await settle();
  expect(from.value).toBe("250");
  await ui.type(from, "0");
  expect(from.value).toBe("1");
  expect(ui.url()).toBe("/leveling?prof=Leatherworking&to=275");
  await ui.type(to, "4000");
  expect(to.value).toBe("999");
  expect(ui.url()).toBe("/leveling?prof=Leatherworking&to=999");
  await ui.type(to, "9999999999999999999999");
  expect(ui.url()).toBe("/leveling?prof=Leatherworking&to=999");
  await act(async () => to.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true })));
  await settle();
  expect(to.value).toBe("999");
  await ui.type(from, "250");
  await ui.type(to, "275");
  expect(ui.url()).toBe("/leveling?prof=Leatherworking&from=250&to=275");

  await ui.click(ui.button("Mat cost"));
  expect(ui.url()).toBe("/leveling?prof=Leatherworking&from=250&to=275&mode=mat_cost");
  expect(ui.plan()).toEqual([["250 → 275", "Rugged Leather spell #19047", "orange", "100%", "≈ 25"]]); // the 1c conversion beats the 50s hide
  // Pattern sources: with everything allowed, ticking Vendor off allows every other source (written in the payload's
  // order); each further tick removes or adds one, and allowing the last one back on clears the restriction.
  await ui.click(ui.button("Vendor"));
  expect(ui.url()).toContain("&src=drop%2Cquest%2Ctrainer%2Cfavor%2Ccraft%2Cfish");
  expect(ui.pressed("Vendor")).toBe("false");
  expect(ui.pressed("Trainer")).toBe("true");
  await ui.click(ui.button("Trainer"));
  expect(ui.url()).toContain("&src=drop%2Cquest%2Cfavor%2Ccraft%2Cfish");
  expect(ui.pressed("Trainer")).toBe("false");
  expect(ui.steps().map((row) => row.textContent)).toEqual(["No eligible recipe gives a skill point between 250 and 275.Reset filters"]); // the leather conversion is a trainer pattern too
  expect(ui.$('[aria-label="Skill gaps"]')!.textContent).toContain("Skill 250–274 cannot be gained under these filters");
  expect(ui.$('[aria-label="Skill gaps"]')!.textContent).toContain("Left out: 1 unpriced (a reagent has no AH, vendor, or sub-craft price), 3 need another pattern source."); // the leather conversion is a trainer pattern too; the Dragonscale recipe is unsolved
  await ui.click(ui.button("Trainer"));
  expect(ui.url()).toContain("&src=drop%2Cquest%2Ctrainer%2Cfavor%2Ccraft%2Cfish");
  expect(ui.pressed("Drop")).toBe("true");
  expect(ui.plan()).toEqual([["250 → 275", "Rugged Leather spell #19047", "orange", "100%", "≈ 25"]]);
  await ui.click(ui.button("Vendor"));
  expect(ui.url()).not.toContain("&src="); // every source allowed again: the restriction is gone
  expect(ui.pressed("Vendor")).toBe("true");

  await ui.type(ui.$<HTMLSelectElement>('select[aria-label="Specialization"]')!, "Tribal Leatherworking");
  expect(ui.url()).toContain("&spec=Tribal+Leatherworking");
  expect(ui.step("Living Leggings")).toBeNull();
  await ui.click(ui.$$("input[type=checkbox]")[0]!); // Exclude BoP outputs
  expect(ui.url()).toContain("&nobop=1");
  await ui.click(ui.$$("input[type=checkbox]")[1]!); // Include transmutes
  expect(ui.url()).toContain("&cd=1");
  expect(ui.url()).toBe("/leveling?prof=Leatherworking&from=250&to=275&mode=mat_cost&spec=Tribal+Leatherworking&nobop=1&cd=1");
  await ui.click(ui.button("Reset filters"));
  expect(ui.url()).toBe("/leveling?prof=Leatherworking&from=250&to=275");
  expect(ui.plan()).toEqual([["250 → 275", "Cured Rugged Hide spell #19053", "orange", "100%", "≈ 25"]]); // net again: the hide that sells beats the 1c conversion
  await ui.unmount();
});

test("the Class dropdown: Any class by default, a class written to the URL canonically and badged on the steps it prefers, kept across professions, and cleared by Reset filters", async () => {
  const ui = await renderBoard("?prof=Blacksmithing&class=shaman");
  const select = ui.$<HTMLSelectElement>('select[aria-label="Class"]')!;
  expect([...select.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Any class", "Warrior", "Paladin", "Hunter", "Rogue", "Shaman", "Druid", "Mage", "Warlock", "Priest"]);
  expect(select.value).toBe("Shaman");
  expect(ui.url()).toBe("/leveling?prof=Blacksmithing&class=Shaman"); // canonical
  for (const part of ["A chosen class", "Core", "Useful", "within 25 % of the cheapest craft", "one or two copies of a piece of gear"]) expect(ui.$(".mkt-craft-notes")!.textContent!, part).toContain(part);
  const badge = (cls: string): HTMLElement | null => ui.$(`.mkt-lvl-table .${cls}`);
  // Arcanite Skeleton Key is core for a Shaman: the step says why it was chosen, and nothing else in the plan is badged.
  expect([badge("mkt-lvl-tier-core")!.textContent, badge("mkt-lvl-tier-core")!.getAttribute("title")]).toEqual(["Core", "Core leveling craft for Shaman"]);
  expect(ui.$$(".mkt-lvl-table .mkt-badge").map((b) => b.textContent)).toEqual(["Core", "Trainer"]);
  // Useful for a Warrior, nothing to a Mage: the badge follows the class while the plan itself (Blacksmithing's one priced recipe) does not move.
  await ui.type(select, "Warrior");
  expect([ui.url(), select.value]).toEqual(["/leveling?prof=Blacksmithing&class=Warrior", "Warrior"]);
  expect([badge("mkt-lvl-tier-useful")!.textContent, badge("mkt-lvl-tier-useful")!.getAttribute("title"), badge("mkt-lvl-tier-core")]).toEqual(["Useful", "Useful leveling craft for Warrior", null]);
  expect(ui.plan()).toEqual([["265 → 300", "Arcanite Skeleton Key spell #17192Useful", "orange → yellow", "100% → 82%", "≈ 36"]]);
  await ui.type(select, "Mage");
  expect(ui.url()).toBe("/leveling?prof=Blacksmithing&class=Mage");
  expect(ui.$(".mkt-lvl-tier-core, .mkt-lvl-tier-useful")).toBeNull();
  expect(ui.step("Arcanite Skeleton Key")).not.toBeNull();
  // The class is the character's, not the profession's: it survives a profession switch, where a specialization is reset.
  await ui.type(ui.$<HTMLSelectElement>('select[aria-label="Profession"]')!, "Leatherworking");
  expect([ui.url(), select.value]).toEqual(["/leveling?prof=Leatherworking&class=Mage", "Mage"]);
  // Reset filters and Any class both drop it.
  await ui.click(ui.button("Reset filters"));
  expect([ui.url(), select.value, ui.button("Reset filters")]).toEqual(["/leveling?prof=Leatherworking", "", null]);
  await ui.type(select, "Druid");
  expect(ui.url()).toBe("/leveling?prof=Leatherworking&class=Druid");
  await ui.type(select, "");
  expect(ui.url()).toBe("/leveling?prof=Leatherworking");
  await ui.unmount();

  // A shared link with an unknown class drops it.
  const junk = await renderBoard("?prof=Blacksmithing&class=bogus");
  expect([junk.url(), junk.$<HTMLSelectElement>('select[aria-label="Class"]')!.value, junk.$(".mkt-lvl-tier-core, .mkt-lvl-tier-useful")]).toEqual(["/leveling?prof=Blacksmithing", "", null]);
  await junk.unmount();
  // The Druid's Leatherworking: Living Leggings are core, Cured Rugged Hide is nobody's, and the shopping list says who it is for.
  const druid = await renderBoard("?prof=Leatherworking&from=250&to=300&class=druid");
  expect(druid.url()).toBe("/leveling?prof=Leatherworking&from=250&class=Druid");
  expect(druid.steps().map((row) => [row.querySelector("a.mkt-item-link")!.textContent, row.querySelector(".mkt-lvl-tier-core")?.textContent ?? null])).toEqual([["Cured Rugged Hide", null], ["Living Leggings", "Core"]]);
  expect(druid.$<HTMLTextAreaElement>("#leveling-shopping-text")!.value.split("\n")[0]).toBe("Shopping list — Leatherworking 250–300 for Druid (net of resale)");
  await druid.unmount();
});

test("picking a class switches the plan: a core craft within the cost tolerance takes over from the cheaper neutral one, and Any class hands it back", async () => {
  // A First Aid snapshot with two priced crafts side by side, neither selling: Arcanite Bar at 80c a point (a stand-in trade good, nobody's craft)
  // and Minor Healing Potion at 100c — exactly 25 % dearer, and core for every class.
  const switched: CraftsPayload = {
    ...PAYLOAD,
    professions: ["First Aid"],
    categories: ["Trade Goods", "Healing Potions"],
    specs: [],
    recipes: [
      [17580, 12361, 1, 0, 1, 50, 75, 100, 0, 0, 0, [[12363, 1]], -1, 0, -1, 1],
      [2337, 118, 1, 0, 1, 50, 75, 100, 1, 0, 0, [[12360, 1]], -1, 0, -1, 1],
    ],
    eval: [
      [17580, 80, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, [[0, 80, 0]]],
      [2337, 100, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, [[0, 100, 0]]],
    ],
  };
  const ui = await renderBoard("", switched);
  const select = ui.$<HTMLSelectElement>('select[aria-label="Class"]')!;
  expect([ui.url(), select.value, ui.step("Arcanite Bar") !== null, ui.step("Minor Healing Potion")]).toEqual(["/leveling", "", true, null]);
  expect(ui.container.textContent).toContain("2 of 2 recipes usable");
  await ui.type(select, "Priest");
  expect(ui.url()).toBe("/leveling?class=Priest");
  expect([ui.step("Arcanite Bar"), ui.step("Minor Healing Potion") !== null]).toEqual([null, true]);
  const badge = ui.step("Minor Healing Potion")!.querySelector(".mkt-lvl-tier-core")!;
  expect([badge.textContent, badge.getAttribute("title")]).toEqual(["Core", "Core leveling craft for Priest"]);
  // The money is the potion's own 100c a craft, never the discounted rank.
  expect(ui.steps().map((row) => [...row.querySelectorAll("td")].map((td) => td.textContent))).toEqual([["1 → 100", "Minor Healing Potion spell #2337Core", "orange → yellow → green", "100% → 2%", "≈ 274", "2g 73s 96c", "—", "2g 73s 96c", "Trainer", "×"]]);
  await ui.type(select, "");
  expect([ui.url(), ui.step("Arcanite Bar") !== null, ui.step("Minor Healing Potion")]).toEqual(["/leveling", true, null]);
  await ui.unmount();
});

test("× plans around a recipe: the next cheapest takes over, the skipped one is marked, and the URL carries the skip", async () => {
  const ui = await renderBoard("?prof=Leatherworking&from=100&to=300");
  expect(ui.plan().map((row) => row[1])).toEqual(["Charger's Belt spell #19055", "Cured Rugged Hide spell #19053", "Living Leggings spell #19067"]);
  const skip = (craft: string) => ui.step(craft)!.querySelector<HTMLButtonElement>(".mkt-lvl-skip")!;
  expect(skip("Cured Rugged Hide").getAttribute("aria-label")).toBe("Plan around Cured Rugged Hide");
  expect(skip("Cured Rugged Hide").hasAttribute("aria-pressed")).toBe(false);
  await ui.click(skip("Cured Rugged Hide"));
  expect(ui.url()).toBe("/leveling?prof=Leatherworking&from=100&skip=7");
  expect(ui.plan().map((row) => row.slice(0, 2))).toEqual([
    ["100 → 170", "Charger's Belt spell #19055"],
    ["250 → 275", "Rugged Leather spell #19047"],
    ["275 → 300", "Living Leggings spell #19067"],
  ]);
  expect(ui.container.textContent).toContain("1 skipped");
  expect(ui.step("Rugged Leather")).not.toBeNull();
  await ui.click(skip("Rugged Leather"));
  expect(ui.url()).toBe("/leveling?prof=Leatherworking&from=100&skip=6%2C7");
  expect(ui.plan().map((row) => row.slice(0, 2))).toEqual([
    ["100 → 170", "Charger's Belt spell #19055"],
    ["275 → 300", "Living Leggings spell #19067"],
  ]);
  expect(ui.$('[aria-label="Skill gaps"]')!.textContent).toContain("Skill 170–274 cannot be gained under these filters");
  expect(ui.$('[aria-label="Skill gaps"]')!.textContent).toContain("Left out: 1 unpriced (a reagent has no AH, vendor, or sub-craft price), 2 skipped.");
  // The bare URL clears the skips; a shared URL with junk in it falls back and is rewritten.
  const fresh = await renderBoard("?prof=Leatherworking&from=250&skip=abc&to=-3&mode=cheapest");
  expect(fresh.url()).toBe("/leveling?prof=Leatherworking&from=250");
  expect(fresh.plan().map((row) => row.slice(0, 2))).toEqual([
    ["250 → 275", "Cured Rugged Hide spell #19053"],
    ["275 → 300", "Living Leggings spell #19067"],
  ]);
  await fresh.unmount();
  await ui.unmount();
});

test("switching professions clears profession-specific spec and skip filters; out-of-range URL skill bounds clamp cleanly", async () => {
  const ui = await renderBoard("?prof=Leatherworking&from=250&to=300&spec=Elemental+Leatherworking&skip=7");
  expect(ui.url()).toBe("/leveling?prof=Leatherworking&from=250&spec=Elemental+Leatherworking&skip=7");
  expect(ui.button("Reset filters")).not.toBeNull();
  await ui.type(ui.$<HTMLSelectElement>('select[aria-label="Profession"]')!, "Blacksmithing");
  expect(ui.url()).toBe("/leveling?prof=Blacksmithing&from=250");
  expect(ui.$<HTMLSelectElement>('select[aria-label="Specialization"]')!.value).toBe("");
  expect(ui.button("Reset filters")).toBeNull();
  expect(ui.plan()).toEqual([["265 → 300", "Arcanite Skeleton Key spell #17192", "orange → yellow", "100% → 82%", "≈ 36"]]);
  await ui.unmount();

  const clamped = await renderBoard("?prof=Leatherworking&from=200&to=0");
  expect(clamped.url()).toBe("/leveling?prof=Leatherworking&from=200&to=1");
  expect(clamped.$<HTMLInputElement>("#level-from")!.value).toBe("200");
  expect(clamped.$<HTMLInputElement>("#level-to")!.value).toBe("1");
  expect(clamped.plan()).toEqual([["100 → 170", "Charger's Belt spell #19055", "orange → yellow → green", "100% → 2%", "≈ 245"]]);
  await clamped.unmount();
});

test("the Specialization dropdown offers only the profession's own specializations, and none for a profession without; a stale spec is reset on switching and dropped from the URL", async () => {
  const options = (ui: Awaited<ReturnType<typeof renderBoard>>) => [...ui.$$('select[aria-label="Specialization"] option')].map((o) => o.textContent);
  // Alchemy has none: no dropdown at all, and a `?spec=` beside it is junk, rewritten away like any other.
  const alchemy = await renderBoard("?prof=Alchemy&spec=Master+Hammersmith");
  expect(alchemy.$('select[aria-label="Specialization"]')).toBeNull();
  expect(alchemy.url()).toBe("/leveling"); // Alchemy is the default profession: the canonical URL is the bare one
  expect(alchemy.plan()).toEqual([["275 → 300", "Arcanite Bar spell #17580", "orange", "100%", "≈ 25"]]);
  await alchemy.unmount();

  // Blacksmithing: its five in the payload's order — nothing of Leatherworking's or Engineering's.
  const bs = await renderBoard("?prof=Blacksmithing");
  expect(options(bs)).toEqual(["Any specialization", "Armorsmith", "Weaponsmith", "Master Axesmith", "Master Swordsmith", "Master Hammersmith"]);
  await bs.type(bs.$<HTMLSelectElement>('select[aria-label="Specialization"]')!, "Master Hammersmith");
  expect(bs.url()).toBe("/leveling?prof=Blacksmithing&spec=Master+Hammersmith");
  expect(bs.$<HTMLSelectElement>('select[aria-label="Specialization"]')!.value).toBe("Master Hammersmith");
  // Engineering: only its two, and the Blacksmithing spec is not among them — it is reset, and the URL no longer carries it.
  await bs.type(bs.$<HTMLSelectElement>('select[aria-label="Profession"]')!, "Engineering");
  expect(options(bs)).toEqual(["Any specialization", "Goblin Engineer", "Gnomish Engineer"]);
  expect(bs.$<HTMLSelectElement>('select[aria-label="Specialization"]')!.value).toBe("");
  expect(bs.url()).toBe("/leveling?prof=Engineering");
  // Picking one, then a profession without specializations: the dropdown goes, and so does the spec.
  await bs.type(bs.$<HTMLSelectElement>('select[aria-label="Specialization"]')!, "Gnomish Engineer");
  expect(bs.url()).toBe("/leveling?prof=Engineering&spec=Gnomish+Engineer");
  await bs.type(bs.$<HTMLSelectElement>('select[aria-label="Profession"]')!, "Alchemy");
  expect(bs.$('select[aria-label="Specialization"]')).toBeNull();
  expect(bs.url()).toBe("/leveling");
  expect(bs.button("Reset filters")).toBeNull();
  await bs.unmount();
  // A shared link carrying another profession's spec opens the profession's own plan, canonical.
  const stale = await renderBoard("?prof=Blacksmithing&spec=Gnomish+Engineer");
  expect(stale.url()).toBe("/leveling?prof=Blacksmithing");
  expect(stale.$<HTMLSelectElement>('select[aria-label="Specialization"]')!.value).toBe("");
  await stale.unmount();
});

test("Trainer-only plans real steps on the no-bit trainer recipes instead of one bogus 1–299 gap; drops-only on the same profession is the honest gap", async () => {
  // Before the fix the standard trainer recipes (pattern_id -1, source_mask 0 in the export) decoded as "source unknown",
  // so Trainer-only left nothing and every profession read "Skill 1–299 cannot be gained under these filters".
  const bs = await renderBoard("?prof=Blacksmithing&src=trainer");
  expect(bs.$$('.mkt-seg-btn[aria-pressed="true"]').map((b) => b.textContent)).toEqual(["Net of resale", "Trainer"]);
  expect(bs.plan()).toEqual([["265 → 300", "Arcanite Skeleton Key spell #17192", "orange → yellow", "100% → 82%", "≈ 36"]]);
  expect(bs.$('[aria-label="Skill gaps"]')!.textContent).toContain("Skill 1–264 cannot be gained under these filters");
  expect(bs.$('[aria-label="Skill gaps"]')!.textContent).not.toContain("1–299");
  expect(bs.$('[aria-label="Skill gaps"]')!.textContent).not.toContain("need another pattern source");
  expect(bs.$$("tbody .mkt-meta-badge").map((b) => b.textContent)).toEqual(["Trainer"]);
  expect(bs.$("#leveling-shopping-text")!.textContent).not.toContain("Patterns to pick up"); // a trainer recipe is never a pattern to pick up
  expect(bs.container.textContent).toContain("1 of 6 recipes usable · 5 unpriced");
  await bs.unmount();
  const alchemy = await renderBoard("?prof=Alchemy&src=trainer");
  expect(alchemy.plan()).toEqual([["275 → 300", "Arcanite Bar spell #17580", "orange", "100%", "≈ 25"]]);
  expect(alchemy.$('[aria-label="Skill gaps"]')!.textContent).toContain("Skill 1–274 cannot be gained under these filters");
  await alchemy.unmount();
  // Drops only: the trainer recipes are correctly left out — that 1–299 gap is real.
  const drops = await renderBoard("?prof=Alchemy&src=drop");
  expect(drops.$('[aria-label="Skill gaps"]')!.textContent).toContain("Skill 1–299 cannot be gained under these filters");
  expect(drops.$('[aria-label="Skill gaps"]')!.textContent).toContain("Left out: 1 need another pattern source.");
  await drops.unmount();
});

test("the export buttons: plan CSV, shopping-list copy and CSV, Auctionator searches; all disabled with nothing to export", async () => {
  const ui = await renderBoard("?prof=Leatherworking&from=250&to=275");
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  await ui.click(ui.button("Download plan (CSV)"));
  expect(downloadCsv).toHaveBeenCalledTimes(1);
  const [filename, header, rows] = vi.mocked(downloadCsv).mock.calls[0]!;
  expect(filename).toBe("leveling-leatherworking-250-275.csv");
  expect(header![0]).toBe("Step");
  expect(rows).toHaveLength(1);
  expect(rows![0]!.slice(0, 4)).toEqual([1, 250, 275, "Cured Rugged Hide"]);
  await ui.click(ui.button("Download shopping list (CSV)"));
  expect(vi.mocked(downloadCsv).mock.calls[1]![0]).toBe("shopping-leatherworking-250-275.csv");
  expect(vi.mocked(downloadCsv).mock.calls[1]![2]).toEqual([
    ["AH", 8171, "Rugged Hide", 25, 25, 62, 1550],
    ["Vendor", 14341, "Rugged Thread", 25, 25, 5000, 125000],
  ]);
  await ui.click(ui.button("Copy shopping list"));
  expect(writeText).toHaveBeenCalledWith(
    "Shopping list — Leatherworking 250–275 (net of resale)\nBuy on the Auction House:\n  25 × Rugged Hide — 62c each, 15s 50c for 25.0 expected\nVendor:\n  25 × Rugged Thread — 50s each, 12g 50s for 25.0 expected\nExpected crafts 25.0 · mats 12g 65s 50c · resale 14g 84s 25c · net -2g 18s 75c",
  );
  expect(ui.button("Copied ✓")).not.toBeNull();
  await ui.click(ui.button("Copy Auctionator searches"));
  expect(writeText).toHaveBeenLastCalledWith('"Rugged Hide"');
  expect(ui.button("Searches copied ✓")).not.toBeNull();
  // A refused clipboard says so instead of pretending.
  writeText.mockRejectedValue(new Error("denied"));
  await ui.click(ui.$$(".mkt-summary .mkt-lvl-actions button")[1]!); // still showing "Copied ✓" from the click above
  expect(ui.button("Copy failed")).not.toBeNull();

  const empty = await renderBoard("?prof=Tailoring");
  expect(empty.$$(".mkt-lvl-actions .btn").map((b) => [(b as HTMLButtonElement).disabled, b.textContent])).toEqual([
    [true, "Download plan (CSV)"],
    [true, "Copy shopping list"],
    [true, "Copy Auctionator searches"],
    [true, "Download shopping list (CSV)"],
  ]);
  expect(empty.$(".mkt-lvl-table .mkt-state")!.textContent).toContain("No eligible recipe gives a skill point between 1 and 300 — no recipe of Tailoring passes the filters");
  expect(empty.$('[aria-label="Skill gaps"]')!.textContent).toContain("Skill 1–299 cannot be gained under these filters");
  expect(empty.$('[aria-label="Skill gaps"]')!.textContent).toContain("1 unpriced");
  expect(empty.$(".mkt-lvl-shopping")).toBeNull();
  expect(empty.container.textContent).toContain("No step · 0 of 1 recipe usable · 1 unpriced");
  await empty.unmount();

  const nothing = await renderBoard("?prof=Leatherworking&from=225&to=225");
  expect(nothing.$(".mkt-lvl-table .mkt-state")!.textContent).toContain("From and to skill are both 225 — nothing to level.");
  expect(nothing.$('[aria-label="Skill gaps"]')).toBeNull();
  await nothing.unmount();
  await ui.unmount();
});

test("a payload with no professions says so; a snapshot whose recipes have no names still plans with Item #ids", async () => {
  const none = await renderBoard("", { ...PAYLOAD, professions: [], recipes: [], eval: [] });
  expect(none.$('[role="status"]')!.textContent).toContain("no professions yet");
  await none.unmount();
  const nameless = await mount(h(Router, null, h(LevelingBoard, { payload: PAYLOAD, catalog: [], iconBaseUrl: null, now: NOW })));
  expect(nameless.container.textContent).toContain("Item #12361");
  expect(nameless.$("#leveling-shopping-text")!.textContent).toContain("25 × Item #12363");
  await nameless.unmount();
});

test("an external navigation (Back) re-reads the URL", async () => {
  const ui = await renderBoard("?prof=Leatherworking");
  window.history.replaceState(null, "", "/leveling?prof=Alchemy");
  window.dispatchEvent(new window.PopStateEvent("popstate"));
  await waitFor(() => ui.step("Arcanite Bar") !== null);
  expect(ui.url()).toBe("/leveling");
  expect(ui.plan().map((row) => row[1])).toEqual(["Arcanite Bar spell #17580"]);
  await ui.unmount();
});

test("the page: loading, a 404 before the first export, any other failure, and a missing catalog degrades to Item #ids", async () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {}))); // never resolves
  const loading = await mount(h(Router, null, h(Leveling)));
  expect(loading.container.textContent).toContain("Loading the crafts snapshot…");
  await loading.unmount();

  vi.stubGlobal("fetch", marketFetch(() => json('{"error":"not_found","key":"crafts"}', 404)));
  clearMarketCache(); // the never-resolving promise above is still cached
  const missing = await mount(h(Router, null, h(Leveling)));
  await waitFor(() => missing.container.textContent!.includes("Crafts snapshot not yet published"));
  expect(missing.$("[role=status]")).not.toBeNull();
  expect(missing.$("[role=alert]")).toBeNull();
  expect([...missing.$$("button")].some((b) => b.textContent === "Retry")).toBe(true);
  await missing.unmount();

  vi.stubGlobal("fetch", marketFetch(() => new Response("boom", { status: 500 })));
  clearMarketCache();
  const broken = await mount(h(Router, null, h(Leveling)));
  await waitFor(() => broken.container.textContent!.includes("Could not load crafts"));
  expect(broken.container.textContent).toContain("API 500");
  expect(broken.$("[role=alert]")).not.toBeNull();
  await broken.unmount();

  vi.stubGlobal("fetch", marketFetch(() => json(JSON.stringify(PAYLOAD)), () => json("{}", 404)));
  clearMarketCache();
  window.history.replaceState(null, "", "/leveling"); // the default plan, not whatever URL the previous test left
  const noCatalog = await mount(h(Router, null, h(Leveling)));
  await waitFor(() => noCatalog.$$(".mkt-lvl-table tbody tr").length > 0);
  expect(noCatalog.container.textContent).toContain("Item #12361");
  expect(noCatalog.container.textContent).not.toContain("Could not load");
  await noCatalog.unmount();
});
