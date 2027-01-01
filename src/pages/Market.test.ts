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
import { downloadCsv } from "../lib/export";
import { MARKET_CSV_HEADER, clearMarketCache } from "../lib/market";
import { PRIMARY_COL_MIN_WIDTH, TABLE_PREFS_KEY } from "../lib/tablePrefs";
import { Market } from "./Market";

vi.mock("../lib/export", async (original) => ({ ...(await original<typeof import("../lib/export")>()), downloadCsv: vi.fn() }));

const CATALOG = JSON.parse(readFileSync(resolve(process.cwd(), "fixtures/catalog.json"), "utf8"));

async function renderMarket(search: string, catalog = CATALOG) {
  clearMarketCache();
  window.history.replaceState(null, "", `/${search}`);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes("/api/market/catalog")
        ? new Response(JSON.stringify(catalog), { status: 200, headers: { "content-type": "application/json" } })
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
  vi.mocked(downloadCsv).mockReset();
});
afterEach(() => {
  delete process.env.TZ;
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

test("at zero rows the headers stay mounted and the message sits in the table body", async () => {
  const ui = await renderMarket("?q=zzzz-nothing-matches-this");
  expect(ui.labels()).toEqual(["Item", "Verdict", "Low30", "Min", "Fresh Low", "7d Med", "vs 7d", "Best Buy", "Best Sell", "Supply", "Sold/day", "DoS", "Relist", "Demand"]);
  expect(ui.container.querySelectorAll("thead button.mkt-filter-btn")).toHaveLength(14); // every funnel still there to widen the filter
  const cell = ui.container.querySelector<HTMLElement>("tbody td.mkt-state-cell")!;
  expect(cell.getAttribute("colspan")).toBe("15"); // the star column too
  expect(cell.textContent).toContain("No items match");
  expect(ui.container.querySelector("tbody tr")).not.toBeNull(); // exactly one body row: the message
  expect(ui.container.querySelectorAll("tbody tr")).toHaveLength(1);
  expect(ui.container.querySelector("button.mkt-columns-btn")!.textContent).toBe("Columns");
  expect(ui.container.querySelector(".mkt-top-scroll[role=region]")).not.toBeNull();
  await ui.unmount();
});

test("a hidden column leaves the table but keeps filtering; its chip and the Columns count tell the story", async () => {
  window.localStorage.setItem(TABLE_PREFS_KEY, JSON.stringify({ market: { hidden: ["dos", "relist_noise"], widths: { name: 80, low30: 140 } } }));
  const ui = await renderMarket("?dos_max=0.5");
  expect(ui.labels()).toEqual(["Item", "Verdict", "Low30", "Min", "Fresh Low", "7d Med", "vs 7d", "Best Buy", "Best Sell", "Supply", "Sold/day", "Demand"]);
  expect(ui.container.querySelector("button.mkt-columns-btn")!.textContent).toBe("Columns (11/13)");
  expect(ui.container.querySelector(".mkt-chip")!.textContent).toContain("DoS"); // the filter on the hidden column is still in play
  const headers = [...ui.container.querySelectorAll<HTMLElement>("thead th")];
  expect(headers).toHaveLength(13); // the star column plus twelve visible ones
  expect(headers.find((th) => th.textContent!.includes("Min"))!.style.width).toBe("");
  const itemHandle = ui.container.querySelector("thead .mkt-resize")!;
  expect(itemHandle.getAttribute("aria-label")).toBe("Resize Item column");
  expect(itemHandle.getAttribute("aria-valuenow")).toBe(String(PRIMARY_COL_MIN_WIDTH));
  const rows = [...ui.container.querySelectorAll("tbody tr")];
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    expect(row.querySelectorAll("td")).toHaveLength(13);
    expect(row.querySelector("td:last-child .mkt-dem")!.textContent).toBe("HIGH");
  }
  // A stored width pins the column through a fixed-width box in its cells (the header follows the column).
  const low30 = [...ui.container.querySelectorAll<HTMLElement>("thead th")].find((th) => th.textContent!.includes("Low30"))!;
  expect(low30.style.width).toBe("");
  const boxes = [...rows[0]!.querySelectorAll<HTMLElement>("td .mkt-col-box")];
  expect(boxes.map((b) => b.style.width)).toEqual([`${PRIMARY_COL_MIN_WIDTH}px`, "140px"]);
  await ui.unmount();
});

test("every Market row renders its Demand confidence badge", async () => {
  const ui = await renderMarket("?kind=all");
  const badges = [...ui.container.querySelectorAll<HTMLElement>("tbody tr td:last-child .mkt-dem")].map((el) => el.textContent); // every row, in sold/day order
  expect(badges).toEqual(["HIGH", "HIGH", "HIGH", "HIGH", "HIGH", "HIGH", "HIGH", "MED", "HIGH", "HIGH", "MED", "HIGH", "HIGH", "MED", "HIGH", "HIGH", "HIGH", "LOW", "LOW", "LOW"]);
  await ui.unmount();
});

test("the Fresh Low column shows the 24 h floor, — without one, and flags a stale cheap wall in amber with a tooltip", async () => {
  // Devilsaur Gauntlets: Min 42g, fresh floor 56g — the cheap listing is an older one that has not sold.
  const stale = await renderMarket("?q=devilsaur");
  const staleCell = stale.container.querySelector<HTMLElement>("tbody tr td.mkt-stale-floor")!;
  expect(staleCell.textContent).toBe("56g 00s");
  expect(staleCell.getAttribute("title")).toBe("Fresh floor is 33% above Min — the cheapest listing is older than 24h (a stale wall)");
  const cells = [...stale.container.querySelectorAll<HTMLElement>("tbody tr td")];
  expect(cells[4]!.textContent).toBe("42g 00s"); // Min, unflagged: a stale wall is not bait
  expect(cells[4]!.className).not.toContain("mkt-stale-floor");
  await stale.unmount();

  // Thorium Bar: every cheap listing is fresh, so the floor equals Min and nothing is flagged.
  const fresh = await renderMarket("?q=thorium%20bar");
  expect(fresh.container.querySelectorAll("tbody tr td.mkt-stale-floor")).toHaveLength(0);
  expect(fresh.container.querySelectorAll<HTMLElement>("tbody tr td")[5]!.textContent).toBe("26s 05c");
  await fresh.unmount();

  // Worn Shortsword: no listing first seen in 24 h → —, not a pretend zero.
  const none = await renderMarket("?q=worn");
  expect(none.container.querySelectorAll<HTMLElement>("tbody tr td")[5]!.textContent).toBe("—");
  await none.unmount();
});

test("Download CSV carries every filtered and sorted row — not just the page — in the table's own order, money in whole copper", async () => {
  const ui = await renderMarket("?q=thorium");
  const button = ui.container.querySelector<HTMLButtonElement>(".mkt-toolbar-actions button")!;
  expect(button.textContent).toBe("Download CSV (2)");
  await act(async () => button.click());
  expect(downloadCsv).toHaveBeenCalledTimes(1);
  const [filename, header, rows] = vi.mocked(downloadCsv).mock.calls[0]!;
  expect(filename).toBe("market.csv");
  expect(header).toEqual(MARKET_CSV_HEADER);
  expect(rows).toEqual([
    [12359, "Thorium Bar", "COM", "COMMON", 50, "HIGH", 2616, 2605, 2605, 2321, 2311, 12.7, 3, -15.8, 16, 13.9, 7856, 22804.71, 0.3, 0.23, "HIGH", 600],
    [12360, "Thorium Ore", "COM", "COMMON", 55, "FAIR", 2320, 2320, 2320, 2450, 2400, -5.3, 3, -10.8, 16, 9.2, 9000, 4210.6, 2.1, 0.21, "HIGH", 125],
  ]);

  const manyRows = Array.from({ length: 105 }, (_, i) => [
    1001 + i,
    `Test Herb ${String(i + 1).padStart(3, "0")}`,
    "COMMON",
    7,
    6,
    10,
    50,
    0,
    1,
    0,
    0,
    100,
    100,
    100,
    50,
    i + 1,
    0.1,
    1,
    "HIGH",
    false,
    null,
    null,
    null,
    null,
    100,
    null,
  ]);
  const paged = await renderMarket("?kind=all", { ...CATALOG, rows: manyRows });
  expect(paged.container.querySelectorAll("tbody tr")).toHaveLength(100);
  const pagedButton = paged.container.querySelector<HTMLButtonElement>(".mkt-toolbar-actions button")!;
  expect(pagedButton.textContent).toBe("Download CSV (105)");
  await act(async () => pagedButton.click());
  expect(downloadCsv).toHaveBeenCalledTimes(2);
  const pagedCsvRows = vi.mocked(downloadCsv).mock.calls[1]![2]!;
  expect(pagedCsvRows).toHaveLength(105);
  expect(pagedCsvRows[0]!.slice(0, 2)).toEqual([1105, "Test Herb 105"]);
  expect(pagedCsvRows[99]!.slice(0, 2)).toEqual([1006, "Test Herb 006"]);
  expect(pagedCsvRows[100]!.slice(0, 2)).toEqual([1005, "Test Herb 005"]);
  expect(pagedCsvRows[104]!.slice(0, 2)).toEqual([1001, "Test Herb 001"]);

  const empty = await renderMarket("?q=zzzz-nothing-matches-this");
  const dead = empty.container.querySelector<HTMLButtonElement>(".mkt-toolbar-actions button")!;
  expect(dead.textContent).toBe("Download CSV (0)");
  expect(dead.disabled).toBe(true);
  await act(async () => dead.click());
  expect(downloadCsv).toHaveBeenCalledTimes(2);
  await empty.unmount();
  await paged.unmount();
  await ui.unmount();
});
