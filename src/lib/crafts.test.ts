import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { catalogItems, type CraftsPayload } from "../types/ah";
import {
  CRAFTS_FILTERS,
  DEFAULT_CRAFTS_QUERY,
  UNKNOWN,
  ahCut,
  buildCraftRows,
  craftChips,
  CRAFT_CSV_HEADER,
  CRAFT_REAGENT_CSV_HEADER,
  craftAuctionatorLines,
  craftCsvRows,
  craftItemRole,
  craftName,
  craftReagentCsvRows,
  craftShoppingListText,
  craftSourceLabel,
  craftsColumns,
  craftsForItem,
  depthCap,
  dosDays,
  filterCrafts,
  grossSale,
  hasProvenDemand,
  marginPct,
  netProfit,
  openCraftsGates,
  reagentCost,
  resetCraftsFilters,
  sellHour,
  sellPct,
  setCraftFilter,
  skillBand,
  soldPerDay,
  sortCrafts,
  type CraftRow,
  type CraftsQuery,
} from "./crafts";
import { parseBoundInput } from "./columnFilters";

const PAYLOAD = JSON.parse(readFileSync(new URL("../../fixtures/crafts.json", import.meta.url), "utf8")) as CraftsPayload;
const CATALOG = catalogItems(JSON.parse(readFileSync(new URL("../../fixtures/catalog.json", import.meta.url), "utf8")));
const META = { professions: PAYLOAD.professions, specs: PAYLOAD.specs, sources: PAYLOAD.sources };
const ROWS = buildCraftRows(PAYLOAD, CATALOG);
const byOutput = (id: number): CraftRow => {
  const row = ROWS.find((r) => r.outputItemId === id);
  if (!row) throw new Error(`no recipe for ${id}`);
  return row;
};
const output = (rows: CraftRow[]) => rows.map((r) => r.outputItemId);
/** The board as the page shows it: the gates, the filters, then the query's sort (net profit, best first, by default). */
const run = (patch: Partial<CraftsQuery> = {}, rows: CraftRow[] = ROWS, nowUtcHour = 12) => {
  const query = { ...DEFAULT_CRAFTS_QUERY, ...patch };
  return output(sortCrafts(filterCrafts(rows, query, META, nowUtcHour), META, { key: query.sortBy, dir: query.sortDir }));
};
const BEST = [15060, 15063, 15872, 12361, 15407]; // Living Leggings, Devilsaur Gauntlets, Skeleton Key, Arcanite Bar, Cured Rugged Hide

describe("buildCraftRows: the payload joined with the catalog", () => {
  test("names, quality, icons and reagent names come from the catalog by item id; a missing item joins as null", () => {
    const devilsaur = byOutput(15063);
    expect(devilsaur.name).toBe("Devilsaur Gauntlets");
    expect(devilsaur.quality).toBe("RARE");
    expect(devilsaur.icon).toBe("134927");
    expect(devilsaur.profession).toBe("Leatherworking");
    expect(devilsaur.req).toBe(290);
    expect([devilsaur.yellow, devilsaur.green, devilsaur.gray]).toEqual([315, 340, 365]);
    expect(devilsaur.category).toBe("Armor");
    expect(devilsaur.itemLevel).toBe(58);
    expect(devilsaur.patternId).toBe(15758);
    expect(devilsaur.sources).toEqual(["drop"]);
    expect(devilsaur.spec).toBe("");
    expect(devilsaur.boe).toBe(1);
    expect(devilsaur.outputQty).toBe(1);
    expect(devilsaur.reagents.map((r) => [r.itemId, r.name, r.qty, r.unitPrice, r.source])).toEqual([
      [8170, "Rugged Leather", 40, 2, "ah"],
      [15407, "Cured Rugged Hide", 4, 5062, "subcraft"],
      [14227, "Ironweb Spider Silk", 4, 32000, "ah"],
      [14341, "Rugged Thread", 1, 5000, "vendor"],
    ]);
    // An output the catalog does not carry: the recipe's own quality int, no icon, `Item #<id>` as the name.
    const widget = byOutput(15993);
    expect(widget.name).toBeNull();
    expect(craftName(widget)).toBe("Item #15993");
    expect(widget.quality).toBe("UNCOMMON");
    expect(widget.icon).toBeNull();
    expect(widget.reagents[0]!.name).toBe("Thorium Bar");
    expect(widget.reagents[1]!.name).toBeNull(); // Runecloth is not in the catalog either
  });

  test("every -1 in the payload stays UNKNOWN: an unsolved recipe, the unverified custom item, an unknown deposit", () => {
    const jerky = byOutput(117);
    expect([jerky.matCost, jerky.salePrice, jerky.deposit, jerky.netProfit, jerky.marginX10]).toEqual([UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN]);
    expect(jerky.demand).toBeNull();
    expect([jerky.soldDayX10, jerky.dosX10, jerky.sellHour, jerky.sellPctX10, jerky.depthCap]).toEqual([UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN]);
    expect(jerky.reagents).toEqual([{ itemId: 4316, qty: 1, unitPrice: UNKNOWN, source: null, name: null, icon: null }]);
    const custom = byOutput(9375);
    expect(custom.boe).toBe(-1);
    expect(custom.deposit).toBe(UNKNOWN);
    expect(custom.netProfit).toBe(242418); // priced without the deposit, exactly as the exporter computed it
    expect(custom.demand).toBe("LOW");
    expect(custom.sources).toEqual(["quest"]);
    expect(custom.spec).toBe("Tribal Leatherworking");
    expect(custom.spellId).toBe(UNKNOWN);
    expect(craftName(custom)).toBe("Item #9375");
    expect(byOutput(15472).boe).toBe(0);
  });

  test("a misaligned or short eval array degrades to unknown instead of throwing", () => {
    const broken: CraftsPayload = { ...PAYLOAD, eval: [] };
    const rows = buildCraftRows(broken, CATALOG);
    expect(rows).toHaveLength(PAYLOAD.recipes.length);
    expect(rows.every((row) => row.netProfit === UNKNOWN && row.reagents.every((r) => r.unitPrice === UNKNOWN))).toBe(true);
    expect(buildCraftRows({ ...PAYLOAD, mat_sources: undefined as never }, CATALOG)[10]!.reagents[1]!.source).toBe("subcraft"); // the contract's own table stands in
    expect(buildCraftRows({ ...PAYLOAD, mat_sources: ["ah"] as never }, CATALOG)[10]!.reagents[1]!.source).toBeNull(); // an index with no table
    expect(buildCraftRows({ ...PAYLOAD, sources: undefined as never }, CATALOG)[10]!.sources).toEqual([]);
    const unknownMaskRecipe: CraftsPayload["recipes"][number] = [...PAYLOAD.recipes[10]!];
    unknownMaskRecipe[13] = UNKNOWN;
    const zeroMaskRecipe: CraftsPayload["recipes"][number] = [...PAYLOAD.recipes[10]!];
    zeroMaskRecipe[13] = 0;
    const maskedRows = buildCraftRows({ ...PAYLOAD, recipes: [unknownMaskRecipe, zeroMaskRecipe], eval: [PAYLOAD.eval[10]!, PAYLOAD.eval[10]!] }, CATALOG);
    expect(maskedRows[0]!.sources).toEqual([]);
    expect(maskedRows[1]!.sources).toEqual([]);
    expect(run({ source: "drop" }, maskedRows)).toEqual([]);
    expect(ROWS.map((r) => r.index)).toEqual(PAYLOAD.recipes.map((_, i) => i));
  });

  test("the tenths and the derived money read back as numbers", () => {
    const devilsaur = byOutput(15063);
    expect(marginPct(devilsaur)).toBe(161.8);
    expect(soldPerDay(devilsaur)).toBe(6.2);
    expect(dosDays(devilsaur)).toBe(2.3);
    expect(sellHour(devilsaur)).toBe(19);
    expect(sellPct(devilsaur)).toBe(8.1);
    expect(depthCap(devilsaur)).toBe(24); // the scarcest AH-bought reagent: 96 Ironweb Spider Silk ÷ 4
    expect(grossSale(devilsaur)).toBe(Math.floor(425000 * 0.95));
    expect(ahCut(devilsaur)).toBe(425000 - Math.floor(425000 * 0.95));
    expect(reagentCost(devilsaur.reagents[1]!)).toBe(4 * 5062);
    expect(devilsaur.deposit).toBe(2340); // floor(11701 × 0.20): the expected forfeited 8 h deposit
    expect(devilsaur.matCost).toBe(80 + 4 * 5062 + 4 * 32000 + 5000);
    // Unknown values read as null, never as a number.
    const jerky = byOutput(117);
    expect([netProfit(jerky), marginPct(jerky), soldPerDay(jerky), dosDays(jerky), sellHour(jerky), sellPct(jerky), depthCap(jerky), grossSale(jerky), ahCut(jerky)]).toEqual([null, null, null, null, null, null, null, UNKNOWN, UNKNOWN]);
    expect(reagentCost(jerky.reagents[0]!)).toBe(UNKNOWN);
    // Signed -1 values on a priced recipe are real losses (-1c, -0.1%), not UNKNOWN; zero matCost leaves margin null; sellPct needs both sellHour and sellPctX10.
    const minusOne: CraftRow = { ...byOutput(8170), matCost: 2, salePrice: 2, netProfit: -1, marginX10: -1 };
    expect(netProfit(minusOne)).toBe(-1);
    expect(marginPct(minusOne)).toBe(-0.1);
    expect(netProfit({ ...minusOne, matCost: 0 })).toBe(-1);
    expect(marginPct({ ...minusOne, matCost: 0 })).toBeNull();
    expect(netProfit({ ...minusOne, matCost: UNKNOWN })).toBeNull();
    expect(netProfit({ ...minusOne, salePrice: UNKNOWN })).toBeNull();
    expect(sellPct({ ...devilsaur, sellHour: UNKNOWN, sellPctX10: 50 })).toBeNull();
    expect(sellPct({ ...devilsaur, sellHour: 19, sellPctX10: UNKNOWN })).toBeNull();
    // A quantity above one scales the gross, never the unit sale price.
    const five = { ...byOutput(12361), outputQty: 5 };
    expect(grossSale(five)).toBe(Math.floor(125000 * 0.95) * 5);
  });

  test("skill bands, source labels, proven demand, and the item's role", () => {
    expect(skillBand(250, 275, 300, 325, 249)).toBeNull();
    expect(skillBand(250, 275, 300, 325, 250)).toBe("orange");
    expect(skillBand(250, 275, 300, 325, 274)).toBe("orange");
    expect(skillBand(250, 275, 300, 325, 275)).toBe("yellow");
    expect(skillBand(250, 275, 300, 325, 300)).toBe("green");
    expect(skillBand(250, 275, 300, 325, 325)).toBe("gray");
    expect(skillBand(UNKNOWN, 275, 300, 325, 300)).toBeNull();
    expect([craftSourceLabel("trainer"), craftSourceLabel("favor"), craftSourceLabel("fish"), craftSourceLabel("Whatever")]).toEqual(["Trainer", "Favor", "Fishing", "Whatever"]);
    expect(hasProvenDemand(byOutput(15063))).toBe(true);
    expect(hasProvenDemand(byOutput(15472))).toBe(false); // LOW
    expect(hasProvenDemand(byOutput(9375))).toBe(false); // LOW, no sales
    expect(hasProvenDemand(byOutput(117))).toBe(false); // unknown
    expect(craftItemRole(byOutput(15407), 15407)).toBe("output");
    expect(craftItemRole(byOutput(15063), 15407)).toBe("reagent");
    expect(craftItemRole(byOutput(15063), 13468)).toBeNull();
  });
});

describe("the honest default view", () => {
  test("BoP, unpriced, illiquid and unprofitable recipes are hidden; what is left ranks by net profit", () => {
    expect(run()).toEqual(BEST);
    const hidden = new Set([117, 0, 15993, 14529, 8170, 15472, 9375, 14047]);
    expect(output(ROWS).filter((id) => hidden.has(id))).toHaveLength(8);
  });

  test("the demand bar: High keeps only HIGH; All includes the illiquid (and the unpriced, once profitable-only is off)", () => {
    expect(run({ demand: "high" })).toEqual(BEST);
    const med = { ...byOutput(15407), demand: "MED" as const };
    const rest = ROWS.filter((r) => r.outputItemId !== 15407);
    expect(run({ demand: "high" }, [...rest, med])).not.toContain(15407);
    expect(run({ demand: "med+" }, [...rest, med])).toContain(15407);
    expect(run({ demand: "all" })).toEqual([15060, 15063, 9375, 15872, 12361, 15407]); // the unverified LOW custom item shows at its paper net
    // then the break-even and the unsolved (the eight specialization rows included), unknown last
    expect(run({ demand: "all", profitableOnly: false })).toEqual([15060, 15063, 9375, 15872, 12361, 15407, 8170, 117, 0, 15993, 14529, 14047, 12400, 12401, 12402, 12403, 12404, 16000, 16001, 15064]);
    // Outside `all`, a MED output with no confident sale is still illiquid.
    const noSales = { ...byOutput(15407), soldDayX10: UNKNOWN };
    expect(run({}, [noSales])).toEqual([]);
    expect(run({ demand: "all" }, [noSales])).toEqual([15407]);
    expect(run({ demand: "all" }, [{ ...byOutput(117), salePrice: 500, netProfit: UNKNOWN }])).toEqual([]); // net unknown ≠ profitable
    expect(run({ demand: "all", profitableOnly: false }, [{ ...byOutput(117), salePrice: 500, netProfit: UNKNOWN }])).toEqual([117]);
  });

  test("the toggles: Show BoP and profitable-only", () => {
    expect(run({ showBop: true })).toEqual(BEST); // Charger's Belt is also LOW and a loss, so it stays hidden
    expect(run({ showBop: true, demand: "all", profitableOnly: false }).slice(0, 8)).toEqual([15060, 15063, 9375, 15872, 12361, 15407, 8170, 15472]); // then the break-even conversion, then the loss-making BoP belt
    expect(run({ profitableOnly: false })).toEqual([15060, 15063, 15872, 12361, 15407, 8170]); // the break-even Rugged Leather conversion appears, last
    expect(run({ demand: "all", profitableOnly: false })).not.toContain(15472);
  });
});

describe("the top-level filters", () => {
  test("profession and the skill interval on req (250–300 for a 300/300 Leatherworker)", () => {
    expect(run({ profession: "Leatherworking" })).toEqual([15060, 15063, 15407]);
    expect(run({ profession: "Alchemy" })).toEqual([12361]);
    expect(run({ profession: "Tailoring" })).toEqual([]); // only an unsolved recipe
    expect(run({ skillMin: 250, skillMax: 300 })).toEqual(BEST);
    expect(run({ profession: "Leatherworking", skillMin: 250, skillMax: 300 })).toEqual([15060, 15063, 15407]);
    expect(run({ profession: "Leatherworking", skillMin: 275, skillMax: 300 })).toEqual([15060, 15063]);
    expect(run({ profession: "Leatherworking", skillMin: 290 })).toEqual([15063]);
    expect(run({ profession: "Leatherworking", skillMax: 260 })).toEqual([15407]);
    expect(run({ skillMin: 291 })).toEqual([]);
    // An unknown req never matches an interval.
    expect(run({ skillMax: 300 }, [{ ...byOutput(15063), req: UNKNOWN }])).toEqual([]);
  });

  test("specialization and pattern source come from the payload's own tables", () => {
    expect(META.specs).toEqual(["Elemental Leatherworking", "Tribal Leatherworking", "Dragonscale Leatherworking", "Armorsmith", "Weaponsmith", "Master Axesmith", "Master Swordsmith", "Master Hammersmith", "Goblin Engineer", "Gnomish Engineer"]);
    expect(run({ spec: "Elemental Leatherworking" })).toEqual([15060]);
    expect(run({ spec: "Tribal Leatherworking" })).toEqual([]); // the unverified item is LOW: hidden until `all`
    expect(run({ spec: "Tribal Leatherworking", demand: "all" })).toEqual([9375]);
    expect(run({ spec: "Weaponsmith" })).toEqual([]); // the one Weaponsmith recipe is unsolved: hidden until the gates open
    expect(run({ spec: "Weaponsmith", demand: "all", profitableOnly: false })).toEqual([12401]);
    expect(run({ source: "drop" })).toEqual([15060, 15063]);
    expect(run({ source: "quest" })).toEqual([]);
    expect(run({ source: "quest", demand: "all" })).toEqual([9375]);
    expect(run({ source: "trainer" })).toEqual([15872, 12361, 15407]);
    // The production encoding: the standard trainer-taught recipes carry `pattern_id -1, source_mask 0` (the Belt, the Skeleton Key, the Arcanite Bar…
    // and the unsolved specialization rows) and the board reads them as Trainer like the one row on the explicit bit (Cured Rugged Hide).
    expect([byOutput(15472).sources, byOutput(15872).sources, byOutput(12400).sources, byOutput(15407).sources]).toEqual([["trainer"], ["trainer"], ["trainer"], ["trainer"]]);
    expect(run({ source: "trainer", demand: "all", profitableOnly: false, showBop: true })).toEqual([15872, 12361, 15407, 8170, 15472, 117, 0, 15993, 14529, 14047, 12400, 12401, 12402, 12403, 12404, 16000, 15064]);
    // A pattern item whose source the export never listed is not trainer-taught: it matches no source filter and exports as an unknown source with its pattern id.
    const gnomish = byOutput(16001);
    expect([gnomish.patternId, gnomish.sources, gnomish.spec]).toEqual([18600, [], "Gnomish Engineer"]);
    expect(run({ demand: "all", profitableOnly: false })).toContain(16001);
    for (const source of ["trainer", "drop", "vendor", "quest"]) expect(run({ source, demand: "all", profitableOnly: false }), source).not.toContain(16001);
    expect(craftCsvRows([gnomish]).map((row) => row.slice(8, 12))).toEqual([["Gnomish Engineer", null, 18600, "BoE"]]);
    // A pattern with several sources matches any of them.
    expect(run({ source: "drop" }, [{ ...byOutput(12361), sources: ["trainer", "drop"] }])).toEqual([12361]);
    expect(run({ source: "vendor" }, [{ ...byOutput(12361), sources: [] }])).toEqual([]);
  });

  test("?item=<id>: the recipes that craft it or use it as a reagent", () => {
    expect(run({ item: 15063 })).toEqual([15063]);
    expect(run({ item: 15407 })).toEqual([15060, 15063, 15407]); // crafted by Cured Rugged Hide, used by Devilsaur Gauntlets and Living Leggings
    expect(run({ item: 15407, demand: "all" })).toEqual([15060, 15063, 9375, 15407]);
    expect(run({ item: 8170 })).toEqual([15060, 15063]); // Rugged Leather: its own conversion is break-even
    expect(run({ item: 13468 })).toEqual([]); // Black Lotus is in no recipe
  });

  test("the search matches the output name, the item ID, or any reagent name", () => {
    expect(run({ search: "  devil " })).toEqual([15063]);
    expect(run({ search: "LEGGINGS" })).toEqual([15060]);
    expect(run({ search: "15063" })).toEqual([15063]);
    expect(run({ search: "#15063" })).toEqual([15063]);
    expect(run({ search: "15" })).toEqual([15060, 15063, 15872, 15407]); // id prefix, like the Market
    expect(run({ search: "essence" })).toEqual([15060]); // Essence of Water is a reagent
    expect(run({ search: "14227" })).toEqual([15063]); // Ironweb Spider Silk by id
    expect(run({ search: "rugged thread" })).toEqual([15060, 15063, 15407]);
    expect(run({ search: "nothing matches this" })).toEqual([]);
    expect(run({ search: "9375" }, [byOutput(9375)])).toEqual([]); // found by its `Item #9375` name, but still hidden by the demand gate
    expect(run({ search: "9375", demand: "all" }, [byOutput(9375)])).toEqual([9375]);
  });
});

describe("per-column header filters and sort", () => {
  test("every column sorts and explains itself; the URL-backed filters are the ones without a top-level control", () => {
    for (const column of craftsColumns(META)) {
      expect(column.sort, column.key).toBeTruthy();
      expect(column.hint, column.key).toBeTruthy();
    }
    expect(craftsColumns(META).map((c) => c.label)).toEqual(["Craft", "Profession", "Skill", "Mat Cost", "Sale Price", "Net Profit", "Margin", "Demand", "Sold/day", "DoS", "Depth Cap", "Best Sell", "Spec", "Source", "Reagents"]);
    expect(craftsColumns(META).find((c) => c.key === "name")!.primary).toBe(true);
    expect(CRAFTS_FILTERS.map((f) => f.key)).toEqual(["mat_cost", "sale_price", "profit", "margin", "sold", "dos", "depth", "sell"]);
    const options = (key: string) => {
      const filter = craftsColumns(META).flatMap((c) => c.filters ?? []).find((f) => f.key === key)!;
      return filter.type === "select" ? filter.options.map((o) => o.label) : null;
    };
    expect(options("profession")).toEqual(["Alchemy", "Blacksmithing", "Cooking", "Enchanting", "Engineering", "First Aid", "Leatherworking", "Tailoring"]);
    expect(options("spec")).toEqual(["Elemental Leatherworking", "Tribal Leatherworking", "Dragonscale Leatherworking", "Armorsmith", "Weaponsmith", "Master Axesmith", "Master Swordsmith", "Master Hammersmith", "Goblin Engineer", "Gnomish Engineer"]);
    expect(options("source")).toEqual(["Vendor", "Drop", "Quest", "Trainer", "Favor", "Crafted", "Fishing"]);
    const noSpecsCol = craftsColumns({ ...META, specs: [] }).find((c) => c.key === "spec")!;
    expect(noSpecsCol.filters).toBeUndefined();
    expect(noSpecsCol.sort).toBeTruthy();
    const bsSpecFilter = craftsColumns({ ...META, specs: ["Armorsmith", "Weaponsmith"] }).find((c) => c.key === "spec")!.filters?.[0];
    expect(bsSpecFilter?.type === "select" ? bsSpecFilter.options.map((o) => o.value) : null).toEqual(["Armorsmith", "Weaponsmith"]);
    expect(output(filterCrafts(ROWS, { ...DEFAULT_CRAFTS_QUERY, spec: "Elemental Leatherworking" }, { ...META, specs: [] }, 12))).toEqual([15060]);
  });

  test("money, percent, counts, depth and the sell window narrow on top of the gates", () => {
    expect(run({ columns: { profit: { min: 10000, max: null } } })).toEqual([15060, 15063, 15872]);
    expect(run({ columns: { profit: { min: null, max: 10000 } } })).toEqual([12361, 15407]);
    expect(run({ columns: { margin: { min: null, max: 20 } } })).toEqual([15872, 12361, 15407]);
    expect(run({ columns: { sold: { min: 100, max: null } } })).toEqual([15872, 15407]); // 114.8 and 480.5 a day, net order
    expect(run({ columns: { depth: { min: null, max: 30 } } })).toEqual([15063]);
    expect(run({ columns: { dos: { min: null, max: 0.5 } } })).toEqual([15872]);
    expect(run({ columns: { mat_cost: { min: null, max: 100000 } } })).toEqual([15407]);
    expect(run({ columns: { mat_cost: { min: 100000, max: null } } })).toEqual([15060, 15063, 15872, 12361]);
    expect(run({ columns: { sale_price: { min: 1000000, max: null } } })).toEqual([15060]);
    expect(run({ columns: { sell: { activeNow: true, hasTiming: false, min: null, max: null } } }, ROWS, 20)).toEqual([15060, 15063]); // 20:00–23:00 and 19:00–22:00 UTC
    expect(run({ columns: { sell: { activeNow: true, hasTiming: false, min: null, max: null } } }, ROWS, 22)).toEqual([15060]);
    expect(run({ columns: { sell: { activeNow: true, hasTiming: false, min: null, max: null } } }, ROWS, 23)).toEqual([]);
    expect(run({ columns: { sell: { activeNow: false, hasTiming: true, min: null, max: null } } })).toEqual(BEST);
    expect(run({ columns: { sell: { activeNow: false, hasTiming: false, min: null, max: 5 } } })).toEqual([15407]); // premium ≤ +5%: only Cured Rugged Hide (4.2)
    expect(run({ profession: "Leatherworking", columns: { profit: { min: 10000, max: null } } })).toEqual([15060, 15063]);
    // A real -1c / -0.1% loss is priced: it matches ≤ 0 filters and sorts ahead of larger losses and unpriced recipes.
    const minusOne: CraftRow = { ...byOutput(8170), matCost: 2, salePrice: 2, netProfit: -1, marginX10: -1 };
    const deeperLoss: CraftRow = { ...byOutput(15472), boe: 1 };
    const unpriced: CraftRow = byOutput(117);
    expect(run({ demand: "all", profitableOnly: false, columns: { margin: { min: null, max: 0 } } }, [unpriced, deeperLoss, minusOne])).toEqual([8170, 15472]);
    expect(run({ demand: "all", profitableOnly: false, columns: { profit: { min: null, max: 0 } } }, [unpriced, deeperLoss, minusOne])).toEqual([8170, 15472]);
    expect(run({ demand: "all", profitableOnly: false, sortBy: "margin_pct", sortDir: "desc" }, [unpriced, deeperLoss, minusOne])).toEqual([8170, 15472, 117]);
  });

  test("the shared header filters edit the query's own controls; the rest land in columns", () => {
    const q = DEFAULT_CRAFTS_QUERY;
    expect(setCraftFilter(q, "search", "devil")).toMatchObject({ search: "devil" });
    expect(setCraftFilter(q, "search", undefined)).toMatchObject({ search: "" });
    // A select's checkboxes act as a radio: a pick replaces the current one in either option order, [current] is idempotent, unchecking clears.
    expect(setCraftFilter(q, "profession", ["Leatherworking"]).profession).toBe("Leatherworking");
    expect(setCraftFilter({ ...q, profession: "Leatherworking" }, "profession", ["Alchemy", "Leatherworking"]).profession).toBe("Alchemy");
    expect(setCraftFilter({ ...q, profession: "Alchemy" }, "profession", ["Alchemy", "Leatherworking"]).profession).toBe("Leatherworking");
    expect(setCraftFilter({ ...q, profession: "Leatherworking" }, "profession", ["Leatherworking"]).profession).toBe("Leatherworking");
    expect(setCraftFilter({ ...q, profession: "Leatherworking" }, "profession", []).profession).toBeNull();
    // With each profession's specializations known, picking another profession drops a spec it does not have; its own stays,
    // and with every profession shown any spec still narrows. Without `specsOf` the spec is kept as before.
    const specsOf = (profession: string) =>
      ({ Blacksmithing: ["Armorsmith", "Weaponsmith", "Master Axesmith", "Master Swordsmith", "Master Hammersmith"], Leatherworking: ["Elemental Leatherworking", "Tribal Leatherworking", "Dragonscale Leatherworking"] })[profession] ?? [];
    const lw = { ...q, profession: "Leatherworking", spec: "Elemental Leatherworking" };
    expect(setCraftFilter(lw, "profession", ["Blacksmithing"], specsOf)).toMatchObject({ profession: "Blacksmithing", spec: null });
    expect(setCraftFilter({ ...lw, spec: "Tribal Leatherworking" }, "profession", ["Alchemy"], specsOf)).toMatchObject({ profession: "Alchemy", spec: null });
    expect(setCraftFilter({ ...lw, profession: "Blacksmithing", spec: "Armorsmith" }, "profession", ["Blacksmithing"], specsOf)).toMatchObject({ profession: "Blacksmithing", spec: "Armorsmith" }); // the same profession again: nothing dropped
    expect(setCraftFilter(lw, "profession", ["Blacksmithing", "Leatherworking"], specsOf)).toMatchObject({ profession: "Blacksmithing", spec: null });
    expect(setCraftFilter(lw, "profession", [], specsOf)).toMatchObject({ profession: null, spec: "Elemental Leatherworking" }); // all professions: any spec is a filter
    expect(setCraftFilter({ ...lw, spec: null }, "profession", ["Blacksmithing"], specsOf)).toMatchObject({ profession: "Blacksmithing", spec: null });
    expect(setCraftFilter(lw, "profession", ["Blacksmithing"])).toMatchObject({ profession: "Blacksmithing", spec: "Elemental Leatherworking" });
    expect(setCraftFilter(q, "spec", ["Elemental Leatherworking"]).spec).toBe("Elemental Leatherworking");
    expect(setCraftFilter({ ...q, spec: "Elemental Leatherworking" }, "spec", ["Elemental Leatherworking", "Tribal Leatherworking"]).spec).toBe("Tribal Leatherworking");
    expect(setCraftFilter({ ...q, spec: "Tribal Leatherworking" }, "spec", ["Elemental Leatherworking", "Tribal Leatherworking"]).spec).toBe("Elemental Leatherworking");
    expect(setCraftFilter({ ...q, spec: "Elemental Leatherworking" }, "spec", ["Elemental Leatherworking"]).spec).toBe("Elemental Leatherworking");
    expect(setCraftFilter({ ...q, spec: "Elemental Leatherworking" }, "spec", []).spec).toBeNull();
    expect(setCraftFilter({ ...q, profession: "Blacksmithing" }, "spec", ["Goblin Engineer"], specsOf).spec).toBeNull();
    expect(setCraftFilter({ ...q, profession: "Alchemy" }, "spec", ["Goblin Engineer"], specsOf).spec).toBeNull();
    expect(setCraftFilter({ ...q, profession: "Blacksmithing", spec: "Armorsmith" }, "spec", ["Armorsmith", "Goblin Engineer"], specsOf).spec).toBeNull();
    expect(setCraftFilter({ ...q, profession: "Blacksmithing" }, "spec", ["Armorsmith"], specsOf).spec).toBe("Armorsmith");
    expect(setCraftFilter(q, "spec", ["Goblin Engineer"], specsOf).spec).toBe("Goblin Engineer");
    expect(setCraftFilter({ ...q, profession: "Blacksmithing" }, "spec", ["Goblin Engineer"]).spec).toBe("Goblin Engineer");
    expect(setCraftFilter(q, "source", ["drop"]).source).toBe("drop");
    expect(setCraftFilter({ ...q, source: "drop" }, "source", ["drop", "quest"]).source).toBe("quest");
    expect(setCraftFilter({ ...q, source: "quest" }, "source", ["drop", "quest"]).source).toBe("drop");
    expect(setCraftFilter({ ...q, source: "drop" }, "source", ["drop"]).source).toBe("drop");
    expect(setCraftFilter({ ...q, source: "drop" }, "source", []).source).toBeNull();
    expect(setCraftFilter(q, "skill", { min: 250, max: 300 })).toMatchObject({ skillMin: 250, skillMax: 300 });
    expect(setCraftFilter(q, "skill", { min: 0, max: 300 })).toMatchObject({ skillMin: 0, skillMax: 300 });
    expect(setCraftFilter(q, "skill", { min: -5, max: 300 })).toMatchObject({ skillMin: null, skillMax: 300 });
    expect(setCraftFilter({ ...q, skillMin: 250, skillMax: 300 }, "skill", { min: null, max: null })).toMatchObject({ skillMin: null, skillMax: null });
    const skillFilter = craftsColumns(META).find((c) => c.key === "skill")!.filters![0]!;
    if (skillFilter.type !== "number") throw new Error("expected number filter");
    expect(parseBoundInput(skillFilter, "-5").error).toBe("Enter 0 or above.");
    expect(parseBoundInput(skillFilter, "-0").error).toBe("Enter 0 or above.");
    expect(parseBoundInput(skillFilter, "0")).toEqual({ value: 0, error: null });
    expect(setCraftFilter(q, "profit", { min: 5, max: null }).columns).toEqual({ profit: { min: 5, max: null } });
    expect(setCraftFilter({ ...q, columns: { profit: { min: 5, max: null }, sold: { min: 1, max: null } } }, "profit", undefined).columns).toEqual({ sold: { min: 1, max: null } });
    // The skill funnel and the skill inputs are one filter.
    expect(run(setCraftFilter(q, "skill", { min: 290, max: null }))).toEqual([15063]);
    expect(run(setCraftFilter({ ...q, profession: "Leatherworking" }, "profession", ["Alchemy"]))).toEqual([12361]);
  });

  test("the chips read like the Market's", () => {
    const query: CraftsQuery = {
      ...DEFAULT_CRAFTS_QUERY,
      search: "devil",
      profession: "Leatherworking",
      skillMin: 250,
      skillMax: 300,
      spec: null,
      source: "drop",
      columns: { profit: { min: 10000, max: null }, sell: { activeNow: true, hasTiming: false, min: null, max: null } },
    };
    expect(craftChips(query, META).map((c) => `${c.filter.label}: ${c.text}`)).toEqual([
      "Craft: devil",
      "Profession: Leatherworking",
      "Skill: 250 – 300",
      "Net Profit: ≥ 1g 00s",
      "Best Sell: Active now",
      "Pattern source: Drop",
    ]);
    expect(craftChips({ ...query, skillMin: 250, skillMax: null }, META).map((c) => c.text)).toContain("≥ 250");
    expect(craftChips({ ...query, skillMin: null, skillMax: 300 }, META).map((c) => c.text)).toContain("≤ 300");
    expect(craftChips({ ...query, spec: "Elemental Leatherworking" }, META).map((c) => `${c.filter.label}: ${c.text}`)).toContain("Specialization: Elemental Leatherworking");
    expect(craftChips(DEFAULT_CRAFTS_QUERY, META)).toEqual([]);
  });

  test("sorting by any column, both directions, ties keep the exporter's order and unknowns sort last", () => {
    const view = filterCrafts(ROWS, DEFAULT_CRAFTS_QUERY, META);
    const sorted = (key: string, dir: "asc" | "desc", rows: CraftRow[] = view) => output(sortCrafts(rows, META, { key, dir }));
    expect(sortCrafts(view, META, null)).toBe(view);
    expect(sorted("name", "asc")).toEqual([12361, 15872, 15407, 15063, 15060]);
    expect(sorted("name", "desc")).toEqual([15060, 15063, 15407, 15872, 12361]);
    expect(sorted("skill", "asc")).toEqual([15407, 15872, 12361, 15060, 15063]); // 250, 265, then the two 275s in exporter order, 290
    expect(sorted("skill", "desc")).toEqual([15063, 12361, 15060, 15872, 15407]);
    expect(sorted("net_profit", "asc")).toEqual([15407, 12361, 15872, 15063, 15060]);
    expect(sorted("profession", "asc")).toEqual([12361, 15872, 15407, 15060, 15063]);
    expect(sorted("profession", "desc")).toEqual([15407, 15060, 15063, 15872, 12361]);
    expect(sorted("demand", "desc")).toEqual([12361, 15872, 15407, 15060, 15063]); // all HIGH: ties keep the exporter's order
    expect(sorted("sold_day", "desc")).toEqual([15407, 15872, 12361, 15063, 15060]);
    expect(sorted("dos", "asc")).toEqual([15872, 15063, 15060, 12361, 15407]);
    expect(sorted("depth", "desc")).toEqual([15407, 12361, 15060, 15872, 15063]);
    expect(sorted("sell_hour", "desc")).toEqual([15872, 12361, 15063, 15060, 15407]); // by premium
    expect(sorted("margin_pct", "desc")).toEqual([15063, 15060, 15407, 15872, 12361]);
    expect(sorted("mat_cost", "asc")).toEqual([15407, 12361, 15872, 15063, 15060]);
    expect(sorted("sale_price", "asc")).toEqual([15407, 12361, 15872, 15063, 15060]);
    expect(sorted("source", "asc")).toEqual([15060, 15063, 12361, 15872, 15407]); // drop, then trainer
    expect(sorted("source", "desc")).toEqual([12361, 15872, 15407, 15060, 15063]);
    expect(sorted("reagents", "desc")).toEqual([15060, 15063, 12361, 15872, 15407]); // 4, 4, 2, 2, 2
    // A null sorts last whichever way you sort.
    const noSkill = { ...byOutput(15063), req: UNKNOWN };
    expect(sorted("skill", "asc", [noSkill, byOutput(15407)])).toEqual([15407, 15063]);
    expect(sorted("skill", "desc", [noSkill, byOutput(15407)])).toEqual([15407, 15063]);
    const noSpec = byOutput(15063);
    expect(sorted("spec", "asc", [byOutput(15060), noSpec])).toEqual([15060, 15063]);
    const noProf = { ...byOutput(15063), profession: "" };
    expect(sorted("profession", "asc", [noProf, byOutput(12361)])).toEqual([12361, 15063]);
    expect(sorted("profession", "desc", [noProf, byOutput(12361)])).toEqual([12361, 15063]);
  });
});

describe("craftsForItem, reset, and the gates opener", () => {
  test("the Item Detail badge: what crafts the item, best net first, and what uses it", () => {
    const hide = craftsForItem(PAYLOAD, CATALOG, 15407);
    expect(output(hide.crafted)).toEqual([15407]);
    expect(output(hide.usedIn)).toEqual([15060, 15063, 9375]);
    const custom = craftsForItem(PAYLOAD, CATALOG, 9375);
    expect(output(custom.crafted)).toEqual([9375]);
    expect(custom.usedIn).toEqual([]);
    expect(craftsForItem(PAYLOAD, CATALOG, 13468)).toEqual({ crafted: [], usedIn: [] });
    // Two recipes for one output rank by net; an unknown net sorts after every priced one.
    const twin: CraftsPayload["recipes"][number] = [...PAYLOAD.recipes[7]!]; // the Cured Rugged Hide recipe, repointed at 15060
    twin[1] = 15060;
    const payload: CraftsPayload = { ...PAYLOAD, recipes: [PAYLOAD.recipes[9]!, PAYLOAD.recipes[10]!, twin], eval: [PAYLOAD.eval[10]!, PAYLOAD.eval[9]!, PAYLOAD.eval[7]!] };
    expect(craftsForItem(payload, CATALOG, 15060).crafted.map((r) => [r.spellId, r.netProfit])).toEqual([[19067, 248082], [19053, 875]]);
    const unpricedEval: CraftsPayload["eval"][number] = [...PAYLOAD.eval[10]!];
    unpricedEval[1] = UNKNOWN;
    unpricedEval[4] = UNKNOWN;
    const unknownNet: CraftsPayload = { ...payload, eval: [unpricedEval, PAYLOAD.eval[9]!, PAYLOAD.eval[7]!] };
    expect(craftsForItem(unknownNet, CATALOG, 15060).crafted.map((r) => [r.spellId, r.netProfit])).toEqual([[19053, 875], [19067, UNKNOWN]]);
    const minusOneEval: CraftsPayload["eval"][number] = [19067, 2, 2, 0, -1, -1, 2, 10, 10, 18, 50, 10, []];
    const deeperLossEval: CraftsPayload["eval"][number] = [19053, 5004, 151, 6, -4867, -973, 0, 10, 10, 18, 50, 10, []];
    const lossPayload: CraftsPayload = { ...payload, eval: [minusOneEval, PAYLOAD.eval[9]!, deeperLossEval] };
    expect(craftsForItem(lossPayload, CATALOG, 15060).crafted.map((r) => [r.spellId, r.netProfit])).toEqual([[19067, -1], [19053, -4867]]);
  });

  test("reset keeps the sort; openCraftsGates opens everything", () => {
    const query: CraftsQuery = { ...DEFAULT_CRAFTS_QUERY, profession: "Leatherworking", demand: "high", sortBy: "name", sortDir: "desc", columns: { profit: { min: 1, max: null } } };
    expect(resetCraftsFilters(query)).toEqual({ ...DEFAULT_CRAFTS_QUERY, sortBy: "name", sortDir: "desc" });
    expect(openCraftsGates(query)).toMatchObject({ demand: "all", profitableOnly: false, showBop: true, profession: "Leatherworking" });
    expect(run(openCraftsGates({ ...DEFAULT_CRAFTS_QUERY, item: 15472 }))).toEqual([15472]);
  });
});

describe("CSV export and the single-craft shopping list", () => {
  test("one row per recipe: ids, bands, sources, binding, money in whole copper, and the reagents with their source tags", () => {
    expect(CRAFT_CSV_HEADER).toHaveLength(25);
    expect(craftCsvRows([byOutput(15063), byOutput(117), byOutput(9375), byOutput(15472)])).toEqual([
      [
        19076, 15063, "Devilsaur Gauntlets", "Leatherworking", 290, 315, 340, 365, null, "drop", 15758, "BoE", 1, 153328, 425000, 2340, 248082, 161.8, "HIGH", 6.2, 2.3, 24, 19, 8.1,
        "40 × Rugged Leather (AH), 4 × Cured Rugged Hide (Self-craft), 4 × Ironweb Spider Silk (AH), 1 × Rugged Thread (Vendor)",
      ],
      // An unsolved recipe: every figure empty, its reagent unpriced and nameless.
      [18148, 117, "Tough Jerky", "Cooking", 1, 26, 51, 76, null, "trainer", null, "BoE", 1, null, null, null, null, null, null, null, null, null, null, null, "1 × Item #4316 (unpriced)"],
      // The custom Forever recipe has no spell id (null, never -1), an unknown binding, and a deposit that was never known on a priced craft.
      [null, 9375, "Item #9375", "Leatherworking", 285, 310, 335, 360, "Tribal Leatherworking", "quest", null, "Unverified", 1, 47148, 304807, "unknown", 242418, 514.2, "LOW", null, null, 96, null, null, "12 × Rugged Leather (AH), 2 × Cured Rugged Hide (Self-craft), 1 × Ironweb Spider Silk (AH), 1 × Rugged Thread (Vendor)"],
      [19055, 15472, "Charger's Belt", "Leatherworking", 100, 120, 145, 170, null, "trainer", null, "BoP", 1, 5004, 151, 6, -4867, -97.3, "LOW", 2.7, 2.9, 15300, 20, 8.6, "4 × Thick Leather (AH), 1 × Rugged Thread (Vendor)"],
    ]);
    expect(craftCsvRows([])).toEqual([]);
  });

  test("the shopping list of one craft: one copy-ready line per reagent, Auctionator searches for the AH ones, and a reagent CSV", () => {
    const devilsaur = byOutput(15063);
    expect(craftShoppingListText(devilsaur).split("\n")).toEqual([
      "Devilsaur Gauntlets — Leatherworking · 15g 33s 28c of reagents a craft",
      "40 × Rugged Leather — AH",
      "4 × Cured Rugged Hide — Self-craft",
      "4 × Ironweb Spider Silk — AH",
      "1 × Rugged Thread — Vendor",
    ]);
    expect(craftAuctionatorLines(devilsaur)).toBe('"Rugged Leather"\n"Ironweb Spider Silk"');
    expect(craftReagentCsvRows(devilsaur)).toEqual([
      [8170, "Rugged Leather", 40, 2, 80, "AH"],
      [15407, "Cured Rugged Hide", 4, 5062, 20248, "Self-craft"],
      [14227, "Ironweb Spider Silk", 4, 32000, 128000, "AH"],
      [14341, "Rugged Thread", 1, 5000, 5000, "Vendor"],
    ]);
    expect(CRAFT_REAGENT_CSV_HEADER).toHaveLength(6);
    // A craft that buys nothing off the AH has no Auctionator searches; an unsolved one lists its reagents as unpriced.
    expect(craftAuctionatorLines({ ...devilsaur, reagents: devilsaur.reagents.filter((reagent) => reagent.source !== "ah") })).toBe("");
    expect(craftShoppingListText(byOutput(117))).toBe("Tough Jerky — Cooking\n1 × Item #4316 — unpriced");
    expect(craftReagentCsvRows(byOutput(117))).toEqual([[4316, "Item #4316", 1, null, null, null]]);
    expect(craftShoppingListText({ ...devilsaur, reagents: [], profession: "" })).toBe("Devilsaur Gauntlets — recipe · 15g 33s 28c of reagents a craft\nNo reagents listed.");
  });
});
