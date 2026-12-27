import { describe, expect, test } from "vitest";
import { CATALOG_QUALITIES, DEFAULT_CATALOG_QUERY, applyPreset, type CatalogQuery } from "./market";
import { DEALS_TABS, chartRangePath, dealsPath, marketSearch, parseChartRange, parseDealsTab, parseMarketQuery, withParam } from "./url";

const roundTrip = (query: Partial<CatalogQuery>, page = 1) => {
  const state = { query: { ...DEFAULT_CATALOG_QUERY, ...query }, page };
  const search = marketSearch(state);
  expect(search.startsWith("?")).toBe(true);
  expect(parseMarketQuery(search), search).toEqual(state);
  return search;
};

describe("parseMarketQuery / marketSearch", () => {
  test("the default view is the bare `/` in both directions", () => {
    expect(marketSearch({ query: DEFAULT_CATALOG_QUERY, page: 1 })).toBe("");
    expect(parseMarketQuery("")).toBeNull();
    expect(parseMarketQuery("?")).toBeNull();
    expect(parseMarketQuery("?utm_source=x&foo=bar")).toBeNull(); // no Market key at all → "nothing asked for"
  });

  test("every filter, the sort, the page, the starred view, and the preset mirror into the URL and back", () => {
    expect(roundTrip({ search: "Black Lotus" })).toBe("?q=Black+Lotus");
    expect(roundTrip({ search: "#12359" })).toBe("?q=%2312359");
    expect(roundTrip({ kind: "commodities" })).toBe("?kind=commodities");
    expect(roundTrip({ demand: "MED+" })).toBe("?demand=MED%2B"); // the plus is encoded, so it survives a copy-paste
    expect(roundTrip({ quality: "EPIC" })).toBe("?quality=EPIC");
    expect(roundTrip({ hideRandomSuffix: false })).toBe("?random=0"); // hiding is the default, only showing it is written
    // `dir` is left out when it is the picked column's own default direction (low30 asc, name asc).
    expect(roundTrip({ sortBy: "low30", sortDir: "asc" })).toBe("?sort=low30");
    expect(roundTrip({ sortBy: "low30" })).toBe("?sort=low30&dir=desc"); // the query default direction (desc) is not low30's
    expect(roundTrip({ sortBy: "name", sortDir: "asc" })).toBe("?sort=name");
    expect(roundTrip({ sortDir: "asc" })).toBe("?dir=asc"); // sold_low_day ascending
    expect(roundTrip({}, 3)).toBe("?page=3");
    expect(roundTrip({ starred: true })).toBe("?starred=1");
    expect(
      roundTrip({ search: "lotus", kind: "commodities", quality: "UNCOMMON", sortBy: "best_sell_pct", sortDir: "asc", starred: true }, 7),
    ).toBe("?q=lotus&kind=commodities&quality=UNCOMMON&starred=1&sort=best_sell_pct&dir=asc&page=7");
  });

  test("an active preset owns demand and sort: the URL carries just `preset` and parsing re-applies the rest", () => {
    expect(roundTrip(applyPreset(DEFAULT_CATALOG_QUERY, "top-drops"))).toBe("?preset=top-drops");
    expect(parseMarketQuery("?preset=sell-window")?.query).toEqual(applyPreset(DEFAULT_CATALOG_QUERY, "sell-window"));
    expect(parseMarketQuery("?preset=instant-buys")?.query).toMatchObject({ demand: "all", sortBy: "vendor_profit", sortDir: "desc", preset: "instant-buys" });
    expect(roundTrip({ ...applyPreset(DEFAULT_CATALOG_QUERY, "high-demand"), search: "lotus", starred: true }, 2)).toBe("?q=lotus&starred=1&preset=high-demand&page=2");
    // A stray sort beside a preset loses: the preset's ranking wins, exactly like the page's toggle.
    expect(parseMarketQuery("?preset=top-drops&sort=name&demand=HIGH")?.query).toMatchObject({ sortBy: "delta_pct", sortDir: "asc", demand: "MED+", preset: "top-drops" });
    // An unknown preset is dropped (not a preset), leaving the plain filters it sat beside.
    expect(parseMarketQuery("?preset=nope&q=lotus")).toEqual({ query: { ...DEFAULT_CATALOG_QUERY, search: "lotus" }, page: 1 });
  });

  test("invalid or unknown values fall back to their defaults instead of failing", () => {
    expect(parseMarketQuery("?kind=bogus&demand=MED&quality=pink&sort=nope&dir=sideways&page=-3&starred=yes&random=1&preset=x")).toEqual({
      query: { ...DEFAULT_CATALOG_QUERY },
      page: 1,
    });
    expect(parseMarketQuery("?demand=high")?.query.demand).toBe("all"); // case matters, like the filter buttons
    expect(parseMarketQuery("?quality=rare")?.query.quality).toBe("RARE"); // …but quality is matched case-insensitively
    expect(parseMarketQuery("?quality=HEIRLOOM")?.query.quality).toBe("all");
    expect(parseMarketQuery("?quality=heirloom")?.query.quality).toBe("all");
    for (const quality of CATALOG_QUALITIES) expect(roundTrip({ quality })).toBe(`?quality=${quality}`);
    expect(parseMarketQuery("?page=2.5")?.page).toBe(1);
    expect(parseMarketQuery("?page=1")?.page).toBe(1);
    expect(parseMarketQuery("?page=12")?.page).toBe(12);
    expect(parseMarketQuery("?random=0")?.query.hideRandomSuffix).toBe(false);
    expect(parseMarketQuery("?random=false")?.query.hideRandomSuffix).toBe(true);
    expect(parseMarketQuery("?starred=true")?.query.starred).toBe(false);
    expect(parseMarketQuery("?dir=asc")?.query.sortDir).toBe("asc");
    // dir defaults to the picked column's own direction, so `?sort=name` is A→Z like clicking the header.
    expect(parseMarketQuery("?sort=name")?.query).toMatchObject({ sortBy: "name", sortDir: "asc" });
    expect(parseMarketQuery("?sort=best_sell_pct")?.query).toMatchObject({ sortBy: "best_sell_pct", sortDir: "desc" });
    // Preset-only sort keys are valid `sort` values too.
    expect(parseMarketQuery("?sort=vendor_profit")?.query).toMatchObject({ sortBy: "vendor_profit", sortDir: "desc" });
  });

  test("a search is kept verbatim, including whitespace and unicode", () => {
    expect(parseMarketQuery("?q=%20Arthas%27%20Tears%20")?.query.search).toBe(" Arthas' Tears ");
    expect(parseMarketQuery("?q=Órfão")?.query.search).toBe("Órfão");
    expect(marketSearch({ query: { ...DEFAULT_CATALOG_QUERY, search: "a&b=c d" }, page: 1 })).toBe("?q=a%26b%3Dc+d");
  });
});

describe("withParam", () => {
  test("sets, replaces, and removes one parameter while keeping the rest", () => {
    expect(withParam("", "range", "24h")).toBe("?range=24h");
    expect(withParam("?range=3d", "range", "24h")).toBe("?range=24h");
    expect(withParam("?a=1&range=3d", "range", null)).toBe("?a=1");
    expect(withParam("?range=3d", "range", null)).toBe("");
    expect(withParam("?x=1", "y", "2")).toBe("?x=1&y=2");
  });
});

describe("chart range and deals tab", () => {
  test.each(["24h", "3d", "7d"] as const)("the chart range %s round-trips through ?range=", (range) => {
    expect(parseChartRange(withParam("", "range", range))).toBe(range);
  });
  test("chart range defaults to 7d", () => {
    expect(parseChartRange("")).toBe("7d");
    expect(parseChartRange("?range=30d")).toBe("7d");
    expect(parseChartRange("?range=7d")).toBe("7d");
  });

  test("chartRangePath anchors to the current path so switching back to 7d clears ?range= under URL resolution", () => {
    const current = "https://example.invalid/item/13468?range=24h";
    const backTo7d = chartRangePath("/item/13468", "?range=24h", "7d");
    expect(backTo7d).toBe("/item/13468");
    const resolved7d = new URL(backTo7d, current);
    expect(resolved7d.pathname).toBe("/item/13468");
    expect(resolved7d.search).toBe("");
    expect(parseChartRange(resolved7d.search)).toBe("7d");

    expect(chartRangePath("/item/13468", "?foo=1&range=3d", "7d")).toBe("/item/13468?foo=1");
    expect(chartRangePath("/item/13468", "", "24h")).toBe("/item/13468?range=24h");
    expect(chartRangePath("/item/13468", "?foo=1&range=24h", "3d")).toBe("/item/13468?foo=1&range=3d");
  });

  test("deals tabs: the default tab needs no parameter, the others do; unknown → default", () => {
    expect(DEALS_TABS).toEqual(["buy_resell", "disenchant", "crafts"]);
    expect(dealsPath("buy_resell")).toBe("/deals");
    expect(dealsPath("crafts")).toBe("/deals?tab=crafts");
    expect(dealsPath("disenchant")).toBe("/deals?tab=disenchant");
    expect(parseDealsTab("")).toBe("buy_resell");
    expect(parseDealsTab("?tab=crafts")).toBe("crafts");
    expect(parseDealsTab("?tab=enchants")).toBe("buy_resell");
    for (const tab of DEALS_TABS) expect(parseDealsTab(dealsPath(tab).replace("/deals", ""))).toBe(tab);
  });
});
