/** @vitest-environment happy-dom */
/**
 * The Market page under a real DOM with the sample catalog: the headers stay mounted at zero rows (an open
 * column popover never vanishes mid-edit), a hidden column keeps filtering while its chip stays, and a stored
 * width reaches the header.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Router } from "../lib/router";
import { TABLE_PREFS_KEY } from "../lib/tablePrefs";
import { Market } from "./Market";

const CATALOG = JSON.parse(readFileSync(resolve(process.cwd(), "fixtures/catalog.json"), "utf8"));

async function renderMarket(search: string) {
  window.history.replaceState(null, "", `/${search}`);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes("/api/market/catalog")
        ? new Response(JSON.stringify(CATALOG), { status: 200, headers: { "content-type": "application/json" } })
        : new Response("{}", { status: 404 }),
    ),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(h(Router, null, h(Market))));
  await act(async () => {
    await new Promise((done) => setTimeout(done, 20)); // the catalog lands
  });
  const labels = () => [...container.querySelectorAll("thead th .mkt-sort-btn")].map((b) => b.textContent!.replace(/[↑↓]/g, "").trim()); // the sort arrow is not part of the label
  return { container, labels, unmount: () => act(async () => root.unmount()) };
}

beforeEach(() => {
  process.env.TZ = "UTC";
  window.localStorage.clear();
});
afterEach(() => {
  delete process.env.TZ;
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

test("at zero rows the headers stay mounted and the message sits in the table body", async () => {
  const ui = await renderMarket("?q=zzzz-nothing-matches-this");
  expect(ui.labels()).toEqual(["Item", "Verdict", "Low30", "Min", "7d Med", "vs 7d", "Best Buy", "Best Sell", "Supply", "Sold/day", "DoS", "Relist", "Demand"]);
  expect(ui.container.querySelectorAll("thead button.mkt-filter-btn")).toHaveLength(13); // every funnel still there to widen the filter
  const cell = ui.container.querySelector<HTMLElement>("tbody td.mkt-state-cell")!;
  expect(cell.getAttribute("colspan")).toBe("14"); // the star column too
  expect(cell.textContent).toContain("No items match");
  expect(ui.container.querySelector("tbody tr")).not.toBeNull(); // exactly one body row: the message
  expect(ui.container.querySelectorAll("tbody tr")).toHaveLength(1);
  expect(ui.container.querySelector("button.mkt-columns-btn")!.textContent).toBe("Columns");
  expect(ui.container.querySelector(".mkt-top-scroll[role=region]")).not.toBeNull();
  await ui.unmount();
});

test("a hidden column leaves the table but keeps filtering; its chip and the Columns count tell the story", async () => {
  window.localStorage.setItem(TABLE_PREFS_KEY, JSON.stringify({ market: { hidden: ["dos", "relist_noise"], widths: { low30: 140 } } }));
  const ui = await renderMarket("?dos_max=0.5");
  expect(ui.labels()).toEqual(["Item", "Verdict", "Low30", "Min", "7d Med", "vs 7d", "Best Buy", "Best Sell", "Supply", "Sold/day", "Demand"]);
  expect(ui.container.querySelector("button.mkt-columns-btn")!.textContent).toBe("Columns (10/12)");
  expect(ui.container.querySelector(".mkt-chip")!.textContent).toContain("DoS"); // the filter on the hidden column is still in play
  const headers = [...ui.container.querySelectorAll<HTMLElement>("thead th")];
  expect(headers).toHaveLength(12); // the star column plus eleven visible ones
  expect(headers.find((th) => th.textContent!.includes("Min"))!.style.width).toBe("");
  expect(ui.container.querySelector("thead .mkt-resize")!.getAttribute("aria-label")).toBe("Resize Item column");
  for (const row of ui.container.querySelectorAll("tbody tr")) expect(row.querySelectorAll("td")).toHaveLength(12);
  // A stored width pins the column through a fixed-width box in its cells (the header follows the column).
  const low30 = [...ui.container.querySelectorAll<HTMLElement>("thead th")].find((th) => th.textContent!.includes("Low30"))!;
  expect(low30.style.width).toBe("");
  const box = document.querySelector<HTMLElement>("tbody td .mkt-col-box")!; // the first resized cell: Low30 is the first column with a width
  expect(box.style.width).toBe("140px");
  await ui.unmount();
});
