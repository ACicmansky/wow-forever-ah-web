import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { DealsPayload } from "../types/ah";
import { Router } from "../lib/router";
import { DealsBoard } from "./Deals";

const FIXTURE = JSON.parse(readFileSync(new URL("../../fixtures/deals.json", import.meta.url), "utf8")) as DealsPayload;
const BASE = "https://render.worldofwarcraft.com/forever-eu/icons/56";
const NOW = 1797703374 * 1000 + 12 * 60 * 1000; // twelve minutes after the fixture's snapshot

// The board links to items through the router's <Link>, so it renders inside a <Router> (the root, off the page).
const render = (load: Parameters<typeof DealsBoard>[0]["load"], tab: Parameters<typeof DealsBoard>[0]["tab"] = "buy_resell", iconBaseUrl: string | null = BASE) =>
  renderToStaticMarkup(
    createElement(Router, null, createElement(DealsBoard, { load, tab, iconBaseUrl, onTab: () => {}, onRetry: () => {}, now: NOW })),
  );

const empty = (counts: DealsPayload["counts"] = { buy_resell: 0, disenchant: 0, crafts: 0, recipes: 14 }): DealsPayload => ({
  ...FIXTURE,
  counts,
  buy_resell: [],
  disenchant: [],
  crafts: [],
});

beforeEach(() => {
  process.env.TZ = "UTC"; // fixed clock so the local sell-window labels are deterministic
});
afterEach(() => {
  delete process.env.TZ;
});

test("the three tabs carry the board counts and mark the active one", () => {
  const html = render({ status: "ready", payload: FIXTURE }, "disenchant");
  const tabs = [...html.matchAll(/<button[^>]*role="tab"[^>]*>(.*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ""));
  expect(tabs).toEqual(["Buy &amp; Resell2", "Disenchant Flips1", "Known Crafts2"]);
  expect(html).toMatch(/role="tab"[^>]*aria-selected="true"/);
  expect(html).toContain("Exported");
  expect(html).toContain("12m old"); // the snapshot's age at `now`
  expect(html).toContain("(UTC)"); // the zone label of the sell windows
});

test("Buy & Resell: item links and icons, buy at, reference with its kind badge, discount, net profit, margin, demand, supply, best sell window", () => {
  const html = render({ status: "ready", payload: FIXTURE });
  expect(html).toContain('href="/item/13468"');
  expect(html).toContain("Black Lotus");
  expect(html).toContain(`src="${BASE}/132889.jpg"`); // the stem expands under the catalog's icon base
  expect(html).toContain('loading="lazy"');
  expect(html).toContain('decoding="async"');
  expect(html).toMatch(/referrerpolicy="no-referrer"/i);
  expect(html).toContain("mkt-deals-med\">7d med"); // exit = AH sale at the 7d median
  expect(html).toContain("Vendor Floor"); // the potion's exit = vendoring
  expect(html).toContain("Minor Healing Potion");
  expect(html).toContain("-12%"); // discount (whole %, like the Market's compact deltas)
  expect(html).toContain(">72s</span>"); // 7234c net profit
  expect(html).toContain(">34c</span>");
  expect(html).toContain("+8%"); // margin
  expect(html).toContain("mkt-dem-HIGH\">HIGH</span>");
  expect(html).toContain('<td class="mkt-num">781</td><td class="mkt-num">2,108</td>'); // supply / sold per day, each its own sortable, filterable column
  expect(html).toContain("Sold/day");
  expect(html).toContain("19:00–22:00"); // the collector's best sell window, in UTC here
  expect(html).toContain("+19%"); // its premium vs the 7d median
  expect(html).toContain('aria-label="Buy &amp; Resell deals"');
  expect(html).not.toContain("Could not load");
});

test("Disenchant: item with ilvl, buy at, DE value, net profit, margin, and the chance × qty × unit breakdown", () => {
  const html = render({ status: "ready", payload: FIXTURE }, "disenchant");
  expect(html).toContain("<span>iLvl</span>"); // its own sortable, filterable column
  expect(html).toContain('<td class="mkt-num">40</td>');
  expect(html).toContain(">30g</span>"); // buy at 306503 = 30g 65s 03c
  expect(html).toContain(">65s</span>");
  expect(html).toContain(">03c</span>");
  expect(html).toContain(">46g</span>"); // de_value 465025 = 46g 50s 25c
  expect(html).toContain(">50s</span>");
  expect(html).toContain(">25c</span>");
  expect(html).toContain(">15g</span>"); // net profit 158522 = 15g 85s 22c
  expect(html).toContain(">85s</span>");
  expect(html).toContain(">22c</span>");
  expect(html).toContain("+51.7%");
  expect(html).toContain('<td class="mkt-num">40</td>'); // iLvl, its own column
  expect(html).toContain("mkt-dem-LOW\">LOW</span>");
  expect(html).toContain("2 materials");
  expect(html).toContain("Large Brilliant Shard");
  expect(html).toContain("50% × 1 × "); // chance × avg qty ×
  expect(html).toContain("75% × 1.5 × ");
  expect(html).toContain("= "); // expected value per material
  expect(html).toContain('href="/item/16204"');
  expect(html).toContain('aria-label="Disenchant flips"');
  // An unnamed item still gets a label.
  expect(html).toContain("Item #9375");
});

test("Known Crafts: craft with profession badge, costs, profit, demand / DoS, sell window, and the reagent list with (subcraft) tags", () => {
  const html = render({ status: "ready", payload: FIXTURE }, "crafts");
  expect(html).toContain("Transmute: Arcanite");
  expect(html).toContain("Alchemy");
  expect(html).toContain('href="/item/12361"');
  expect(html).toContain("Blacksmithing");
  expect(html).toContain(">64s</span>"); // 6430c net
  expect(html).toContain(">30c</span>");
  expect(html).toContain("+5.7%");
  expect(html).toContain("0.8d"); // DoS
  expect(html).toContain("15:00–18:00");
  expect(html).toContain("2 reagents");
  expect(html).toContain("Arcane Crystal");
  expect(html).toContain("1 × "); // qty × unit
  expect(html).toContain("(subcraft)"); // the Arcanite Bar reagent is cheaper to craft than to buy
  expect(html).toContain('aria-label="Known crafts"');
  // Only the subcraft reagent is tagged.
  expect(html.match(/\(subcraft\)/g)).toHaveLength(1);
});

test("Known Crafts links to the full board, and flags custom items: Unverified when Blizzard cannot confirm BoE, Deposit ? when it is unknown", () => {
  const html = render({ status: "ready", payload: FIXTURE }, "crafts");
  expect(html).toContain('href="/crafts"');
  expect(html).toContain("Open the full Crafts board →");
  expect(html).not.toContain("Unverified");
  expect(html).not.toContain("Deposit ?");
  const flagged = render(
    { status: "ready", payload: { ...FIXTURE, crafts: FIXTURE.crafts.map((deal, i) => (i === 0 ? { ...deal, boe: -1, deposit: -1 } : deal)) } },
    "crafts",
  );
  expect(flagged.match(/Unverified/g)).toHaveLength(1);
  expect(flagged.match(/Deposit \?/g)).toHaveLength(1);
  expect(flagged).toContain("so the deposit is not deducted"); // the badge's own tooltip
  // An empty board still offers the way out.
  expect(render({ status: "ready", payload: empty() }, "crafts")).toContain('href="/crafts"');
});

test("an empty board explains itself — including how many recipes were evaluated for Crafts", () => {
  const buy = render({ status: "ready", payload: empty() });
  expect(buy).toContain("No buy &amp; resell deals right now");
  expect(buy).not.toContain("<tbody");
  const de = render({ status: "ready", payload: empty() }, "disenchant");
  expect(de).toContain("No disenchant flips right now");
  const crafts = render({ status: "ready", payload: empty({ buy_resell: 0, disenchant: 0, crafts: 0, recipes: 14 }) }, "crafts");
  expect(crafts).toContain("No profitable crafts right now — 14 recipes evaluated");
  const one = render({ status: "ready", payload: empty({ buy_resell: 0, disenchant: 0, crafts: 0, recipes: 1 }) }, "crafts");
  expect(one).toContain("1 recipe evaluated");
});

test("a 404 before the first export is a clean notice; any other failure names the error; both offer a retry", () => {
  const missing = render({ status: "error", error: "API 404: {\"error\":\"not_found\",\"key\":\"deals\"}", notPublished: true });
  expect(missing).toContain("Deals snapshot not yet published — refreshes on the next hourly collector run.");
  expect(missing).toContain("Retry");
  expect(missing).toContain('role="status"');
  expect(missing).not.toContain("<tbody");
  const broken = render({ status: "error", error: "API 500: boom", notPublished: false });
  expect(broken).toContain("Could not load deals");
  expect(broken).toContain("API 500: boom");
  expect(broken).toContain('role="alert"');
});

test("loading; a null base URL falls back to Blizzard's standard prefix; a non-Blizzard one is refused — placeholders, never a hotlink", () => {
  expect(render({ status: "loading" })).toContain("Loading deals…");
  expect(render({ status: "ready", payload: FIXTURE }, "buy_resell", null)).toContain(
    `src="https://render.worldofwarcraft.com/forever-eu/icons/56/132889.jpg"`,
  );
  const html = render({ status: "ready", payload: FIXTURE }, "buy_resell", "https://www.wowhead.com/icons");
  expect(html).not.toContain("<img"); // the stem cannot expand under a non-Blizzard prefix
  expect(html.match(/mkt-icon-placeholder/g)).toHaveLength(2); // …and the null icon was a placeholder anyway
  expect(html).toContain("width:24px;height:24px"); // the placeholder keeps the icon's box: no layout shift
  expect(html).not.toContain("wowhead");
});

test("blank craft names fall back to Item #<output_item_id> and near-zero margins format as 0% without a sign", () => {
  const payload: DealsPayload = {
    ...FIXTURE,
    buy_resell: [
      { ...FIXTURE.buy_resell[0]!, item_id: 101, margin_pct: 0.04 },
      { ...FIXTURE.buy_resell[1]!, item_id: 102, margin_pct: -0.04 },
    ],
    crafts: [
      { ...FIXTURE.crafts[0]!, output_item_id: 54321, name: "   ", margin_pct: 0.04 },
      { ...FIXTURE.crafts[1]!, output_item_id: 54322, name: "", margin_pct: 0.05 },
    ],
  };
  const buyHtml = render({ status: "ready", payload }, "buy_resell");
  expect(buyHtml).toContain('<td class="mkt-num">0%</td>');
  expect(buyHtml).not.toContain("+0%");
  expect(buyHtml).not.toContain("-0%");

  const craftHtml = render({ status: "ready", payload }, "crafts");
  expect(craftHtml).toContain("Item #54321");
  expect(craftHtml).toContain("Item #54322");
  expect(craftHtml).not.toContain("Item #?");
  expect(craftHtml).toContain('<td class="mkt-num">0%</td>');
  expect(craftHtml).toContain('<td class="mkt-num">+0.1%</td>');
  expect(craftHtml).not.toContain("+0%");
});
