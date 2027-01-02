import { describe, expect, test } from "vitest";
import { CATALOG_QUALITIES, DEFAULT_CATALOG_QUERY, applyPreset, demandSet, type CatalogQuery } from "./market";
import { DEFAULT_CRAFTS_QUERY, type CraftsQuery } from "./crafts";
import { CRAFTS_FILTERS, type CraftsMeta } from "./crafts";
import { DEFAULT_LEVELING_QUERY, type LevelingQuery } from "./leveling";
import type { WowClass } from "./classLeveling";
import { DEALS_TABS, chartRangePath, craftsItemPath, craftsSearch, dealsPath, levelingSearch, marketSearch, parseChartRange, parseCraftsQuery, parseDealsTab, parseLevelingQuery, parseMarketQuery, withParam } from "./url";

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
    expect(roundTrip({ demand: demandSet("MED+") })).toBe("?demand=MED%2B"); // the plus is encoded, so it survives a copy-paste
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
    expect(parseMarketQuery("?preset=instant-buys")?.query).toMatchObject({ demand: [], sortBy: "vendor_profit", sortDir: "desc", preset: "instant-buys" });
    expect(roundTrip({ ...applyPreset(DEFAULT_CATALOG_QUERY, "high-demand"), search: "lotus", starred: true }, 2)).toBe("?q=lotus&starred=1&preset=high-demand&page=2");
    // A stray sort beside a preset loses: the preset's ranking wins, exactly like the page's toggle.
    expect(parseMarketQuery("?preset=top-drops&sort=name&demand=HIGH")?.query).toMatchObject({ sortBy: "delta_pct", sortDir: "asc", demand: ["HIGH", "MED"], preset: "top-drops" });
    // An unknown preset is dropped (not a preset), leaving the plain filters it sat beside.
    expect(parseMarketQuery("?preset=nope&q=lotus")).toEqual({ query: { ...DEFAULT_CATALOG_QUERY, search: "lotus" }, page: 1 });
  });

  test("invalid or unknown values fall back to their defaults instead of failing", () => {
    expect(parseMarketQuery("?kind=bogus&demand=MED%2B%2B&quality=pink&sort=nope&dir=sideways&page=-3&starred=yes&random=1&preset=x")).toEqual({
      query: { ...DEFAULT_CATALOG_QUERY },
      page: 1,
    });
    expect(parseMarketQuery("?demand=high")?.query.demand).toEqual([]); // case matters, like the filter buttons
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
    expect(parseMarketQuery("?sort=fresh_low")?.query).toMatchObject({ sortBy: "fresh_low", sortDir: "asc" }); // the 24 h fresh floor sorts cheapest first, like Min
    // Preset-only sort keys are valid `sort` values too.
    expect(parseMarketQuery("?sort=vendor_profit")?.query).toMatchObject({ sortBy: "vendor_profit", sortDir: "desc" });
  });

  test("a search is kept verbatim, including whitespace and unicode", () => {
    expect(parseMarketQuery("?q=%20Arthas%27%20Tears%20")?.query.search).toBe(" Arthas' Tears ");
    expect(parseMarketQuery("?q=Órfão")?.query.search).toBe("Órfão");
    expect(marketSearch({ query: { ...DEFAULT_CATALOG_QUERY, search: "a&b=c d" }, page: 1 })).toBe("?q=a%26b%3Dc+d");
  });

  test("demand checkbox combinations beyond the three named gates ride in `demand` as a list", () => {
    expect(roundTrip({ demand: ["LOW"] })).toBe("?demand=LOW");
    expect(roundTrip({ demand: ["MED"] })).toBe("?demand=MED");
    expect(roundTrip({ demand: ["HIGH", "LOW"] })).toBe("?demand=HIGH%2CLOW");
    expect(marketSearch({ query: { ...DEFAULT_CATALOG_QUERY, demand: ["LOW", "HIGH"] }, page: 1 })).toBe("?demand=HIGH%2CLOW"); // canonical order, whatever the click order
    expect(marketSearch({ query: { ...DEFAULT_CATALOG_QUERY, demand: ["LOW", "MED"] }, page: 1 })).toBe("?demand=MED%2CLOW");
    expect(marketSearch({ query: { ...DEFAULT_CATALOG_QUERY, demand: ["MED", "HIGH"] }, page: 1 })).toBe("?demand=MED%2B"); // …which is the named gate when it can be
    expect(parseMarketQuery("?demand=LOW")).toEqual({ query: { ...DEFAULT_CATALOG_QUERY, demand: ["LOW"] }, page: 1 });
    expect(parseMarketQuery("?demand=low")).toEqual({ query: DEFAULT_CATALOG_QUERY, page: 1 });
  });

  test("every per-column filter mirrors into compact canonical keys and back; defaults stay off the URL", () => {
    expect(roundTrip({ columns: { verdict: ["GREAT BUY", "GOOD BUY"] } })).toBe("?verdict=GREAT+BUY%2CGOOD+BUY"); // the verdict itself, spaces as `+`
    expect(roundTrip({ columns: { verdict: ["NONE"] } })).toBe("?verdict=NONE");
    expect(roundTrip({ columns: { low30: { min: null, max: 50000 } } })).toBe("?low30_max=50000"); // whole copper
    expect(roundTrip({ columns: { min_price: { min: 10000, max: 25000 } } })).toBe("?min_price_min=10000&min_price_max=25000"); // the sort keys, so they line up with `sort=`
    expect(roundTrip({ columns: { fresh_low: { min: null, max: 560000 } } })).toBe("?fresh_low_max=560000"); // the 24 h fresh floor, whole copper
    expect(roundTrip({ columns: { med7d: { min: 10000, max: null } } })).toBe("?med7d_min=10000"); // the 7d-median column's compact key
    expect(roundTrip({ columns: { vs7d: { min: null, max: -15.5 } } })).toBe("?vs7d_max=-15.5");
    expect(roundTrip({ columns: { buy: { activeNow: true, hasTiming: false, min: null, max: null } } })).toBe("?buy_now=1");
    expect(roundTrip({ columns: { sell: { activeNow: false, hasTiming: true, min: 10, max: null } } })).toBe("?sell_has=1&sell_min=10");
    expect(roundTrip({ columns: { supply: { min: 0, max: null } } })).toBe("?supply_min=0");
    expect(roundTrip({ columns: { sold: { min: 50, max: null } } })).toBe("?sold_min=50");
    expect(roundTrip({ columns: { dos: { min: null, max: 3.5 } } })).toBe("?dos_max=3.5");
    expect(roundTrip({ columns: { relist: { min: 2, max: null } } })).toBe("?relist_min=2");
    // Column params sit before the page, after the classic filters.
    expect(
      marketSearch({ query: { ...DEFAULT_CATALOG_QUERY, search: "lotus", columns: { verdict: ["FAIR"], sold: { min: 50, max: null } } }, page: 3 }),
    ).toBe("?q=lotus&verdict=FAIR&sold_min=50&page=3");
    expect(marketSearch({ query: { ...DEFAULT_CATALOG_QUERY, columns: { verdict: [], sold: { min: null, max: null }, buy: { activeNow: false, hasTiming: false, min: null, max: null } } }, page: 1 })).toBe("");
  });

  test("malformed column params are ignored safely and the canonical URL drops them", () => {
    const state = parseMarketQuery("?verdict=GREAT+BUY,BOGUS&verdict=FAIR&low30_min=5g&low30_max=1.5&min_price_min=-5&buy_now=yes&sell_has=1&supply_min=2.5&dos_max=abc&relist_min=1e5&vs7d_max=-15.5&med7d_max=99999999999999999999&sold_min=NaN&nope=1");
    expect(state?.query.columns).toEqual({ verdict: ["GREAT BUY"], sell: { activeNow: false, hasTiming: true, min: null, max: null }, vs7d: { min: null, max: -15.5 } }); // the first `verdict=` wins, the junk is dropped, no flags on a plain range
    expect(marketSearch(state!)).toBe("?verdict=GREAT+BUY&vs7d_max=-15.5&sell_has=1");
    // A column key with junk only is still a Market URL, just the default view.
    expect(parseMarketQuery("?low30_min=abc")).toEqual({ query: DEFAULT_CATALOG_QUERY, page: 1 });
    expect(parseMarketQuery("?verdict=")).toEqual({ query: DEFAULT_CATALOG_QUERY, page: 1 });
    expect(parseMarketQuery("?demand=HIGH,high")).toEqual({ query: { ...DEFAULT_CATALOG_QUERY, demand: ["HIGH"] }, page: 1 }); // case matters
    // A preset and a column filter can share a URL; parsing keeps both (the page never produces it: a column edit leaves the preset).
    expect(parseMarketQuery("?preset=top-drops&verdict=INSTANT+BUY")).toEqual({ query: { ...applyPreset(DEFAULT_CATALOG_QUERY, "top-drops"), columns: { verdict: ["INSTANT BUY"] } }, page: 1 });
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

describe("parseCraftsQuery / craftsSearch (the /crafts board)", () => {
  const META: CraftsMeta = { professions: ["Alchemy", "Leatherworking"], specs: ["Elemental Leatherworking", "Master Hammersmith"], sources: ["vendor", "drop", "quest", "trainer"] };
  const roundTrip = (patch: Partial<CraftsQuery>) => {
    const query = { ...DEFAULT_CRAFTS_QUERY, ...patch };
    const search = craftsSearch(query);
    expect(search.startsWith("?")).toBe(true);
    expect(parseCraftsQuery(search, META), search).toEqual(query);
    return search;
  };

  test("the default view is the bare `/crafts` in both directions; a URL without a crafts key asks for nothing", () => {
    expect(craftsSearch(DEFAULT_CRAFTS_QUERY)).toBe("");
    expect(parseCraftsQuery("", META)).toBeNull();
    expect(parseCraftsQuery("?", META)).toBeNull();
    expect(parseCraftsQuery("?utm_source=x&tab=crafts", META)).toBeNull();
  });

  test("every top-level control mirrors into the URL and back; the honest defaults stay off it", () => {
    expect(roundTrip({ search: "Devilsaur" })).toBe("?q=Devilsaur");
    expect(roundTrip({ profession: "Leatherworking" })).toBe("?prof=Leatherworking");
    expect(roundTrip({ skillMin: 250, skillMax: 300 })).toBe("?skill_min=250&skill_max=300");
    expect(roundTrip({ skillMin: 275 })).toBe("?skill_min=275");
    expect(roundTrip({ skillMax: 260 })).toBe("?skill_max=260");
    expect(roundTrip({ demand: "high" })).toBe("?demand=high");
    expect(roundTrip({ demand: "all" })).toBe("?demand=all"); // the illiquid opt-in, written; `med+` is the default and is not
    expect(roundTrip({ profitableOnly: false })).toBe("?profit=0"); // only switching it off is written
    expect(roundTrip({ showBop: true })).toBe("?bop=1");
    expect(roundTrip({ spec: "Elemental Leatherworking" })).toBe("?spec=Elemental+Leatherworking");
    expect(roundTrip({ source: "drop" })).toBe("?src=drop");
    expect(roundTrip({ item: 15063 })).toBe("?item=15063");
    expect(roundTrip({ sortBy: "name", sortDir: "asc" })).toBe("?sort=name"); // the column's own first-click direction (asc) is left out
    expect(roundTrip({ sortBy: "name", sortDir: "desc" })).toBe("?sort=name&dir=desc");
    expect(roundTrip({ sortDir: "asc" })).toBe("?dir=asc"); // net profit ascending
    expect(
      roundTrip({ search: "devil", profession: "Leatherworking", skillMin: 250, skillMax: 300, demand: "all", profitableOnly: false, showBop: true, spec: "Elemental Leatherworking", source: "drop", item: 15063, sortBy: "name", sortDir: "desc" }),
    ).toBe("?q=devil&prof=Leatherworking&skill_min=250&skill_max=300&demand=all&profit=0&bop=1&spec=Elemental+Leatherworking&src=drop&item=15063&sort=name&dir=desc");
  });

  test("the per-column header filters ride the same URL with their compact keys", () => {
    expect(CRAFTS_FILTERS.map((f) => f.key)).toEqual(["mat_cost", "sale_price", "profit", "margin", "sold", "dos", "depth", "sell"]);
    expect(roundTrip({ columns: { profit: { min: 10000, max: null } } })).toBe("?profit_min=10000"); // whole copper: ≥ 1g
    expect(roundTrip({ columns: { profit: { min: null, max: 50000 } } })).toBe("?profit_max=50000");
    expect(roundTrip({ columns: { mat_cost: { min: 1, max: 99999 } } })).toBe("?mat_cost_min=1&mat_cost_max=99999");
    expect(roundTrip({ columns: { sale_price: { min: 125000, max: null } } })).toBe("?sale_price_min=125000");
    expect(roundTrip({ columns: { margin: { min: null, max: -5 } } })).toBe("?margin_max=-5");
    expect(roundTrip({ columns: { sold: { min: 12.5, max: null } } })).toBe("?sold_min=12.5");
    expect(roundTrip({ columns: { dos: { min: null, max: 0.5 } } })).toBe("?dos_max=0.5");
    expect(roundTrip({ columns: { depth: { min: 10, max: null } } })).toBe("?depth_min=10");
    expect(roundTrip({ columns: { sell: { activeNow: true, hasTiming: false, min: null, max: null } } })).toBe("?sell_now=1");
    expect(roundTrip({ columns: { sell: { activeNow: false, hasTiming: true, min: null, max: 5 } } })).toBe("?sell_has=1&sell_max=5");
    // The shared header filters (search, profession, skill, spec, source) are the top-level controls' own params; an inactive
    // column value never reaches the URL.
    const inactive = { ...DEFAULT_CRAFTS_QUERY, skillMin: 250, skillMax: 300, columns: { profit: { min: null, max: null }, sell: { activeNow: false, hasTiming: false, min: null, max: null } } };
    expect(craftsSearch(inactive)).toBe("?skill_min=250&skill_max=300");
    expect(parseCraftsQuery("?skill_min=250&skill_max=300", META)?.columns).toEqual({});
  });

  test("invalid or unknown values fall back to their defaults instead of failing", () => {
    expect(parseCraftsQuery("?prof=Necromancy&skill_min=-5&skill_max=1.5&demand=ALL&profit=no&bop=true&spec=Dragonscale+Leatherworking&src=fishing&item=abc&sort=nope&dir=sideways", META)).toEqual({ ...DEFAULT_CRAFTS_QUERY, skillMin: null });
    expect(parseCraftsQuery("?skill_min=0&skill_max=0", META)).toMatchObject({ skillMin: 0, skillMax: 0 });
    expect(parseCraftsQuery("?skill_min=1e5&item=0&item=1.0", META)).toMatchObject({ skillMin: null, item: null });    expect(parseCraftsQuery("?item=15063", META)?.item).toBe(15063);
    expect(parseCraftsQuery("?q=%20Rugged%20Leather%20", META)?.search).toBe(" Rugged Leather "); // kept verbatim
    expect(parseCraftsQuery("?q=Órfão", META)?.search).toBe("Órfão");
    expect(parseCraftsQuery("?sort=name", META)).toMatchObject({ sortBy: "name", sortDir: "asc" });
    expect(parseCraftsQuery("?sort=depth", META)).toMatchObject({ sortBy: "depth", sortDir: "desc" });
    expect(parseCraftsQuery("?profit=1", META)?.profitableOnly).toBe(true); // anything but `0` is the default
    expect(parseCraftsQuery("?bop=0", META)?.showBop).toBe(false);
    // Junk column params are dropped and never re-emitted.
    const state = parseCraftsQuery("?profit_min=5g&profit_max=1.5&depth_min=2.5&sell_now=yes&sold_min=NaN&nope=1&margin_max=-15.5", META)!;
    expect(state.columns).toEqual({ margin: { min: null, max: -15.5 } });
    expect(craftsSearch(state)).toBe("?margin_max=-15.5");
    expect(parseCraftsQuery("?profit_min=abc", META)).toEqual(DEFAULT_CRAFTS_QUERY); // a column key with junk only is still a crafts URL
  });

  test("the Item Detail badge links to the recipes that craft or use its item", () => {
    expect(craftsItemPath(15063)).toBe("/crafts?item=15063");
    expect(parseCraftsQuery(craftsItemPath(15063).replace("/crafts", ""), META)).toEqual({ ...DEFAULT_CRAFTS_QUERY, item: 15063 });
  });

  test("a specialization the picked profession does not have is dropped once each profession's own are known; every profession shown keeps any", () => {
    const specsOf = (profession: string): readonly string[] => (profession === "Leatherworking" ? ["Elemental Leatherworking"] : []);
    expect(parseCraftsQuery("?prof=Alchemy&spec=Elemental+Leatherworking", META, specsOf)).toMatchObject({ profession: "Alchemy", spec: null });
    expect(parseCraftsQuery("?prof=Leatherworking&spec=Elemental+Leatherworking", META, specsOf)).toMatchObject({ profession: "Leatherworking", spec: "Elemental Leatherworking" });
    expect(parseCraftsQuery("?prof=Leatherworking&spec=Master+Hammersmith", META, specsOf)).toMatchObject({ profession: "Leatherworking", spec: null });
    expect(parseCraftsQuery("?spec=Master+Hammersmith", META, specsOf)?.spec).toBe("Master Hammersmith"); // all professions: any spec narrows
    expect(parseCraftsQuery("?prof=Alchemy&spec=Elemental+Leatherworking", META)?.spec).toBe("Elemental Leatherworking"); // without the scope: the table's spec is kept
    expect(craftsSearch(parseCraftsQuery("?prof=Alchemy&spec=Master+Hammersmith", META, specsOf)!)).toBe("?prof=Alchemy"); // the stale spec is not written back
  });
});

describe("parseLevelingQuery / levelingSearch", () => {
  const META: CraftsMeta = { professions: ["Alchemy", "Leatherworking", "Blacksmithing"], specs: ["Elemental Leatherworking", "Master Hammersmith"], sources: ["trainer", "vendor", "drop", "quest"] };
  const DEFAULT_PROFESSION = "Alchemy";
  const roundTrip = (patch: Partial<LevelingQuery>) => {
    const query = { ...DEFAULT_LEVELING_QUERY, profession: DEFAULT_PROFESSION, ...patch };
    const search = levelingSearch(query, META, DEFAULT_PROFESSION);
    expect(search.startsWith("?")).toBe(true);
    expect(parseLevelingQuery(search, META, DEFAULT_PROFESSION), search).toEqual(query);
    return search;
  };

  test("the default plan (the first profession, skill 1–300, net of resale, any pattern) is the bare `/leveling`", () => {
    expect(levelingSearch({ ...DEFAULT_LEVELING_QUERY, profession: DEFAULT_PROFESSION }, META, DEFAULT_PROFESSION)).toBe("");
    expect(parseLevelingQuery("", META, DEFAULT_PROFESSION)).toBeNull();
    expect(parseLevelingQuery("?utm_source=x", META, DEFAULT_PROFESSION)).toBeNull();
  });

  test("the captain's shareable link round-trips: profession, skill bounds, objective, pattern sources, spec, toggles, skipped recipes", () => {
    expect(roundTrip({ profession: "Alchemy", from: 150, to: 225, mode: "net" })).toBe("?from=150&to=225");
    expect(roundTrip({ profession: "Leatherworking", from: 150, to: 225 })).toBe("?prof=Leatherworking&from=150&to=225");
    expect(roundTrip({ mode: "mat_cost" })).toBe("?mode=mat_cost");
    expect(roundTrip({ sources: ["trainer", "drop"] })).toBe("?src=trainer%2Cdrop");
    expect(levelingSearch({ ...DEFAULT_LEVELING_QUERY, profession: "Leatherworking", sources: ["drop", "trainer"] }, META, DEFAULT_PROFESSION)).toBe("?prof=Leatherworking&src=trainer%2Cdrop"); // the payload's own order, however they were ticked
    expect(roundTrip({ spec: "Elemental Leatherworking" })).toBe("?spec=Elemental+Leatherworking");
    expect(roundTrip({ excludeBop: true })).toBe("?nobop=1");
    expect(roundTrip({ includeCooldowns: true })).toBe("?cd=1");
    // Skipped recipes are written sorted, so the URL is canonical whatever order they were skipped in.
    expect(levelingSearch({ ...DEFAULT_LEVELING_QUERY, profession: DEFAULT_PROFESSION, skip: [11, 6] }, META, DEFAULT_PROFESSION)).toBe("?skip=6%2C11");
    expect(parseLevelingQuery("?skip=6%2C11", META, DEFAULT_PROFESSION)?.skip).toEqual([6, 11]);
    expect(roundTrip({ profession: "Blacksmithing", from: 1, to: 265, mode: "mat_cost", sources: ["trainer"], spec: null, excludeBop: true, includeCooldowns: true, skip: [1] })).toBe(
      "?prof=Blacksmithing&to=265&mode=mat_cost&src=trainer&nobop=1&cd=1&skip=1",
    );
  });

  test("invalid or unknown values fall back to their defaults instead of failing", () => {
    expect(parseLevelingQuery("?prof=Necromancy&from=-5&to=1.5&mode=cheapest&src=fishing%2Ctrainer%2Ctrainer&spec=Dragonscale&nobop=true&cd=0&skip=abc%2C-1%2C7%2C7", META, DEFAULT_PROFESSION)).toEqual({
      ...DEFAULT_LEVELING_QUERY,
      profession: DEFAULT_PROFESSION,
      sources: ["trainer"], // the junk source is dropped, the duplicate collapses
      skip: [7],
    });
    expect(parseLevelingQuery("?from=0&to=999999", META, DEFAULT_PROFESSION)).toMatchObject({ from: 1, to: 999 });
    expect(parseLevelingQuery("?from=200&to=0", META, DEFAULT_PROFESSION)).toMatchObject({ from: 200, to: 1 });
    expect(parseLevelingQuery("?from=300&to=150", META, DEFAULT_PROFESSION)).toMatchObject({ from: 300, to: 150 }); // never swapped in the URL: the planner runs low → high
    expect(parseLevelingQuery("?skip=9999999999999999999999", META, DEFAULT_PROFESSION)?.skip).toEqual([]);
    const parsedSkip = parseLevelingQuery("?skip=7%2C9999999999999999999999", META, DEFAULT_PROFESSION)!;
    expect(parsedSkip.skip).toEqual([7]);
    expect(levelingSearch(parsedSkip, META, DEFAULT_PROFESSION)).toBe("?skip=7");
    expect(parseLevelingQuery("?prof=", META, DEFAULT_PROFESSION)?.profession).toBe(DEFAULT_PROFESSION);
    expect(parseLevelingQuery("?nope=1", META, DEFAULT_PROFESSION)).toBeNull(); // no leveling key at all: nothing asked for
    expect(parseLevelingQuery("?prof=Necromancy", META, DEFAULT_PROFESSION)).toEqual({ ...DEFAULT_LEVELING_QUERY, profession: DEFAULT_PROFESSION }); // a leveling key with junk only is still a leveling URL
    expect(parseLevelingQuery("?prof=Alchemy", { professions: [], specs: [], sources: [] }, "Cooking")).toEqual({ ...DEFAULT_LEVELING_QUERY, profession: "Cooking" });
  });

  test("the class round-trips canonically: any case is read and written back as the canonical name, an unknown or empty one is dropped, and it sits beside the specialization", () => {
    expect(DEFAULT_LEVELING_QUERY.wowClass).toBeNull();
    expect(roundTrip({ profession: "Leatherworking", wowClass: "Paladin" })).toBe("?prof=Leatherworking&class=Paladin");
    for (const wowClass of ["Warrior", "Hunter", "Rogue", "Shaman", "Druid", "Mage", "Warlock", "Priest"]) expect(roundTrip({ wowClass: wowClass as WowClass })).toBe(`?class=${wowClass}`);
    expect(levelingSearch({ ...DEFAULT_LEVELING_QUERY, profession: "Blacksmithing", spec: "Master Hammersmith", wowClass: "Shaman", excludeBop: true }, META, DEFAULT_PROFESSION)).toBe(
      "?prof=Blacksmithing&spec=Master+Hammersmith&class=Shaman&nobop=1",
    );
    // Shared links in any case: read, canonicalized, and rewritten.
    for (const [shared, canonical] of [["?class=paladin", "?class=Paladin"], ["?class=%20MAGE%20", "?class=Mage"], ["?prof=Blacksmithing&class=DRUID", "?prof=Blacksmithing&class=Druid"]] as const) {
      const parsed = parseLevelingQuery(shared, META, DEFAULT_PROFESSION)!;
      expect(parsed.wowClass, shared).toBe(canonical.split("class=")[1]);
      expect(levelingSearch(parsed, META, DEFAULT_PROFESSION), shared).toBe(canonical);
    }
    for (const junk of ["?class=bogus", "?class=", "?class=Death+Knight", "?class=0"]) {
      // A leveling key with junk only is still a leveling URL: the default plan, rewritten to the bare `/leveling`.
      expect(parseLevelingQuery(junk, META, DEFAULT_PROFESSION), junk).toEqual({ ...DEFAULT_LEVELING_QUERY, profession: DEFAULT_PROFESSION });
    }
    expect(parseLevelingQuery("?prof=Leatherworking&class=warlock&spec=nope", META, DEFAULT_PROFESSION)).toEqual({ ...DEFAULT_LEVELING_QUERY, profession: "Leatherworking", wowClass: "Warlock" });
  });

  test("a specialization the profession does not have is dropped from the URL once each profession's own are known, and is not written back", () => {
    const specsOf = (profession: string): readonly string[] => ({ Leatherworking: ["Elemental Leatherworking"], Blacksmithing: ["Master Hammersmith"] })[profession] ?? [];
    // Alchemy has none: a spec beside it, or on the bare default plan, is junk like an unknown value.
    expect(parseLevelingQuery("?prof=Alchemy&spec=Elemental+Leatherworking", META, DEFAULT_PROFESSION, specsOf)).toMatchObject({ profession: "Alchemy", spec: null });
    expect(parseLevelingQuery("?spec=Master+Hammersmith", META, DEFAULT_PROFESSION, specsOf)).toEqual({ ...DEFAULT_LEVELING_QUERY, profession: DEFAULT_PROFESSION });
    // A profession's own spec stays; another profession's does not.
    expect(parseLevelingQuery("?prof=Leatherworking&spec=Elemental+Leatherworking", META, DEFAULT_PROFESSION, specsOf)).toMatchObject({ profession: "Leatherworking", spec: "Elemental Leatherworking" });
    expect(parseLevelingQuery("?prof=Leatherworking&spec=Master+Hammersmith", META, DEFAULT_PROFESSION, specsOf)).toMatchObject({ profession: "Leatherworking", spec: null });
    expect(parseLevelingQuery("?prof=Blacksmithing&spec=Master+Hammersmith", META, DEFAULT_PROFESSION, specsOf)).toMatchObject({ profession: "Blacksmithing", spec: "Master Hammersmith" });
    // Without the scope the table's spec is kept, whatever the profession: the writer's round trip needs nothing else.
    expect(parseLevelingQuery("?prof=Alchemy&spec=Master+Hammersmith", META, DEFAULT_PROFESSION)?.spec).toBe("Master Hammersmith");
    expect(levelingSearch(parseLevelingQuery("?prof=Alchemy&spec=Master+Hammersmith", META, DEFAULT_PROFESSION, specsOf)!, META, DEFAULT_PROFESSION)).toBe("");
  });
});
