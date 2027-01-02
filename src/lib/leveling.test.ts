import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { catalogItems, type CraftsPayload } from "../types/ah";
import {
  CLASS_CORE_DISCOUNT,
  CLASS_COST_TOLERANCE,
  CLASS_USEFUL_DISCOUNT,
  DEFAULT_LEVELING_QUERY,
  EXCLUSIONS,
  LEVELING_CSV_HEADER,
  MAX_EQUIPPABLE_COPIES,
  SHOPPING_CSV_HEADER,
  UNKNOWN,
  auctionatorLines,
  clampSkillRange,
  craftCost,
  craftName,
  grossSale,
  isCooldownCraft,
  levelingCsvRows,
  levelingRecipes,
  needOf,
  patternsNeeded,
  planLeveling,
  sellsOnAh,
  shoppingCsvRows,
  shoppingList,
  shoppingListText,
  skillColor,
  skillUpChance,
  specsForProfession,
  patternSources,
  TRAINER,
  type LevelingPlan,
  type LevelingQuery,
  type LevelingRecipe,
} from "./leveling";
import { WOW_CLASSES, type WowClass } from "./classLeveling";

const PAYLOAD = JSON.parse(readFileSync(new URL("../../fixtures/crafts.json", import.meta.url), "utf8")) as CraftsPayload;
const CATALOG = catalogItems(JSON.parse(readFileSync(new URL("../../fixtures/catalog.json", import.meta.url), "utf8")));
const NAMES = new Map(CATALOG.map((item) => [item.item_id, item.name] as const));
const RECIPES = levelingRecipes(PAYLOAD, (id) => NAMES.get(id) ?? null);
const byOutput = (id: number): LevelingRecipe => {
  const recipe = RECIPES.find((r) => r.outputItemId === id);
  if (!recipe) throw new Error(`no recipe for ${id}`);
  return recipe;
};
const LW = "Leatherworking";
const query = (patch: Partial<LevelingQuery> = {}): LevelingQuery => ({ ...DEFAULT_LEVELING_QUERY, profession: LW, ...patch });
const plan = (patch: Partial<LevelingQuery> = {}, recipes: readonly LevelingRecipe[] = RECIPES) => planLeveling(recipes, query(patch));
/** `[from, to, outputItemId]` per step, then the gaps. */
const shape = (p: ReturnType<typeof plan>) => [p.steps.map((s) => [s.from, s.to, s.recipe.outputItemId]), p.gaps.map((g) => [g.from, g.to])];
/** Worked expected crafts from the linear skill-up spec: 20 orange + sum_{n=1}^{50} 50/n for Charger's Belt 100–170. */
const BELT_CRAFTS_100_170 = 244.96026691647126;
/** Worked expected crafts from the linear skill-up spec: 25 orange + sum_{n=26}^{50} 50/n for Rugged Leather 250–300. */
const LEATHER_CRAFTS_250_300 = 59.16235802879591;

/** A priced, liquid recipe with the given bands; every reagent `1 × Empty Vial @ 6c` off the AH unless said otherwise. */
function recipe(index: number, patch: Partial<LevelingRecipe> = {}): LevelingRecipe {
  return {
    index,
    spellId: 1000 + index,
    outputItemId: 5000 + index,
    outputQty: 1,
    name: `Craft ${index}`,
    icon: null,
    profession: LW,
    category: "Trade Goods",
    req: 1,
    yellow: 50,
    green: 75,
    gray: 100,
    patternId: -1,
    sources: ["trainer"],
    spec: "",
    boe: 1,
    matCost: 6,
    salePrice: 100,
    deposit: 0,
    netProfit: 89, // floor(100 × 0.95) − 6
    demand: "HIGH",
    soldDayX10: 10,
    reagents: [{ itemId: 3371, qty: 1, unitPrice: 6, source: "ah", name: "Empty Vial" }],
    ...patch,
  };
}

describe("skillUpChance: the vanilla ramp with coinciding and missing bands guarded", () => {
  test("orange is 1, yellow falls 1 → 0.5, green falls 0.5 → 0, gray and unlearnable are 0 and null", () => {
    expect(skillUpChance(250, 275, 300, 325, 249)).toBeNull();
    expect(skillUpChance(250, 275, 300, 325, 250)).toBe(1);
    expect(skillUpChance(250, 275, 300, 325, 274)).toBe(1);
    expect(skillUpChance(250, 275, 300, 325, 275)).toBe(1); // 100% at exactly yellow
    expect(skillUpChance(250, 275, 300, 325, 287)).toBeCloseTo(0.76, 10); // 12 of the 25 yellow points gone: 1 − 0.5 × 12 / 25
    expect(skillUpChance(250, 275, 300, 325, 299)).toBeCloseTo(0.52, 10);
    expect(skillUpChance(250, 275, 300, 325, 300)).toBe(0.5); // the green midpoint
    expect(skillUpChance(250, 275, 300, 325, 312)).toBeCloseTo(0.26, 10); // green: 13 of the 25 points left → 0.5 × 13 / 25
    expect(skillUpChance(250, 275, 300, 325, 324)).toBeCloseTo(0.02, 10);
    expect(skillUpChance(250, 275, 300, 325, 325)).toBe(0);
    expect(skillUpChance(250, 275, 300, 325, 400)).toBe(0);
    expect(skillColor(250, 275, 300, 325, 325)).toBe("gray");
    expect(skillColor(250, 275, 300, 325, 249)).toBeNull();
  });

  test("a recipe that is never orange (req = yellow) starts yellow at 100 %; one that is never yellow starts green at 50 %", () => {
    expect(skillColor(275, 275, 282, 290, 275)).toBe("yellow");
    expect(skillUpChance(275, 275, 282, 290, 274)).toBeNull();
    expect(skillUpChance(275, 275, 282, 290, 275)).toBe(1);
    expect(skillUpChance(275, 275, 282, 290, 282)).toBe(0.5);
    expect(skillUpChance(275, 275, 282, 290, 289)).toBeCloseTo(0.0625, 10);
    expect(skillColor(300, 300, 300, 330, 300)).toBe("green");
    expect(skillUpChance(300, 300, 300, 330, 300)).toBe(0.5);
    expect(skillUpChance(300, 300, 300, 330, 329)).toBeCloseTo(0.5 / 30, 10);
  });

  test("bands that all coincide are gray from the start; any -1 leaves the recipe unmodelled", () => {
    expect(skillUpChance(20, 20, 20, 20, 19)).toBeNull();
    expect(skillUpChance(20, 20, 20, 20, 20)).toBe(0);
    expect(skillUpChance(20, 20, 20, 20, 21)).toBe(0);
    expect(skillUpChance(80, 80, 90, 100, 80)).toBe(1);
    expect(skillUpChance(225, 225, 237, 250, 237)).toBe(0.5);
    expect(skillUpChance(UNKNOWN, 275, 300, 325, 250)).toBeNull();
    expect(skillUpChance(250, UNKNOWN, 300, 325, 250)).toBeNull();
    expect(skillUpChance(250, 275, UNKNOWN, 325, 290)).toBeNull();
    expect(skillUpChance(250, 275, 300, UNKNOWN, 290)).toBeNull();
    // No green band (green = gray): the recipe goes straight from yellow to gray.
    expect(skillColor(10, 20, 30, 30, 29)).toBe("yellow");
    expect(skillUpChance(10, 20, 30, 30, 30)).toBe(0);
    // Bands out of order degrade to whatever the colour rule says rather than dividing by zero.
    expect(() => skillUpChance(10, 30, 20, 40, 35)).not.toThrow();
    expect(skillUpChance(10, 30, 20, 40, 35)).toBeCloseTo(0.125, 10); // green by the colour rule from 20 to 40: 0.5 × (40 − 35) / 20
  });
});

describe("levelingRecipes: the payload in the solver's shape", () => {
  test("names come from the catalog by id, tables resolve by index, and every -1 stays UNKNOWN", () => {
    expect(RECIPES).toHaveLength(PAYLOAD.recipes.length);
    const devilsaur = byOutput(15063);
    expect(craftName(devilsaur)).toBe("Devilsaur Gauntlets");
    expect([devilsaur.profession, devilsaur.category, devilsaur.spec]).toEqual(["Leatherworking", "Armor", ""]);
    expect([devilsaur.req, devilsaur.yellow, devilsaur.green, devilsaur.gray]).toEqual([290, 315, 340, 365]);
    expect(devilsaur.sources).toEqual(["drop"]);
    expect(devilsaur.patternId).toBe(15758);
    expect(devilsaur.boe).toBe(1);
    expect([devilsaur.matCost, devilsaur.salePrice, devilsaur.deposit, devilsaur.netProfit]).toEqual([153328, 425000, 2340, 248082]);
    expect([devilsaur.demand, devilsaur.soldDayX10]).toEqual(["HIGH", 62]);
    expect(devilsaur.reagents.map((r) => [r.itemId, r.name, r.qty, r.unitPrice, r.source])).toEqual([
      [8170, "Rugged Leather", 40, 2, "ah"],
      [15407, "Cured Rugged Hide", 4, 5062, "subcraft"],
      [14227, "Ironweb Spider Silk", 4, 32000, "ah"],
      [14341, "Rugged Thread", 1, 5000, "vendor"],
    ]);
    const jerky = byOutput(117);
    expect([jerky.matCost, jerky.salePrice, jerky.netProfit, jerky.demand, jerky.soldDayX10]).toEqual([UNKNOWN, UNKNOWN, UNKNOWN, null, UNKNOWN]);
    expect(jerky.reagents).toEqual([{ itemId: 4316, qty: 1, unitPrice: UNKNOWN, source: null, name: null }]);
    expect(byOutput(9375).boe).toBe(-1);
    expect(byOutput(9375).spellId).toBe(UNKNOWN);
    expect(byOutput(15472).boe).toBe(0);
    expect(craftName(byOutput(9375))).toBe("Item #9375");
    expect(craftName(byOutput(0))).toBe("Item #0");
    expect(levelingRecipes(PAYLOAD, () => null)[9]!.reagents[0]!.name).toBeNull(); // no catalog: names stay null, never invented
    expect(byOutput(15063).icon).toBeNull(); // the solver joins no icon unless asked
    expect(levelingRecipes(PAYLOAD, (id) => NAMES.get(id) ?? null, (id) => `icon-${id}`)[9]!.icon).toBe("icon-15060");
    // An older payload without `mat_sources` falls back to the contract's table; a short eval degrades to unknown.
    const older = levelingRecipes({ ...PAYLOAD, mat_sources: undefined as never, eval: [] }, (id) => NAMES.get(id) ?? null);
    expect(older[10]!.matCost).toBe(UNKNOWN);
    expect(older[10]!.reagents[0]!.unitPrice).toBe(UNKNOWN);
    expect(levelingRecipes({ ...PAYLOAD, mat_sources: ["ah"] as never }, (id) => NAMES.get(id) ?? null)[10]!.reagents[1]!.source).toBeNull(); // an index with no table
  });

  test("the production encoding: a trainer recipe with no pattern item and no source bit reads as the trainer's own; a pattern item with no listed source does not", () => {
    // The live export gives its 515 standard trainer-taught recipes `pattern_id -1, source_mask 0`; only 18 special rows carry the explicit `trainer` bit.
    // The fixture mirrors that: nine of its ten trainer-taught rows have no bit, Cured Rugged Hide keeps it.
    const maskOf = (recipe: LevelingRecipe): number => PAYLOAD.recipes[recipe.index]![13];
    const noBit = RECIPES.filter((recipe) => recipe.sources.includes(TRAINER) && maskOf(recipe) === 0);
    expect(noBit.map((recipe) => recipe.outputItemId)).toEqual([12361, 15872, 117, 0, 15993, 14529, 8170, 15472, 14047, 12400, 12401, 12402, 12403, 12404, 16000, 15064]);
    expect(noBit.every((recipe) => recipe.patternId === UNKNOWN)).toBe(true);
    expect(RECIPES.filter((recipe) => recipe.sources.includes(TRAINER) && maskOf(recipe) === 8).map((recipe) => recipe.outputItemId)).toEqual([15407]);
    expect([byOutput(15472).sources, byOutput(15407).sources]).toEqual([["trainer"], ["trainer"]]);
    // A pattern item whose acquisition source the export never listed (66 live rows) is not trainer-taught: its sources stay unknown.
    const gnomish = byOutput(16001);
    expect([gnomish.patternId, maskOf(gnomish), gnomish.sources, gnomish.spec]).toEqual([18600, 0, [], "Gnomish Engineer"]);
    // The decoder itself: a bit per kind in the table's order; no table, no bits.
    expect(patternSources(8, -1, PAYLOAD.sources)).toEqual(["trainer"]);
    expect(patternSources(3, -1, PAYLOAD.sources)).toEqual(["vendor", "drop"]);
    expect(patternSources(5, -1, PAYLOAD.sources)).toEqual(["vendor", "quest"]);
    expect(patternSources(8, -1, undefined)).toEqual([]);
    expect(patternSources(0, -1, undefined)).toEqual(["trainer"]); // no table at all: still the trainer's own
    expect(patternSources(0, 15758, PAYLOAD.sources)).toEqual([]); // a pattern item, no listed source
    expect(patternSources(UNKNOWN, UNKNOWN, PAYLOAD.sources)).toEqual([]); // an unknown mask is not the trainer encoding
  });

  test("cost model: the full reagent cost, less the board's own net when the output sells", () => {
    expect(grossSale(byOutput(15063))).toBe(Math.floor(425000 * 0.95));
    expect(grossSale({ salePrice: UNKNOWN, outputQty: 1 })).toBe(0);
    expect(sellsOnAh(byOutput(15063))).toBe(true);
    expect(sellsOnAh(byOutput(15472))).toBe(false); // BoP
    expect(sellsOnAh(byOutput(9375))).toBe(false); // LOW demand, no confident sale
    expect(sellsOnAh(byOutput(117))).toBe(false); // unpriced
    expect(sellsOnAh({ ...byOutput(15407), soldDayX10: UNKNOWN })).toBe(false); // HIGH demand but no confident sale
    expect(sellsOnAh({ ...byOutput(15407), matCost: UNKNOWN })).toBe(false);
    // A valid -1c loss on a priced liquid craft must not collide with UNKNOWN (-1): it still sells on the AH.
    const minusOneLoss = recipe(90, { matCost: 10000, salePrice: 10526, outputQty: 1, deposit: 0, netProfit: -1, demand: "HIGH", soldDayX10: 50 });
    const minusTwoLoss = recipe(91, { matCost: 10001, salePrice: 10526, outputQty: 1, deposit: 0, netProfit: -2, demand: "HIGH", soldDayX10: 50 });
    expect(sellsOnAh(minusOneLoss)).toBe(true);
    expect(craftCost(minusOneLoss, "net")).toBe(1);
    const minusOnePlan = planLeveling([minusTwoLoss, minusOneLoss], query({ from: 1, to: 2 }));
    expect(minusOnePlan.steps).toHaveLength(1);
    expect(minusOnePlan.steps[0]!.recipe.index).toBe(90);
    expect([minusOnePlan.steps[0]!.resale, minusOnePlan.steps[0]!.deposit, minusOnePlan.steps[0]!.net]).toEqual([9999, 0, 1]);
    expect(craftCost(byOutput(15063), "mat_cost")).toBe(153328);
    expect(craftCost(byOutput(15063), "net")).toBe(-248082); // the deposit is part of the exporter's net
    expect(craftCost(byOutput(15472), "net")).toBe(5004); // BoP: kept, so full cost
    expect(craftCost(byOutput(117), "net")).toBe(UNKNOWN);
    expect(isCooldownCraft({ category: "Lesser Transmutations" })).toBe(true);
    expect(isCooldownCraft({ category: "Elixirs" })).toBe(false);
  });
});

describe("planLeveling: the Leatherworking sample", () => {
  test("net mode: the cheapest recipe per skill point, grouped; gaps where nothing is learnable or still orange-to-green", () => {
    const p = plan();
    expect(shape(p)).toEqual([
      [[100, 170, 15472], [250, 275, 15407], [275, 300, 15060]],
      [
        [1, 100],
        [170, 250],
      ],
    ]);
    expect([p.profession, p.from, p.to, p.mode]).toEqual([LW, 1, 300, "net"]);
    expect(p.eligible).toBe(6);
    expect(p.excluded).toEqual({ ...Object.fromEntries(EXCLUSIONS.map((key) => [key, 0])), unpriced: 1 }); // the unsolved Dragonscale recipe
    const [belt, hide, leggings] = p.steps;
    // Charger's Belt: BoP and LOW demand, so full reagent cost; orange → yellow → green with the chance falling point by point.
    expect(belt!.colors).toEqual(["orange", "yellow", "green"]);
    expect([belt!.chanceStart, belt!.chanceEnd]).toEqual([1, 0.02]);
    expect(belt!.crafts).toBeCloseTo(BELT_CRAFTS_100_170, 9);
    expect(belt!.crafts).toBeGreaterThan(240);
    expect([belt!.resale, belt!.deposit, belt!.net]).toEqual([0, 0, belt!.matCost]);
    expect(belt!.matCost).toBeCloseTo(belt!.crafts * 5004, 6);
    // Cured Rugged Hide: trainer recipe, orange, and it sells — 25 crafts net a profit.
    expect([hide!.colors, hide!.chanceStart, hide!.chanceEnd, hide!.crafts]).toEqual([["orange"], 1, 1, 25]);
    expect(hide!.matCost).toBe(25 * 5062);
    expect(hide!.resale).toBe(25 * 5937);
    expect(hide!.deposit).toBe(0);
    expect(hide!.net).toBe(25 * -875);
    // Living Leggings beats Devilsaur Gauntlets at 290–300: a bigger profit per orange craft.
    expect(leggings!.net).toBeCloseTo(25 * -369484, 6);
    expect(leggings!.deposit).toBe(25 * 2728);
    expect(p.totals.crafts).toBeCloseTo(belt!.crafts + 50, 9);
    expect(p.totals.net).toBeCloseTo(belt!.net + hide!.net + leggings!.net, 6);
    expect(p.totals.resale).toBeCloseTo(hide!.resale + leggings!.resale, 6);
  });

  test("mat_cost mode: keep everything, so the break-even Rugged Leather conversion carries 250–300 as orange → yellow", () => {
    const p = plan({ mode: "mat_cost" });
    expect(shape(p)).toEqual([
      [[100, 170, 15472], [250, 300, 8170]],
      [
        [1, 100],
        [170, 250],
      ],
    ]);
    const leather = p.steps[1]!;
    expect(leather.colors).toEqual(["orange", "yellow"]);
    expect([leather.chanceStart, leather.chanceEnd]).toEqual([1, 0.52]);
    expect(leather.crafts).toBeCloseTo(LEATHER_CRAFTS_250_300, 9);
    expect([leather.matCost, leather.resale, leather.net]).toEqual([leather.crafts, 0, leather.crafts]); // 1c of reagents a craft
    expect(p.totals.net).toBeCloseTo(p.steps[0]!.net + leather.crafts, 9);
  });

  test("a custom skill range plans just that range and clamps cleanly", () => {
    expect(shape(plan({ from: 120, to: 145 }))).toEqual([[[120, 145, 15472]], []]);
    expect(shape(plan({ from: 275, to: 276 }))).toEqual([[[275, 276, 15060]], []]);
    expect(shape(plan({ from: 300, to: 300 }))).toEqual([[], []]); // nothing to level
    expect(shape(plan({ from: 200, to: 180 }))).toEqual([[], [[180, 200]]]); // swapped: the plan runs low → high, and 180–199 is all gray
    expect(shape(plan({ from: 180, to: 220 }))).toEqual([[], [[180, 220]]]);
    expect(shape(plan({ from: 170, to: 171 }))).toEqual([[], [[170, 171]]]); // everything gray: a gap, not a crash
    expect(clampSkillRange(0, 4000)).toEqual({ from: 1, to: 999 });
    expect(clampSkillRange(200, 0)).toEqual({ from: 1, to: 200 });
    expect(clampSkillRange(-5, 200)).toEqual({ from: 1, to: 200 });
    expect(clampSkillRange(1.5, Number.NaN)).toEqual({ from: 1, to: 300 });
    expect(clampSkillRange(500, 500)).toEqual({ from: 500, to: 500 });
  });

  test("Trainer-only plans the no-bit trainer recipes across professions; a pattern item with no listed source is left out as needing another source, never as a trainer pattern", () => {
    // Before the fix every no-bit trainer recipe decoded as "source unknown" and Trainer-only reported Skill 1–299 as one gap.
    for (const [profession, steps, gaps] of [
      ["Alchemy", [[275, 300, 12361]], [[1, 275]]],
      ["Blacksmithing", [[265, 300, 15872]], [[1, 265]]],
      ["Leatherworking", [[100, 170, 15472], [250, 300, 15407]], [[1, 100], [170, 250]]],
    ] as const) {
      const trainer = planLeveling(RECIPES, query({ profession, sources: ["trainer"] }));
      expect(shape(trainer), profession).toEqual([steps, gaps]);
      expect(trainer.patterns, profession).toEqual([]);
    }
    // Alchemy and Blacksmithing own nothing but trainer patterns among their priced recipes: drops or vendors alone leave them nothing.
    // (Leatherworking's drops do plan: Living Leggings takes 275–300.)
    for (const profession of ["Alchemy", "Blacksmithing"]) {
      for (const sources of [["drop"], ["vendor"]]) expect(shape(planLeveling(RECIPES, query({ profession, sources }))), `${profession} ${sources.join()}`).toEqual([[], [[1, 300]]]);
    }
    expect(shape(planLeveling(RECIPES, query({ profession: "Leatherworking", sources: ["drop"] })))).toEqual([[[275, 300, 15060]], [[1, 275]]]);
    expect(shape(planLeveling(RECIPES, query({ profession: "Leatherworking", sources: ["vendor"] })))).toEqual([[], [[1, 300]]]);
    expect(planLeveling(RECIPES, query({ profession: "Alchemy", sources: ["drop"] })).excluded.source).toBe(1);
    expect(planLeveling(RECIPES, query({ profession: "Blacksmithing", sources: ["vendor"] })).excluded.source).toBe(1);
    // A priced pattern item with no listed source is not a trainer pattern: Trainer-only leaves it out, and unplanned it is a pattern to pick up.
    const unlisted = recipe(5, { outputItemId: 16001, name: "Gnomish Goggles", sources: [], patternId: 18600, spec: "Gnomish Engineer" });
    for (const sources of [["trainer"], ["drop"], ["vendor"]]) expect(planLeveling([unlisted], query({ sources, from: 1, to: 2 })).excluded.source, sources.join()).toBe(1);
    const kept = planLeveling([unlisted], query({ from: 1, to: 2 }));
    expect(kept.steps.map((s) => s.recipe.outputItemId)).toEqual([16001]);
    expect(kept.patterns.map((r) => [r.outputItemId, r.patternId, r.sources])).toEqual([[16001, 18600, []]]);
  });

  test("the filters: pattern sources, specialization, BoP, skipped recipes, and why each recipe was left out", () => {
    // Trainer-only keeps the Belt, the break-even conversion and Cured Rugged Hide, which carries 250–300 alone.
    const trainer = plan({ sources: ["trainer"] });
    expect(shape(trainer)).toEqual([
      [
        [100, 170, 15472],
        [250, 300, 15407],
      ],
      [
        [1, 100],
        [170, 250],
      ],
    ]);
    expect(trainer.excluded).toEqual({ ...trainer.excluded, source: 3 }); // Living Leggings, Devilsaur Gauntlets and the quest recipe are drops / a quest pattern
    expect(trainer.eligible).toBe(3);
    expect(shape(plan({ sources: ["trainer", "drop"] }))).toEqual([
      [
        [100, 170, 15472],
        [250, 275, 15407],
        [275, 300, 15060],
      ],
      [
        [1, 100],
        [170, 250],
      ],
    ]);
    expect(plan({ sources: ["trainer", "drop"] }).excluded.source).toBe(1);
    // The quest recipe is the only one allowed: nothing before its required skill, then it alone.
    expect(shape(plan({ sources: ["quest"] }))).toEqual([[[285, 300, 9375]], [[1, 285]]]);
    expect(plan({ sources: ["quest"] }).excluded.source).toBe(5);
    expect(plan({ sources: ["quest"] }).eligible).toBe(1);
    // A crafter with a specialization keeps the no-spec recipes and their own: Tribal loses Living Leggings, Elemental loses the quest recipe.
    expect(shape(plan({ spec: "Tribal Leatherworking" }))).toEqual([
      [
        [100, 170, 15472],
        [250, 290, 15407],
        [290, 300, 15063],
      ],
      [
        [1, 100],
        [170, 250],
      ],
    ]);
    expect(plan({ spec: "Tribal Leatherworking" }).excluded.spec).toBe(1);
    expect(plan({ spec: "Elemental Leatherworking" }).excluded.spec).toBe(1);
    expect(plan({ spec: "Elemental Leatherworking" }).eligible).toBe(5);
    // BoP outputs left out: the Belt goes, and with it 100–170 — so 1–249 becomes one gap.
    expect(shape(plan({ excludeBop: true }))).toEqual([
      [
        [250, 275, 15407],
        [275, 300, 15060],
      ],
      [[1, 250]],
    ]);
    expect(plan({ excludeBop: true }).excluded.bop).toBe(1);
    // Skipping the break-even conversion (recipe index 6) hands 250–300 to the next cheapest in mat-cost mode.
    expect(shape(plan({ mode: "mat_cost", skip: [6] }))).toEqual([
      [
        [100, 170, 15472],
        [250, 300, 15407],
      ],
      [
        [1, 100],
        [170, 250],
      ],
    ]);
    expect(plan({ skip: [6] }).excluded.skipped).toBe(1);
    expect(shape(plan({ skip: [6, 7, 9, 10, 11, 8] }))).toEqual([[], [[1, 300]]]);
  });

  test("the shopping list sums the steps' reagents per item, split by where they are bought, dearest line first", () => {
    const p = plan();
    const belt = p.steps[0]!;
    expect(p.shopping.ah.map((item) => [item.itemId, item.name, item.unitPrice])).toEqual([
      [7078, "Essence of Water", 210000],
      [8171, "Rugged Hide", 62], // Cured Rugged Hide's own reagent: 25 × 62c
      [8170, "Rugged Leather", 2], // Living Leggings: 500 × 2c
      [4304, "Thick Leather", 1], // the Belt: just under 1000c of leather
    ]);
    expect(p.shopping.ah[1]!.qty).toBe(25);
    expect(p.shopping.ah[2]!.qty).toBe(500);
    expect(p.shopping.ah[3]!.qty).toBeCloseTo(belt.crafts * 4, 9);
    expect(p.shopping.ah[3]!.cost).toBeCloseTo(p.shopping.ah[3]!.qty, 9);
    // Rugged Thread is bought from a vendor by all three recipes: one line.
    expect(p.shopping.vendor).toHaveLength(1);
    expect(p.shopping.vendor[0]!.qty).toBeCloseTo(belt.crafts + 25 + 50, 9);
    expect(p.shopping.vendor[0]!.cost).toBeCloseTo((belt.crafts + 75) * 5000, 6);
    expect(p.shopping.subcraft.map((item) => [item.itemId, item.qty, item.cost])).toEqual([[15407, 100, 506200]]);
    // The same item bought from two places stays on two lines; an unpriced reagent never gets a line.
    const split = shoppingList([
      { recipe: recipe(0, { reagents: [{ itemId: 1, qty: 2, unitPrice: 10, source: "ah", name: "A" }] }), from: 1, to: 3, crafts: 2, matCost: 0, resale: 0, deposit: 0, net: 0, colors: ["orange"], chanceStart: 1, chanceEnd: 1, classTier: null },
      { recipe: recipe(1, { reagents: [{ itemId: 1, qty: 1, unitPrice: 8, source: "vendor", name: "A" }] }), from: 3, to: 5, crafts: 2, matCost: 0, resale: 0, deposit: 0, net: 0, colors: ["orange"], chanceStart: 1, chanceEnd: 1, classTier: null },
      { recipe: recipe(2, { reagents: [{ itemId: 2, qty: 1, unitPrice: UNKNOWN, source: null, name: null }] }), from: 5, to: 6, crafts: 1, matCost: 0, resale: 0, deposit: 0, net: 0, colors: ["orange"], chanceStart: 1, chanceEnd: 1, classTier: null },
    ]);
    expect(split).toEqual({
      ah: [{ itemId: 1, name: "A", qty: 4, unitPrice: 10, cost: 40, source: "ah" }],
      vendor: [{ itemId: 1, name: "A", qty: 2, unitPrice: 8, cost: 16, source: "vendor" }],
      subcraft: [],
    });
  });

  test("patterns needed: the steps' recipes without a trainer source, once each, in step order", () => {
    const p = plan();
    expect(p.patterns.map((r) => [craftName(r), r.sources, r.patternId])).toEqual([["Living Leggings", ["drop"], -1]]); // the Belt and the Hide recipe are trainer patterns
    expect(plan({ spec: "Tribal Leatherworking" }).patterns.map((r) => [r.outputItemId, r.patternId])).toEqual([[15063, 15758]]);
    expect(plan({ sources: ["trainer"] }).patterns).toEqual([]);
    expect(plan({ sources: ["quest"], from: 285, to: 290 }).patterns.map((r) => [craftName(r), r.sources])).toEqual([["Item #9375", ["quest"]]]);
    expect(patternsNeeded([])).toEqual([]);
  });
});

describe("planLeveling: ties, cooldowns, and edge shapes", () => {
  test("net mode profitable ranking: higher skill-up chance beats near-gray green instead of farming failed skill-ups, while keeping honest expected totals", () => {
    // At skill 224: green 1 point before gray (chance 0.02, +5s/craft) vs orange (chance 1.0, +1g/craft).
    const nearGrayGreen = recipe(0, { req: 150, yellow: 175, green: 200, gray: 225, matCost: 500, salePrice: 1053, deposit: 0, netProfit: 500 }); // floor(1053*0.95)=1000 → cost -500
    const orangeProfit = recipe(1, { req: 200, yellow: 230, green: 240, gray: 250, matCost: 10000, salePrice: 21053, deposit: 0, netProfit: 10000 }); // floor(21053*0.95)=20000 → cost -10000
    const sameProfitOrange = recipe(2, { req: 200, yellow: 230, green: 240, gray: 250, matCost: 500, salePrice: 1053, deposit: 0, netProfit: 500 }); // cost -500, chance 1.0
    const breakEven = recipe(3, { req: 200, yellow: 230, green: 240, gray: 250, matCost: 1000, salePrice: 1053, deposit: 0, netProfit: 0 }); // cost 0
    const netLoss = recipe(4, { req: 200, yellow: 230, green: 240, gray: 250, matCost: 1100, salePrice: 1053, deposit: 0, netProfit: -100 }); // cost +100
    expect(planLeveling([nearGrayGreen, orangeProfit], query({ from: 224, to: 225 })).steps.map((s) => s.recipe.index)).toEqual([1]);
    expect(planLeveling([nearGrayGreen, sameProfitOrange], query({ from: 224, to: 225 })).steps.map((s) => s.recipe.index)).toEqual([2]);
    // Profitable recipes still beat break-even and net-loss recipes even when green.
    expect(planLeveling([nearGrayGreen, breakEven, netLoss], query({ from: 224, to: 225 })).steps.map((s) => s.recipe.index)).toEqual([0]);
    // Step totals stay honest expected totals (`1 / chance` = 50 crafts at 2% green).
    const greenOnly = planLeveling([nearGrayGreen], query({ from: 224, to: 225 }));
    expect(greenOnly.steps[0]!.crafts).toBeCloseTo(50, 9);
    expect(greenOnly.steps[0]!.matCost).toBeCloseTo(50 * 500, 6);
    expect(greenOnly.steps[0]!.resale).toBeCloseTo(50 * 1000, 6);
    expect(greenOnly.steps[0]!.net).toBeCloseTo(50 * -500, 6);
    // On the Leatherworking fixture 275–350, Devilsaur Gauntlets takes over at 320 instead of Living Leggings grinding to 2% green.
    const highRange = plan({ from: 275, to: 350 });
    expect(shape(highRange)).toEqual([
      [
        [275, 320, 15060],
        [320, 350, 15063],
      ],
      [],
    ]);
  });

  test("an exact score tie goes to the higher skill-up chance, then lower matCost, then the snapshot's own order", () => {
    // `craft 0` is green at skill 10 (chance 0.5, cost 4 → 8 a point); `craft 1` is orange (chance 1, cost 8). Same score, fewer crafts: craft 1.
    const green = recipe(0, { req: 1, yellow: 4, green: 10, gray: 20, matCost: 4, netProfit: 91 });
    const orange = recipe(1, { yellow: 100, green: 120, gray: 140, matCost: 8, netProfit: 87 });
    const twin = recipe(2, { yellow: 100, green: 120, gray: 140, matCost: 8, netProfit: 87 });
    const p = planLeveling([green, orange, twin], query({ mode: "mat_cost", from: 10, to: 11 }));
    expect(p.steps.map((s) => s.recipe.index)).toEqual([1]);
    expect(planLeveling([twin, orange, green], query({ mode: "mat_cost", from: 10, to: 11 })).steps.map((s) => s.recipe.index)).toEqual([1]);
    // Same score and chance in net mode: lower matCost wins over higher matCost even with a higher index.
    const heavyMats = recipe(0, { yellow: 100, green: 120, gray: 140, matCost: 5000, salePrice: 6316, deposit: 0, netProfit: 1000 }); // floor(6316*0.95)=6000 → cost -1000
    const lightMats = recipe(1, { yellow: 100, green: 120, gray: 140, matCost: 1000, salePrice: 2106, deposit: 0, netProfit: 1000 }); // floor(2106*0.95)=2000 → cost -1000
    expect(planLeveling([heavyMats, lightMats], query({ from: 10, to: 11 })).steps.map((s) => s.recipe.index)).toEqual([1]);
    // Profitable exact score tie with different chances: higher chance wins (orange -1000 × 1.0 beats yellow -2000 × 0.5).
    const greenDoubleProfit = recipe(0, { req: 1, yellow: 4, green: 10, gray: 20, matCost: 1000, salePrice: 3158, deposit: 0, netProfit: 2000 }); // floor(3158*0.95)=3000 → score -2000*0.5=-1000
    expect(planLeveling([greenDoubleProfit, lightMats], query({ from: 10, to: 11 })).steps.map((s) => s.recipe.index)).toEqual([1]);
    // A cheaper per-point price wins even when the per-craft price is higher.
    const cheap = recipe(3, { yellow: 10, green: 20, gray: 30, matCost: 3, netProfit: 92 }); // yellow at 10: chance 1 → 3 a point
    expect(planLeveling([orange, cheap], query({ mode: "mat_cost", from: 10, to: 11 })).steps.map((s) => [s.recipe.index, s.net])).toEqual([[3, 3]]);
  });

  test("the per-point choice follows the chance: a recipe is dropped for a dearer one once it goes yellow", () => {
    const early = recipe(0, { yellow: 10, green: 20, gray: 30, matCost: 10, netProfit: 85 }); // orange to 10, then 1 → 0.5
    const steady = recipe(1, { yellow: 100, green: 120, gray: 140, matCost: 11, netProfit: 84 }); // orange throughout
    const p = planLeveling([early, steady], query({ mode: "mat_cost", from: 1, to: 13 }));
    // At 10 and 11 the early recipe is still chance 1.0 and 0.95 (10 and 10.53 a point): cheaper than 11. At 12 it is 11.11: the steady one takes over.
    expect(p.steps.map((s) => [s.recipe.index, s.from, s.to, s.colors])).toEqual([
      [0, 1, 12, ["orange", "yellow"]],
      [1, 12, 13, ["orange"]],
    ]);
    expect(p.steps[0]!.chanceEnd).toBeCloseTo(0.95, 10);
  });

  test("cooldown crafts (transmutations) are left out by default even when they would pay for the whole stretch; included on request", () => {
    const transmute = recipe(0, { category: "Greater Transmutations", yellow: 300, green: 325, gray: 350, matCost: 100, salePrice: 100000, netProfit: 94900, demand: "HIGH", soldDayX10: 1300 });
    const potion = recipe(1, { category: "Potions", yellow: 300, green: 325, gray: 350, matCost: 6 });
    const p = planLeveling([transmute, potion], query({ from: 1, to: 5 }));
    expect(p.steps.map((s) => [s.recipe.index, s.net])).toEqual([[1, -356]]); // the potion sells: 4 × (6c of mats − 95c)
    expect(p.excluded.cooldown).toBe(1);
    expect(p.eligible).toBe(1);
    const withCooldowns = planLeveling([transmute, potion], query({ from: 1, to: 5, includeCooldowns: true }));
    expect(withCooldowns.steps.map((s) => [s.recipe.index, s.net, s.resale])).toEqual([[0, -94900 * 4, 95000 * 4]]);
    expect(withCooldowns.excluded.cooldown).toBe(0);
  });

  test("a profession with nothing usable is all gaps; an unknown profession is empty too; unpriced and unbanded recipes are counted, never planned", () => {
    const empty = planLeveling(RECIPES, query({ profession: "Tailoring" }));
    expect(empty).toMatchObject({ profession: "Tailoring", from: 1, to: 300, steps: [], gaps: [{ from: 1, to: 300 }], eligible: 0, shopping: { ah: [], vendor: [], subcraft: [] }, patterns: [] });
    expect(empty.excluded.unpriced).toBe(1);
    expect(empty.totals).toEqual({ crafts: 0, matCost: 0, resale: 0, deposit: 0, net: 0 });
    expect(planLeveling(RECIPES, query({ profession: "Necromancy" })).gaps).toEqual([{ from: 1, to: 300 }]);
    const unbanded = recipe(0, { req: UNKNOWN });
    const noYellow = recipe(1, { yellow: UNKNOWN });
    const unpriced = recipe(2, { matCost: UNKNOWN, salePrice: UNKNOWN, netProfit: UNKNOWN, demand: null, soldDayX10: UNKNOWN, reagents: [] });
    const p = planLeveling([unbanded, noYellow, unpriced, recipe(3)], query({ from: 1, to: 2 }));
    expect(p.steps.map((s) => s.recipe.index)).toEqual([3]);
    expect(p.excluded).toEqual({ ...p.excluded, unbanded: 2, unpriced: 1 });
    expect(planLeveling([unbanded], query({ from: 1, to: 3 })).gaps).toEqual([{ from: 1, to: 3 }]);
  });

  test("every point of a step uses the same recipe, steps are consecutive and in skill order, and the totals add up", () => {
    const p = plan();
    expect(p.steps.map((s) => [s.chanceStart, s.chanceEnd])).toEqual([
      [1, 0.02],
      [1, 1],
      [1, 1],
    ]);
    for (const [i, step] of p.steps.entries()) {
      expect(step.to).toBeGreaterThan(step.from);
      if (i > 0) expect(step.from).toBeGreaterThanOrEqual(p.steps[i - 1]!.to); // adjacent steps share a boundary
      expect(step.net).toBeCloseTo(step.matCost + step.deposit - step.resale, 6);
    }
    expect(p.totals.matCost).toBeCloseTo(p.steps.reduce((sum, s) => sum + s.matCost, 0), 6);
    const covered = [...p.steps.map((s) => s.to - s.from), ...p.gaps.map((g) => g.to - g.from)].reduce((a, b) => a + b, 0);
    expect(covered).toBe(299);
  });
});

describe("planLeveling: the class preference", () => {
  // Real outputs of the merged tiers, so the lookups are the shipped data's and not a mock's.
  const POTION = 118; // Minor Healing Potion: core for every class, and a consumable
  const ELIXIR = 2454; // Elixir of Strength: core for a Paladin, only useful for a Druid, and a consumable
  const LEGGINGS = 15060; // Living Leggings: core for a Druid, a piece of gear
  const GAUNTLETS = 15063; // Devilsaur Gauntlets: useful for a Paladin, a piece of gear
  const CRUSADER = 20034; // Enchant Weapon - Crusader: core for a Paladin, a formula with no item output
  /** A neutral craft (Arcanite Bar is nobody's) costing `copper` a point: orange, mat-cost mode, nothing credited. */
  const bar = (copper: number, index = 0): LevelingRecipe => recipe(index, { outputItemId: 12361, name: "Arcanite Bar", matCost: copper });
  const classed = (recipes: readonly LevelingRecipe[], wowClass: WowClass, patch: Partial<LevelingQuery> = {}): LevelingPlan =>
    planLeveling(recipes, query({ mode: "mat_cost", wowClass, ...patch }));
  const unclassed = (recipes: readonly LevelingRecipe[], patch: Partial<LevelingQuery> = {}): LevelingPlan => planLeveling(recipes, query({ mode: "mat_cost", ...patch }));
  /** `[recipe index, from, to, classTier]` per step, then the gaps. */
  const picked = (p: LevelingPlan) => [p.steps.map((s) => [s.recipe.index, s.from, s.to, s.classTier]), p.gaps];
  const potion = (index: number, copper: number): LevelingRecipe => recipe(index, { outputItemId: POTION, name: "Minor Healing Potion", matCost: copper });

  test("the knobs are the spec's: a core craft ranks at half its score, a useful one at three quarters, within 25 % of the cheapest craft, for two copies of a piece of gear", () => {
    expect([CLASS_CORE_DISCOUNT, CLASS_USEFUL_DISCOUNT, CLASS_COST_TOLERANCE, MAX_EQUIPPABLE_COPIES]).toEqual([0.5, 0.25, 0.25, 2]);
  });

  test("a core or useful craft for the class beats a slightly cheaper neutral one by a ranking discount only — every reported figure stays the craft's own", () => {
    const cheap = bar(80);
    const p = classed([cheap, potion(1, 100)], "Paladin", { from: 1, to: 5 }); // 25 % dearer: still within tolerance
    expect([p.wowClass, picked(p)]).toEqual(["Paladin", [[[1, 1, 5, "core"]], []]]);
    expect([p.steps[0]!.matCost, p.steps[0]!.resale, p.steps[0]!.net, p.totals.matCost, p.totals.net]).toEqual([400, 0, 400, 400, 400]); // 4 points × 100c: nothing is discounted
    expect(p.shopping.ah).toEqual([{ itemId: 3371, name: "Empty Vial", qty: 4, unitPrice: 6, cost: 24, source: "ah" }]); // and the list is the potion's own
    // Without a class the bar wins, exactly as before.
    expect(picked(unclassed([cheap, potion(1, 100)], { from: 1, to: 5 }))).toEqual([[[0, 1, 5, null]], []]);
    // Useful is the smaller discount (100c ranks at 75c, still under the 80c bar) and wears its own tier; the step reads the same.
    const elixir = (index: number, copper: number): LevelingRecipe => recipe(index, { outputItemId: ELIXIR, name: "Elixir of Strength", matCost: copper });
    const u = classed([cheap, elixir(1, 100)], "Druid", { from: 1, to: 5 });
    expect([picked(u), u.steps[0]!.matCost]).toEqual([[[[1, 1, 5, "useful"]], []], 400]);
  });

  test("the cost guardrail: more than 25 % dearer than the cheapest craft at that point, a class craft is passed over for the neutral one — no gap, nothing made ineligible", () => {
    const at = (copper: number) => classed([bar(80), potion(1, copper)], "Paladin", { from: 1, to: 3 });
    expect(picked(at(100))).toEqual([[[1, 1, 3, "core"]], []]); // exactly 25 % over 80c: the boundary is inclusive
    const over = at(101);
    expect(picked(over)).toEqual([[[0, 1, 3, null]], []]);
    expect([over.gaps, over.eligible, over.excluded]).toEqual([[], 2, { ...over.excluded }]);
    // Exactly at the boundary the craft is within tolerance at every skill point, whatever its skill-up chance: the
    // division by the chance must not let rounding hand scattered points to the neutral craft (100c ÷ 0.99 vs 80c ÷ 0.99 × 1.25).
    const both = (index: number, outputItemId: number, copper: number): LevelingRecipe => recipe(index, { outputItemId, matCost: copper, yellow: 1, green: 26, gray: 51 });
    const edge = classed([both(0, 12361, 80), both(1, POTION, 100)], "Paladin", { from: 1, to: 26 });
    expect(picked(edge)).toEqual([[[1, 1, 26, "core"]], []]);
    // A class craft that is itself the cheapest needs no tolerance; one that is the only craft is planned whatever it costs.
    expect(picked(classed([bar(500), potion(1, 100)], "Paladin", { from: 1, to: 3 }))).toEqual([[[1, 1, 3, "core"]], []]);
    expect(picked(classed([potion(1, 9000)], "Paladin", { from: 1, to: 3 }))).toEqual([[[1, 1, 3, "core"]], []]);
  });

  test("a profitable point prefers a class craft only while it keeps at least 75 % of the best profit, and never trades that profit for a loss; the money stays plain", () => {
    /** A craft that sells for floor(1053 × 0.95) = 1000c: 900c of mats nets −100c a craft, 920c nets −80c, 950c nets −50c. */
    const selling = (index: number, outputItemId: number, matCost: number): LevelingRecipe => recipe(index, { outputItemId, matCost, salePrice: 1053, netProfit: 1000 - matCost });
    const best = selling(0, 12361, 900);
    const near = selling(1, POTION, 920); // 80 % of the profit: within tolerance, and × 1.5 outranks it
    const p = planLeveling([best, near], query({ wowClass: "Paladin", from: 1, to: 4 }));
    expect(picked(p)).toEqual([[[1, 1, 4, "core"]], []]);
    expect([p.steps[0]!.matCost, p.steps[0]!.resale, p.steps[0]!.net, p.totals.net]).toEqual([2760, 3000, -240, -240]); // 3 × (920c of mats − 1000c of resale)
    expect(picked(planLeveling([best, selling(1, POTION, 950)], query({ wowClass: "Paladin", from: 1, to: 4 })))).toEqual([[[0, 1, 4, null]], []]); // half the profit: passed over
    // The useful tier's smaller boost (× 1.25) ranks −80c exactly with the best −100c: the tie goes to the class craft.
    expect(picked(planLeveling([best, selling(1, ELIXIR, 920)], query({ wowClass: "Druid", from: 1, to: 4 })))).toEqual([[[1, 1, 4, "useful"]], []]);
    // A class craft that costs money never beats a profitable one.
    const loss = recipe(2, { outputItemId: POTION, matCost: 1100, salePrice: 1053, netProfit: -100 });
    expect(picked(planLeveling([best, loss], query({ wowClass: "Paladin", from: 1, to: 4 })))).toEqual([[[0, 1, 4, null]], []]);
  });

  test("a free point takes only a free class craft, on the tie-break; a class craft that costs anything loses to a free neutral one", () => {
    expect(picked(classed([bar(0), potion(1, 0)], "Paladin", { from: 1, to: 2 }))).toEqual([[[1, 1, 2, "core"]], []]);
    expect(picked(classed([bar(0), potion(1, 1)], "Paladin", { from: 1, to: 2 }))).toEqual([[[0, 1, 2, null]], []]);
  });

  test("a piece of gear earns the bonus for one or two expected copies only (full, then half); a consumable or an enchant keeps it for every craft", () => {
    const leggings = recipe(1, { outputItemId: LEGGINGS, name: "Living Leggings", matCost: 120 }); // within 25 % of a 100c craft
    // Core for a Druid: the full bonus takes point 1 (60c), the halved one point 2 (90c), and from point 3 the plain 120c loses.
    expect(picked(classed([bar(100), leggings], "Druid", { from: 1, to: 6 }))).toEqual([[[1, 1, 3, "core"], [0, 3, 6, null]], []]);
    // Useful for a Paladin: the full 25 % discount wins point 1 (90c) and the halved one does not (105c), so point 2 already goes back.
    const gauntlets = recipe(2, { outputItemId: GAUNTLETS, name: "Devilsaur Gauntlets", matCost: 120 });
    expect(picked(classed([bar(100), gauntlets], "Paladin", { from: 1, to: 6 }))).toEqual([[[2, 1, 2, "useful"], [0, 2, 6, null]], []]);
    // A consumable is never capped: the same 120c potion takes every point, and so does an enchant, which has no item to keep.
    expect(picked(classed([bar(100), potion(1, 120)], "Paladin", { from: 1, to: 6 }))).toEqual([[[1, 1, 6, "core"]], []]);
    const crusader = recipe(3, { outputItemId: 0, spellId: CRUSADER, name: "Enchant Weapon - Crusader", matCost: 120 });
    expect(picked(classed([bar(100), crusader], "Paladin", { from: 1, to: 6 }))).toEqual([[[3, 1, 6, "core"]], []]);
    // The copies are expected crafts (1 ÷ chance): at 60c a point costing 60c → 120c → 124.4c, the leggings are through their bonus by
    // point 3 even though they are still within tolerance there; the potion at the same price is not.
    const fading = recipe(1, { outputItemId: LEGGINGS, name: "Living Leggings", matCost: 60, yellow: 1, green: 2, gray: 30 });
    expect(picked(classed([bar(100), fading], "Druid", { from: 1, to: 4 }))).toEqual([[[1, 1, 3, "core"], [0, 3, 4, null]], []]);
    expect(picked(classed([bar(100), { ...fading, outputItemId: POTION }], "Druid", { from: 1, to: 4 }))).toEqual([[[1, 1, 4, "core"]], []]);
    // Gear that comes back later in the plan (the cheapest again on its plain price) is still badged with its tier.
    expect(picked(classed([{ ...bar(100), yellow: 4, green: 4, gray: 4 }, leggings], "Druid", { from: 1, to: 5 }))).toEqual([
      [
        [1, 1, 3, "core"],
        [0, 3, 4, null],
        [1, 4, 5, "core"],
      ],
      [],
    ]);
  });

  test("an exact tie at the discounted score goes to the higher discount, whatever the snapshot order, before the usual chance / cost tie-breaks", () => {
    // A profitable point: −100c is the best profit. Core at −80c (× 1.5) and useful at −96c (× 1.25) both rank at −120c: core wins.
    /** A craft selling for floor(1053 × 0.95) = 1000c. */
    const selling = (index: number, outputItemId: number, matCost: number): LevelingRecipe => recipe(index, { outputItemId, matCost, salePrice: 1053, netProfit: 1000 - matCost });
    const best = selling(0, 12361, 900);
    const core = selling(1, POTION, 920);
    const useful = selling(2, ELIXIR, 904); // useful for a Druid
    for (const order of [[best, core, useful], [useful, core, best], [core, useful, best]]) {
      expect(picked(planLeveling(order, query({ wowClass: "Druid", from: 1, to: 2 }))), order.map((r) => r.index).join("")).toEqual([[[1, 1, 2, "core"]], []]);
    }
    // Useful over neutral at an equal rank: for a Druid −80c × 1.25 = −100c ties the best profit exactly, and the higher discount wins it.
    expect(picked(planLeveling([best, selling(1, ELIXIR, 920)], query({ wowClass: "Druid", from: 1, to: 2 })))).toEqual([[[1, 1, 2, "useful"]], []]);
    // A free point: every free craft ranks at 0c, and the higher discount settles it — core, then useful, then the neutral one.
    expect(picked(classed([bar(0), potion(1, 0), recipe(2, { outputItemId: ELIXIR, matCost: 0 })], "Druid", { from: 1, to: 2 }))).toEqual([[[1, 1, 2, "core"]], []]);
    expect(picked(classed([bar(0), recipe(2, { outputItemId: ELIXIR, matCost: 0 })], "Druid", { from: 1, to: 2 }))).toEqual([[[2, 1, 2, "useful"]], []]);
    // Without a class the plain scores decide, as before.
    expect(picked(unclassed([bar(80), potion(1, 120), recipe(2, { outputItemId: ELIXIR, matCost: 80 })], { from: 1, to: 2 }))).toEqual([[[0, 1, 2, null]], []]); // 80c = 80c: the snapshot's own order
  });

  test("no class, no change: the plan carries neither class nor tier, and a class nothing in a plan is relevant for moves nothing but the class it names", () => {
    expect(DEFAULT_LEVELING_QUERY.wowClass).toBeNull();
    for (const patch of [{}, { mode: "mat_cost" as const }, { profession: "Blacksmithing" }, { profession: "Leatherworking", from: 100, to: 350, spec: "Tribal Leatherworking", skip: [6] }]) {
      const p = plan(patch);
      expect(p.wowClass, JSON.stringify(patch)).toBeNull();
      expect(p.steps.map((s) => s.classTier), JSON.stringify(patch)).toEqual(p.steps.map(() => null));
    }
    // Alchemy's one priced craft, Arcanite Bar, is nobody's: every class plans it exactly as before.
    const alchemy = planLeveling(RECIPES, query({ profession: "Alchemy" }));
    for (const wowClass of WOW_CLASSES) expect({ ...planLeveling(RECIPES, query({ profession: "Alchemy", wowClass })), wowClass: null }, wowClass).toEqual(alchemy);
  });

  test("on the sample: the steps wear the class's tier — Arcanite Skeleton Key is a Shaman's core craft, a Warrior's useful one, nothing to a Mage — while the plan, its eligibility and its money do not move", () => {
    const plain = planLeveling(RECIPES, query({ profession: "Blacksmithing" }));
    expect(shoppingListText(plain).split("\n")[0]).toBe("Shopping list — Blacksmithing 1–300 (net of resale)");
    for (const [wowClass, classTier] of [
      ["Shaman", "core"],
      ["Warrior", "useful"],
      ["Mage", null],
    ] as const) {
      const p = planLeveling(RECIPES, query({ profession: "Blacksmithing", wowClass }));
      expect(p.steps.map((s) => [s.recipe.outputItemId, s.classTier]), wowClass).toEqual([[15872, classTier]]);
      expect([p.gaps, p.eligible, p.excluded, p.totals], wowClass).toEqual([plain.gaps, plain.eligible, plain.excluded, plain.totals]);
      expect(shoppingListText(p).split("\n")[0]).toBe(`Shopping list — Blacksmithing 1–300 for ${wowClass} (net of resale)`);
    }
  });
});

describe("copy-ready text and CSV rows", () => {
  test("the plain-text list says what to buy where, how many, at what price, and which patterns to pick up", () => {
    const text = shoppingListText(plan({ from: 250, to: 300 }));
    expect(text.split("\n")).toEqual([
      "Shopping list — Leatherworking 250–300 (net of resale)",
      "Buy on the Auction House:",
      "  150 × Essence of Water — 21g 00s each, 3150g 00s for 150.0 expected",
      "  25 × Rugged Hide — 62c each, 15s 50c for 25.0 expected",
      "  500 × Rugged Leather — 2c each, 10s for 500.0 expected",
      "Vendor:",
      "  75 × Rugged Thread — 50s each, 37g 50s for 75.0 expected",
      "Craft yourself (cheaper than buying):",
      "  100 × Cured Rugged Hide — 50s 62c each, 50g 62s for 100.0 expected",
      "Patterns to pick up (not from the trainer):",
      "  Living Leggings — drop",
      "Expected crafts 50.0 · mats 3238g 37s 50c · resale 4171g 09s 25c · net -925g 89s 75c",
    ]);
    expect(shoppingListText(plan({ sources: ["trainer"], from: 250, to: 300 }))).not.toContain("Patterns to pick up");
    expect(shoppingListText(plan({ profession: "Tailoring" })).split("\n")).toEqual([
      "Shopping list — Tailoring 1–300 (net of resale)",
      "Expected crafts 0.0 · mats 0c · resale 0c · net 0c",
    ]);
    expect(shoppingListText(plan({ mode: "mat_cost", from: 250, to: 276 }))).toContain("(keep everything)");
  });

  test("the Auctionator lines are one exact-name search per Auction House item", () => {
    expect(auctionatorLines(plan({ from: 250, to: 300 }))).toBe('"Essence of Water"\n"Rugged Hide"\n"Rugged Leather"');
    expect(auctionatorLines(plan({ from: 250, to: 275 }))).toBe('"Rugged Hide"');
    expect(auctionatorLines(plan({ sources: ["trainer"] }))).toBe('"Rugged Hide"\n"Thick Leather"'); // the trainer Belt still buys its leather off the AH
    // A quote inside a name cannot break out of the exact search.
    const quoted = planLeveling([recipe(0, { reagents: [{ itemId: 1, qty: 1, unitPrice: 1, source: "ah", name: 'The "Big" Vial' }] })], query({ from: 1, to: 2 }));
    expect(auctionatorLines(quoted)).toBe('"The Big Vial"');
  });

  test("the plan CSV has one row per step with money in copper; the shopping CSV is split by section", () => {
    const p = plan({ from: 250, to: 300 });
    const rows = levelingCsvRows(p);
    expect(LEVELING_CSV_HEADER).toHaveLength(19);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual([
      1, 250, 275, "Cured Rugged Hide", 19053, 15407, "Leatherworking", null, "trainer", null, "orange", 100, 100, 25, 126550, 148425, 0, -21875, "1 × Rugged Hide (ah), 1 × Rugged Thread (vendor)",
    ]);
    expect(rows[1]!.slice(0, 10)).toEqual([2, 275, 300, "Living Leggings", 19067, 15060, "Leatherworking", "Elemental Leatherworking", "drop", null]);
    expect(rows[1]!.slice(10)).toEqual(["orange", 100, 100, 25, 32257200, 41562500, 68200, -9237100, "20 × Rugged Leather (ah), 6 × Essence of Water (ah), 4 × Cured Rugged Hide (subcraft), 2 × Rugged Thread (vendor)"]);
    const belt = levelingCsvRows(plan())[0]!;
    expect(belt.slice(0, 5)).toEqual([1, 100, 170, "Charger's Belt", 19055]);
    expect(belt.slice(8, 11)).toEqual(["trainer", null, "orange → yellow → green"]);
    // A custom Forever recipe has no spell id: null, never -1.
    const quest = levelingCsvRows(plan({ sources: ["quest"] }))[0]!;
    expect(quest.slice(0, 11)).toEqual([1, 285, 300, "Item #9375", null, 9375, "Leatherworking", "Tribal Leatherworking", "quest", null, "orange"]); // a custom Forever recipe has no spell id: null, never -1
    expect(SHOPPING_CSV_HEADER).toEqual(["Section", "Item ID", "Item", "Need", "Expected", "Unit price (copper)", "Cost (copper)"]);
    expect(shoppingCsvRows(p)).toEqual([
      ["AH", 7078, "Essence of Water", 150, 150, 210000, 31500000],
      ["AH", 8171, "Rugged Hide", 25, 25, 62, 1550],
      ["AH", 8170, "Rugged Leather", 500, 500, 2, 1000],
      ["Vendor", 14341, "Rugged Thread", 75, 75, 5000, 375000],
      ["Craft yourself", 15407, "Cured Rugged Hide", 100, 100, 5062, 506200],
    ]);
    expect(shoppingCsvRows(plan({ profession: "Tailoring" }))).toEqual([]);
  });

  test("needOf rounds an expected quantity up to what to buy", () => {
    expect(needOf(20)).toBe(20);
    expect(needOf(20.0001)).toBe(21);
    expect(needOf(19.9999)).toBe(20);
    expect(needOf(0)).toBe(0);
  });
});

describe("specsForProfession: each profession's own specializations, in the payload's order", () => {
  const of = (profession: string) => specsForProfession(PAYLOAD, profession);

  test("the fixture mirrors the live data: Blacksmithing 5, Engineering 2, Leatherworking 3, the other five professions none", () => {
    expect(of("Blacksmithing")).toEqual(["Armorsmith", "Weaponsmith", "Master Axesmith", "Master Swordsmith", "Master Hammersmith"]);
    expect(of("Engineering")).toEqual(["Goblin Engineer", "Gnomish Engineer"]);
    expect(of("Leatherworking")).toEqual(["Elemental Leatherworking", "Tribal Leatherworking", "Dragonscale Leatherworking"]);
    for (const profession of ["Alchemy", "Cooking", "Enchanting", "First Aid", "Tailoring", "Necromancy", ""]) expect(of(profession), profession).toEqual([]);
  });

  test("the order is the specs table's, not the recipes'; a spec named twice is offered once; one no recipe names is not offered; no table, no specs", () => {
    const row = (profIdx: number, specIdx: number): CraftsPayload["recipes"][number] => [0, 0, 1, profIdx, 0, 0, 0, 0, 0, 0, 0, [], -1, 0, specIdx, 1];
    const payload: Pick<CraftsPayload, "recipes" | "professions" | "specs"> = { professions: ["A", "B"], specs: ["B1", "A2", "A1", "B2"], recipes: [row(0, 2), row(0, 1), row(0, 1), row(1, 0)] };
    expect(specsForProfession(payload, "A")).toEqual(["A2", "A1"]);
    expect(specsForProfession(payload, "B")).toEqual(["B1"]);
    expect(specsForProfession({ ...payload, specs: undefined as never }, "A")).toEqual([]);
  });
});
