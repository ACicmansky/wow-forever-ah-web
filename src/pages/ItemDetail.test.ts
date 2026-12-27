/** @vitest-environment happy-dom */
/** The Item Detail "Craftable" callout: lazy, silent on a missing snapshot or an unknown item, exact on the money. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Router } from "../lib/router";
import { clearMarketCache } from "../lib/market";
import { CraftableCallout } from "./ItemDetail";

const PAYLOAD = JSON.parse(readFileSync(resolve(process.cwd(), "fixtures/crafts.json"), "utf8"));
const CATALOG_JSON = readFileSync(resolve(process.cwd(), "fixtures/catalog.json"), "utf8");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const json = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "application/json" } });
const marketFetch = (crafts: () => Response) =>
  vi.fn(async (input: RequestInfo | URL) => (String(input).includes("/api/market/crafts") ? crafts() : json(CATALOG_JSON)));

async function renderCallout(itemId: number) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(h(Router, null, h(CraftableCallout, { itemId }))));
  await act(async () => new Promise((done) => setTimeout(done, 30)));
  const text = () => container.textContent ?? "";
  return {
    text,
    $: (selector: string) => container.querySelector(selector),
    $$: (selector: string) => [...container.querySelectorAll(selector)],
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

beforeEach(() => clearMarketCache());
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

test("a crafted output: the best recipe's profession, skill, specialization, money, demand and depth, linked to its Crafts focus", async () => {
  vi.stubGlobal("fetch", marketFetch(() => json(JSON.stringify(PAYLOAD))));
  const ui = await renderCallout(15060);
  expect(ui.$('section[aria-label="Craftable"]')).not.toBeNull();
  expect(ui.$(".mkt-craftable-icon")!.textContent).toBe("Craftable");
  const line = ui.$(".mkt-craftable-line")!.textContent!;
  for (const part of ["Recipe: Leatherworking", "(skill 275)", "Elemental Leatherworking", "reagents 129g 02s 88c", "175g 00s", "net 36g 94s 84c", "+28.6%", "HIGH demand", "depth cap 63"]) expect(line, part).toContain(part);
  expect(ui.$(".mkt-craftable-line .mkt-deals-profit")).not.toBeNull();
  expect(ui.$(".mkt-craftable-link")!.textContent).toBe("Open in Crafts board →");
  expect(ui.$(".mkt-craftable-link")!.getAttribute("href")).toBe("/crafts?item=15060");
  expect(ui.$$(".mkt-badge")).toHaveLength(0);
  await ui.unmount();
});

test("a reagent only: which crafts use it; both roles are said", async () => {
  vi.stubGlobal("fetch", marketFetch(() => json(JSON.stringify(PAYLOAD))));
  const water = await renderCallout(7078);
  expect(water.$(".mkt-craftable-line")!.textContent).toBe("Reagent in 1 craft: Living Leggings");
  expect(water.$(".mkt-craftable-link")!.getAttribute("href")).toBe("/crafts?item=7078");
  await water.unmount();

  const hide = await renderCallout(15407);
  expect(hide.$(".mkt-craftable-line")!.textContent).toContain("Recipe: Leatherworking(skill 250)");
  expect(hide.text()).toContain("Also a reagent in 3 crafts.");
  await hide.unmount();
});

test("an unverified custom output carries its badges; an unknown item or a missing snapshot renders nothing", async () => {
  vi.stubGlobal("fetch", marketFetch(() => json(JSON.stringify(PAYLOAD))));
  const custom = await renderCallout(9375);
  expect(custom.$$(".mkt-badge").map((b) => b.textContent)).toEqual(["Unverified", "Deposit ?"]);
  expect(custom.$(".mkt-craftable-line")!.textContent).toContain("net 24g 24s 18c");
  await custom.unmount();

  const unknown = await renderCallout(99999);
  expect(unknown.$("section")).toBeNull();
  expect(unknown.text()).toBe("");
  await unknown.unmount();

  vi.stubGlobal("fetch", marketFetch(() => json('{"error":"not_found","key":"crafts"}', 404)));
  clearMarketCache();
  const missing = await renderCallout(15060);
  expect(missing.$("section")).toBeNull();
  expect(missing.text()).toBe(""); // silent: a 404 before the first export is not an error on the item page
  await missing.unmount();

  vi.stubGlobal("fetch", marketFetch(() => new Response("boom", { status: 500 })));
  clearMarketCache();
  const broken = await renderCallout(15060);
  expect(broken.text()).toBe("");
  await broken.unmount();
});
