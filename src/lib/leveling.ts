/**
 * The Profession Leveling Planner (`/leveling` and the MCP's `plan_leveling`): the cheapest way from one skill
 * point to another with the `crafts` snapshot's live prices. Pure (no DOM, no React) and free of the `/crafts`
 * board's own module on purpose, so the Pages Function imports it too.
 *
 * The model. A recipe craftable at skill `s` (`req ≤ s`) has a skill-up chance by difficulty colour at that
 * point: orange 100 %, yellow falling linearly from 100 % at `yellow` to 50 % at `green`, green falling from
 * 50 % to 0 at `gray`, gray never (the vanilla rule `chance = (gray − skill) / (gray − yellow)`, with green the
 * midpoint). Expected crafts per skill point = `1 / chance`. Net-loss crafts (`cost ≥ 0`) rank by expected cost
 * per point (`cost / chance`); profitable crafts (`cost < 0`) rank by `cost × chance` so higher skill-up chance
 * (orange / yellow) beats near-gray green instead of farming paper profit by failing skill-ups. Without a class, every
 * skill point is decided on its own — nothing carries between points (with a class, expected gear copies carry so the
 * class bonus lasts one or two copies) — grouped into consecutive steps of the same recipe, with honest expected
 * totals (`1 / chance` per point).
 *
 * The objective. `mat_cost` pays the full reagent cost of every craft. `net` credits what the output sells for
 * (the board's own conservative sale net of the 5 % AH cut, less the expected deposit) — but only for an output
 * that really sells: an AH price and proven demand (MED / HIGH with at least one confident sale), never BoP.
 * Everything else costs its full reagent cost, as if kept.
 *
 * The class preference. With a `wowClass` the planner favours crafts that class actually uses while leveling (the
 * verified `core` / `useful` tiers of `classLeveling.ts`) — as a discount on the ranking score only, never on the
 * reported money, only while the craft stays within 25 % of the cheapest craft at that skill point, and for one or
 * two copies of a piece of gear. Nothing is ever made ineligible, so a class never dead-ends a path; without a class
 * the plan is exactly what it was.
 */
import type { CraftEvalRow, CraftMatSource, CraftsPayload, DemandConfidence } from "../types/ah";
import { formatMoney } from "./money";
import { classRelevanceOf, isConsumableOutput, type ClassTier, type WowClass } from "./classLeveling";

export const UNKNOWN = -1; // the crafts payload's "unknown" marker
export const DEFAULT_LEVEL_FROM = 1;
export const DEFAULT_LEVEL_TO = 300;
/** Skill points are clamped to `[1, 999]`: no profession's bands run higher in the data. */
export const MAX_SKILL_POINT = 999;
export const DEFAULT_MAT_SOURCES: readonly CraftMatSource[] = ["ah", "vendor", "subcraft"];
/** The pattern source every trainer teaches; a recipe without it needs a pattern picked up elsewhere. */
export const TRAINER = "trainer";

/**
 * A recipe's pattern sources: one bit of `source_mask` per `sources` kind. No bit and no pattern item is how the export
 * encodes the standard trainer-taught recipes (515 of them, against 18 on the explicit `trainer` bit), so those read
 * as the trainer's own. Anything else without a bit — an unknown mask, or a pattern item whose source was never
 * listed — stays unknown: it is not trainer-taught.
 */
export function patternSources(sourceMask: number, patternId: number, kinds: readonly string[] | undefined): string[] {
  if (sourceMask > 0) return (kinds ?? []).filter((_, i) => (sourceMask & (1 << i)) !== 0);
  return sourceMask === 0 && patternId < 0 ? [TRAINER] : [];
}

/**
 * The specializations `profession`'s recipes name, in the payload's own `specs` order — empty for a profession that
 * has none (Alchemy, Cooking, Enchanting, First Aid, Tailoring).
 */
export function specsForProfession(payload: Pick<CraftsPayload, "recipes" | "professions" | "specs">, profession: string): string[] {
  const named = new Set(payload.recipes.filter((recipe) => (payload.professions[recipe[3]] ?? "") === profession).map((recipe) => recipe[14]));
  return (payload.specs ?? []).filter((_, i) => named.has(i));
}

/** `spec` when it is one of `profession`'s specializations; any profession (null) keeps any, and so does a caller without `specsOf`. */
export function scopedSpec(spec: string | null, profession: string | null, specsOf?: (profession: string) => readonly string[]): string | null {
  return spec === null || profession === null || specsOf === undefined || specsOf(profession).includes(spec) ? spec : null;
}

export type LevelingMode = "net" | "mat_cost";
export const LEVELING_MODES: readonly LevelingMode[] = ["net", "mat_cost"];
export type SkillColor = "orange" | "yellow" | "green" | "gray";
export const AH_CUT_FACTOR = 0.95; // ah_quant.AH_CUT_FACTOR: the sale nets floor(sale × 0.95) per unit

const DEMAND_BY_IDX: readonly (DemandConfidence | undefined)[] = ["LOW", "MED", "HIGH"];
const NO_EVAL: CraftEvalRow = [UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, []];

export interface LevelingReagent {
  itemId: number;
  qty: number;
  /** Unit price paid in copper (`UNKNOWN` when the recipe did not price). */
  unitPrice: number;
  /** Where the unit came from; null when unknown. */
  source: CraftMatSource | null;
  name: string | null;
}

/** What the solver needs of one recipe: `recipes[i]` + `eval[i]` with names joined by `nameOf`. */
export interface LevelingRecipe {
  index: number;
  spellId: number;
  outputItemId: number;
  outputQty: number;
  name: string | null;
  /** The output's Blizzard icon (the UI's join; the solver itself never reads it). */
  icon: string | null;
  profession: string; // "" when the index is unknown
  category: string;
  req: number;
  yellow: number;
  green: number;
  gray: number;
  patternId: number;
  sources: string[];
  spec: string;
  /** `1` BoE / commodity, `0` BoP, `-1` unverified. */
  boe: 1 | 0 | -1;
  matCost: number;
  salePrice: number;
  deposit: number;
  netProfit: number;
  demand: DemandConfidence | null;
  soldDayX10: number;
  reagents: readonly LevelingReagent[];
}

/** Every recipe of the payload in the solver's shape; an item `nameOf` does not know joins as null. `iconOf` is the UI's optional icon join. */
export function levelingRecipes(payload: CraftsPayload, nameOf: (itemId: number) => string | null, iconOf: (itemId: number) => string | null = () => null): LevelingRecipe[] {
  const table = <T>(values: readonly T[] | undefined, idx: number): T | undefined => (values && idx >= 0 ? values[idx] : undefined);
  const matSources = payload.mat_sources ?? DEFAULT_MAT_SOURCES;
  const name = (itemId: number): string | null => (itemId > 0 ? nameOf(itemId) : null);
  return payload.recipes.map((recipe, index) => {
    const [spellId, outputItemId, outputQty, profIdx, req, y, g, gr, catIdx, , , pairs, patternId, sourceMask, specIdx, boeRaw] = recipe;
    const ev: CraftEvalRow = payload.eval[index] ?? NO_EVAL;
    return {
      index,
      spellId,
      outputItemId,
      outputQty,
      name: name(outputItemId),
      icon: outputItemId > 0 ? iconOf(outputItemId) : null,
      profession: table(payload.professions, profIdx) ?? "",
      category: table(payload.categories, catIdx) ?? "",
      req,
      yellow: y,
      green: g,
      gray: gr,
      patternId,
      sources: patternSources(sourceMask, patternId, payload.sources),
      spec: table(payload.specs, specIdx) ?? "",
      boe: boeRaw === 0 ? 0 : boeRaw === UNKNOWN ? UNKNOWN : 1,
      matCost: ev[1],
      salePrice: ev[2],
      deposit: ev[3],
      netProfit: ev[4],
      demand: DEMAND_BY_IDX[ev[6]] ?? null,
      soldDayX10: ev[7],
      reagents: pairs.map(([itemId, qty], i): LevelingReagent => {
        const priced = ev[12].find(([reagentIdx]) => reagentIdx === i);
        return { itemId, qty, unitPrice: priced ? priced[1] : UNKNOWN, source: priced ? (table(matSources, priced[2]) ?? null) : null, name: name(itemId) };
      }),
    };
  });
}

export const craftName = (recipe: Pick<LevelingRecipe, "outputItemId" | "name">): string => (recipe.name && recipe.name.trim().length > 0 ? recipe.name : `Item #${recipe.outputItemId}`);
const reagentName = (reagent: Pick<LevelingReagent, "itemId" | "name">): string => (reagent.name && reagent.name.trim().length > 0 ? reagent.name : `Item #${reagent.itemId}`);

/** Cooldown crafts — the transmutations — can be made once a day, so a plan needing twenty is twenty days. */
export const isCooldownCraft = (recipe: Pick<LevelingRecipe, "category">): boolean => /transmut/i.test(recipe.category);

/**
 * The difficulty colour of a recipe at a skill point: orange up to `yellow`, yellow up to `green`, green up to
 * `gray`, gray beyond; null below `req` (not craftable yet) or without the bands.
 */
export function skillColor(req: number, yellow: number, green: number, gray: number, skill: number): SkillColor | null {
  if (req < 0 || yellow < 0 || green < 0 || gray < 0) return null;
  if (skill < req) return null;
  if (skill < yellow) return "orange";
  if (skill < green) return "yellow";
  if (skill < gray) return "green";
  return "gray";
}

/**
 * The chance (0..1) that one craft of the recipe grants a skill point at `skill`; null when it cannot be crafted
 * there or has no bands. Orange is 1, yellow ramps 1 → 0.5, green 0.5 → 0, gray 0. Coinciding thresholds and
 * `-1`s are guarded: with `req = yellow` the recipe is never orange (100 % at exactly yellow, as in the client),
 * and a recipe whose bands all coincide is gray from the start.
 */
export function skillUpChance(req: number, yellow: number, green: number, gray: number, skill: number): number | null {
  const color = skillColor(req, yellow, green, gray, skill);
  if (color === null || color === "gray") return color === null ? null : 0;
  if (color === "orange") return 1;
  if (color === "yellow") return 1 - (0.5 * (skill - yellow)) / (green - yellow);
  return (0.5 * (gray - skill)) / (gray - green);
}

/** The sale as the exporter counts it: `floor(sale × 0.95)` per unit, times the output quantity; 0 without an AH price. */
export const grossSale = (recipe: Pick<LevelingRecipe, "salePrice" | "outputQty">): number => (recipe.salePrice > 0 ? Math.floor(recipe.salePrice * AH_CUT_FACTOR) * recipe.outputQty : 0);

/** An output that really sells: an AH price, MED / HIGH demand backed by a confident sale, and never BoP. */
export function sellsOnAh(recipe: Pick<LevelingRecipe, "salePrice" | "boe" | "demand" | "soldDayX10" | "matCost">): boolean {
  if (!(recipe.salePrice > 0) || recipe.boe === 0 || recipe.matCost === UNKNOWN) return false;
  return recipe.demand !== null && recipe.demand !== "LOW" && recipe.soldDayX10 > 0;
}

/** What one craft costs the leveler under the objective: reagent cost, plus expected deposit less resale when the output sells (`net` only). */
export function craftCost(recipe: Pick<LevelingRecipe, "matCost" | "salePrice" | "outputQty" | "deposit" | "boe" | "demand" | "soldDayX10">, mode: LevelingMode): number {
  if (recipe.matCost === UNKNOWN) return UNKNOWN;
  if (mode === "mat_cost" || !sellsOnAh(recipe)) return recipe.matCost;
  return recipe.matCost + (recipe.deposit > 0 ? recipe.deposit : 0) - grossSale(recipe);
}

// ---------------------------------------------------------------------------
// The query
// ---------------------------------------------------------------------------

export interface LevelingQuery {
  /** One of the payload's `professions`. */
  profession: string;
  from: number;
  to: number;
  mode: LevelingMode;
  /** The pattern sources allowed; empty = any source (and recipes of unknown source). */
  sources: readonly string[];
  /** A specialization the crafter holds: recipes needing another one are left out. */
  spec: string | null;
  /** Leave out bind-on-pickup outputs. */
  excludeBop: boolean;
  /** Include cooldown crafts (transmutations): off by default. */
  includeCooldowns: boolean;
  /** Recipe indices (`recipes[i]` of the snapshot) to plan around. */
  skip: readonly number[];
  /** The class the crafts are for: its `core` / `useful` crafts are preferred (softly). Null = any class, as before. */
  wowClass: WowClass | null;
}

export const DEFAULT_LEVELING_QUERY: LevelingQuery = { profession: "", from: DEFAULT_LEVEL_FROM, to: DEFAULT_LEVEL_TO, mode: "net", sources: [], spec: null, excludeBop: false, includeCooldowns: false, skip: [], wowClass: null };

/** Clamps any safe integer skill point to `[1, MAX_SKILL_POINT]`, falling back for non-integer values. */
export const clampSkillPoint = (value: number, fallback: number): number =>
  Number.isSafeInteger(value) ? Math.min(MAX_SKILL_POINT, Math.max(1, value)) : fallback;

/** Whole skill points inside `[1, MAX_SKILL_POINT]`; the plan runs from the lower to the higher. */
export function clampSkillRange(from: number, to: number): { from: number; to: number } {
  const a = clampSkillPoint(from, DEFAULT_LEVEL_FROM);
  const b = clampSkillPoint(to, DEFAULT_LEVEL_TO);
  return a <= b ? { from: a, to: b } : { from: b, to: a };
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

export interface LevelingStep {
  recipe: LevelingRecipe;
  /** The first skill point the step gains (`chance` at this skill). */
  from: number;
  /** The skill reached: the step covers `[from, to)`. */
  to: number;
  /** Expected crafts for the whole step (fractional). */
  crafts: number;
  /** Expected reagent cost, copper. */
  matCost: number;
  /** Expected resale (the conservative sale net of the AH cut), copper; 0 when the output does not sell. */
  resale: number;
  /** Expected forfeited deposit paid on the sale, copper; 0 when the output does not sell. */
  deposit: number;
  /** `matCost + deposit − resale`: the step's expected outlay (negative = a profit). */
  net: number;
  /** The colours the step passes through, e.g. `["orange", "yellow"]`. */
  colors: SkillColor[];
  /** The skill-up chance at `from` and at `to − 1`. */
  chanceStart: number;
  chanceEnd: number;
  /** How the chosen class takes to the craft — why it was preferred; null for any other craft, and always without a class. */
  classTier: ClassTier | null;
}

/** A stretch of skill points no eligible recipe can gain under the active filters. */
export interface LevelingGap {
  from: number;
  to: number;
}

export interface ShoppingItem {
  itemId: number;
  name: string;
  /** Expected quantity (fractional). */
  qty: number;
  unitPrice: number;
  /** Expected cost, copper (fractional). */
  cost: number;
  source: CraftMatSource | null;
}

export interface ShoppingList {
  /** Bought off the Auction House, dearest line first. */
  ah: ShoppingItem[];
  vendor: ShoppingItem[];
  /** Cheaper to craft from the profession's own recipes than to buy. */
  subcraft: ShoppingItem[];
}

/** True when every section is empty: nothing to buy, vendor, or craft. */
export const isShoppingEmpty = (list: ShoppingList): boolean => list.ah.length + list.vendor.length + list.subcraft.length === 0;

/** Why a recipe of the profession is not usable under the query; the gap notice explains itself with these. */
export type Exclusion = "unpriced" | "unbanded" | "bop" | "source" | "spec" | "cooldown" | "skipped";
export const EXCLUSIONS: readonly Exclusion[] = ["unpriced", "unbanded", "bop", "source", "spec", "cooldown", "skipped"];
export const EXCLUSION_LABEL: Record<Exclusion, string> = {
  unpriced: "unpriced (a reagent has no AH, vendor, or sub-craft price)",
  unbanded: "without skill bands",
  bop: "bind-on-pickup",
  source: "need another pattern source",
  spec: "need another specialization",
  cooldown: "cooldown crafts (transmutations)",
  skipped: "skipped",
};

export interface LevelingPlan {
  profession: string;
  from: number;
  to: number;
  mode: LevelingMode;
  steps: LevelingStep[];
  gaps: LevelingGap[];
  shopping: ShoppingList;
  /** The steps' recipes whose pattern is not taught by a trainer, in step order. */
  patterns: LevelingRecipe[];
  totals: { crafts: number; matCost: number; resale: number; deposit: number; net: number };
  /** How many of the profession's recipes the query can use. */
  eligible: number;
  /** How many of the profession's recipes each rule left out (every recipe counts once). */
  excluded: Record<Exclusion, number>;
  /** The class the crafts are preferred for; null when none was chosen. */
  wowClass: WowClass | null;
}

const exclusionOf = (recipe: LevelingRecipe, query: LevelingQuery): Exclusion | null => {
  if (recipe.matCost === UNKNOWN) return "unpriced";
  if (recipe.req < 0 || recipe.yellow < 0 || recipe.green < 0 || recipe.gray < 0) return "unbanded";
  if (query.excludeBop && recipe.boe === 0) return "bop";
  if (query.sources.length > 0 && !recipe.sources.some((source) => query.sources.includes(source))) return "source";
  if (query.spec !== null && recipe.spec !== "" && recipe.spec !== query.spec) return "spec";
  if (!query.includeCooldowns && isCooldownCraft(recipe)) return "cooldown";
  if (query.skip.includes(recipe.index)) return "skipped";
  return null;
};

/**
 * The cheapest path from `query.from` to `query.to` over `recipes`. Consecutive skill points that pick the same
 * recipe form one step; a point with no eligible recipe (nothing learnable yet, or everything gray or filtered
 * out) opens a gap. Net-loss recipes rank by `cost / chance` and profitable recipes by `cost * chance`; exact
 * ties break by higher skill-up chance, lower reagent cost, then the snapshot's own order, so the plan is
 * deterministic.
 *
 * With a `wowClass`, a `core` or `useful` craft for it ranks at a discount instead — see `classScore` — and a tie
 * at an equal score goes to the higher discount first. Every craft stays eligible and every reported figure is the
 * plain one; without a class nothing is computed differently.
 */
export function planLeveling(recipes: readonly LevelingRecipe[], query: LevelingQuery): LevelingPlan {
  const range = clampSkillRange(query.from, query.to);
  const excluded: Record<Exclusion, number> = { unpriced: 0, unbanded: 0, bop: 0, source: 0, spec: 0, cooldown: 0, skipped: 0 };
  const eligible: { recipe: LevelingRecipe; cost: number }[] = [];
  for (const recipe of recipes) {
    if (query.profession !== "" && recipe.profession !== query.profession) continue;
    const reason = exclusionOf(recipe, query);
    if (reason === null) eligible.push({ recipe, cost: craftCost(recipe, query.mode) });
    else excluded[reason] += 1;
  }
  const drafts: { recipe: LevelingRecipe; from: number; chances: number[]; colors: SkillColor[] }[] = [];
  const gaps: LevelingGap[] = [];
  const wowClass = query.wowClass;
  // The expected crafts of each piece of gear picked so far: its class bonus lasts one or two copies.
  const plannedCrafts = new Map<number, number>();
  for (let skill = range.from; skill < range.to; skill++) {
    // With a class, the cheapest plain score at this point is the yardstick for every class craft's cost tolerance.
    let cheapest = Infinity;
    if (wowClass !== null) {
      for (const { recipe, cost } of eligible) {
        const chance = skillUpChance(recipe.req, recipe.yellow, recipe.green, recipe.gray, skill);
        if (chance !== null && chance > 0) cheapest = Math.min(cheapest, baseScore(cost, chance));
      }
    }
    let best: { recipe: LevelingRecipe; chance: number } | null = null;
    let bestScore = Infinity;
    let bestDiscount = 0;
    for (const { recipe, cost } of eligible) {
      const chance = skillUpChance(recipe.req, recipe.yellow, recipe.green, recipe.gray, skill);
      if (chance === null || chance <= 0) continue;
      const score = baseScore(cost, chance);
      const discount = wowClass === null ? 0 : classDiscount(recipe, wowClass, plannedCrafts);
      const ranked = discount > 0 ? classScore(score, cheapest, discount) : score;
      const better =
        ranked < bestScore ||
        (ranked === bestScore && best !== null && discount > bestDiscount) ||
        (ranked === bestScore &&
          best !== null &&
          discount === bestDiscount &&
          (chance > best.chance ||
            (chance === best.chance &&
              (recipe.matCost < best.recipe.matCost || (recipe.matCost === best.recipe.matCost && recipe.index < best.recipe.index)))));
      if (better) {
        best = { recipe, chance };
        bestScore = ranked;
        bestDiscount = discount;
      }
    }
    const draft = drafts[drafts.length - 1];
    const gap = gaps[gaps.length - 1];
    if (best === null) {
      if (gap && gap.to === skill) gap.to = skill + 1;
      else gaps.push({ from: skill, to: skill + 1 });
      continue;
    }
    if (wowClass !== null && isGear(best.recipe)) {
      const { outputItemId } = best.recipe;
      plannedCrafts.set(outputItemId, (plannedCrafts.get(outputItemId) ?? 0) + 1 / best.chance);
    }
    const color = skillColor(best.recipe.req, best.recipe.yellow, best.recipe.green, best.recipe.gray, skill)!;
    if (draft && draft.recipe.index === best.recipe.index && draft.from + draft.chances.length === skill) {
      draft.chances.push(best.chance);
      if (draft.colors[draft.colors.length - 1] !== color) draft.colors.push(color);
    } else {
      drafts.push({ recipe: best.recipe, from: skill, chances: [best.chance], colors: [color] });
    }
  }
  const steps: LevelingStep[] = drafts.map((draft): LevelingStep => {
    const crafts = draft.chances.reduce((sum, chance) => sum + 1 / chance, 0);
    const sells = query.mode === "net" && sellsOnAh(draft.recipe);
    const matCost = crafts * draft.recipe.matCost;
    const resale = sells ? crafts * grossSale(draft.recipe) : 0;
    const deposit = sells && draft.recipe.deposit > 0 ? crafts * draft.recipe.deposit : 0;
    return {
      recipe: draft.recipe,
      from: draft.from,
      to: draft.from + draft.chances.length,
      crafts,
      matCost,
      resale,
      deposit,
      net: matCost + deposit - resale,
      colors: draft.colors,
      chanceStart: draft.chances[0]!,
      chanceEnd: draft.chances[draft.chances.length - 1]!,
      classTier: wowClass === null ? null : classRelevanceOf(draft.recipe, wowClass),
    };
  });
  return {
    profession: query.profession,
    from: range.from,
    to: range.to,
    mode: query.mode,
    steps,
    gaps,
    shopping: shoppingList(steps),
    patterns: patternsNeeded(steps),
    totals: steps.reduce(
      (sum, step) => ({ crafts: sum.crafts + step.crafts, matCost: sum.matCost + step.matCost, resale: sum.resale + step.resale, deposit: sum.deposit + step.deposit, net: sum.net + step.net }),
      { crafts: 0, matCost: 0, resale: 0, deposit: 0, net: 0 },
    ),
    eligible: eligible.length,
    excluded,
    wowClass,
  };
}

// ---------------------------------------------------------------------------
// The class preference
// ---------------------------------------------------------------------------

/** The plain ranking score of a craft at a skill point: `cost / chance` when it costs, `cost × chance` when it pays. */
const baseScore = (cost: number, chance: number): number => (cost >= 0 ? cost / chance : cost * chance);

/** A `core` craft for the chosen class ranks at 50 % of its score, a `useful` one at 75 % … */
export const CLASS_CORE_DISCOUNT = 0.5;
export const CLASS_USEFUL_DISCOUNT = 0.25;
/** … but only while its plain score stays within 25 % of the cheapest craft at that skill point … */
export const CLASS_COST_TOLERANCE = 0.25;
/** … and a piece of gear keeps that bonus for one or two expected copies (full, then half); consumables and enchants keep it for every craft. */
export const MAX_EQUIPPABLE_COPIES = 2;

const CLASS_TIER_DISCOUNT: Record<ClassTier, number> = { core: CLASS_CORE_DISCOUNT, useful: CLASS_USEFUL_DISCOUNT };
/** An item output that is kept rather than used up — what the copy cap is about. */
const isGear = (recipe: Pick<LevelingRecipe, "outputItemId">): boolean => recipe.outputItemId > 0 && !isConsumableOutput(recipe);

/** The discount `recipe` earns for `wowClass` at this point: its tier's, halved on the second expected copy of a piece of gear, none from the third or for a craft the class does not use. */
function classDiscount(recipe: LevelingRecipe, wowClass: WowClass, plannedCrafts: ReadonlyMap<number, number>): number {
  const tier = classRelevanceOf(recipe, wowClass);
  if (tier === null) return 0;
  if (!isGear(recipe)) return CLASS_TIER_DISCOUNT[tier];
  const copies = plannedCrafts.get(recipe.outputItemId) ?? 0;
  return copies >= MAX_EQUIPPABLE_COPIES ? 0 : copies >= 1 ? CLASS_TIER_DISCOUNT[tier] / 2 : CLASS_TIER_DISCOUNT[tier];
}

/** `a ≤ b` for ranking scores up to rounding, so a craft exactly at the tolerance stays within it whatever its skill-up chance. */
const noMore = (a: number, b: number): boolean => a <= b + 1e-9 * Math.max(1, Math.abs(b));

/**
 * The score a class craft is ranked by: `score` less its discount while the plain score stays within the cost
 * tolerance of `cheapest`, the cheapest craft at this point — its plain score otherwise, so a dear class craft never
 * outranks a cheap one. A profitable point (`cheapest < 0`) asks for at least 75 % of the best profit instead, and
 * the discount makes the rank more negative (better); a free point (`cheapest = 0`) takes only a free class craft.
 */
function classScore(score: number, cheapest: number, discount: number): number {
  const within =
    cheapest > 0 ? noMore(score, cheapest * (1 + CLASS_COST_TOLERANCE))
    : cheapest === 0 ? score === 0
    : score < 0 && noMore(score, cheapest * (1 - CLASS_COST_TOLERANCE));
  if (!within) return score;
  return cheapest < 0 ? score * (1 + discount) : score * (1 - discount);
}

/** The steps' reagents summed per item and split by where they are bought; each list is dearest line first. */
export function shoppingList(steps: readonly LevelingStep[]): ShoppingList {
  const lines = new Map<string, ShoppingItem>();
  for (const step of steps) {
    for (const reagent of step.recipe.reagents) {
      if (reagent.unitPrice === UNKNOWN) continue; // cannot happen on a priced recipe; never invent a price
      const key = `${reagent.itemId}:${reagent.source ?? ""}`;
      const line = lines.get(key);
      const qty = step.crafts * reagent.qty;
      if (line) {
        line.qty += qty;
        line.cost = line.qty * line.unitPrice;
      } else {
        lines.set(key, { itemId: reagent.itemId, name: reagentName(reagent), qty, unitPrice: reagent.unitPrice, cost: qty * reagent.unitPrice, source: reagent.source });
      }
    }
  }
  const order = (a: ShoppingItem, b: ShoppingItem): number => b.cost - a.cost || a.itemId - b.itemId;
  const pick = (source: CraftMatSource): ShoppingItem[] => [...lines.values()].filter((line) => line.source === source).sort(order);
  return { ah: pick("ah"), vendor: pick("vendor"), subcraft: pick("subcraft") };
}

/** The recipes of the steps whose pattern does not come from a trainer (unknown sources included), in step order. */
export function patternsNeeded(steps: readonly LevelingStep[]): LevelingRecipe[] {
  const seen = new Set<number>();
  return steps
    .map((step) => step.recipe)
    .filter((recipe) => !recipe.sources.includes(TRAINER) && !seen.has(recipe.index) && seen.add(recipe.index));
}

/** `ceil` of an expected quantity: what to actually buy, so the list is enough in expectation (never a `-0`). */
export const needOf = (qty: number): number => Math.ceil(qty - 1e-9) || 0;

// ---------------------------------------------------------------------------
// Copy-ready text and CSV rows
// ---------------------------------------------------------------------------

const MODE_LABEL: Record<LevelingMode, string> = { net: "net of resale", mat_cost: "keep everything" };

/** The whole plan as a plain-text shopping list: what to buy where, in what quantity, at what price, plus the patterns to pick up. */
export function shoppingListText(plan: LevelingPlan): string {
  const lines = [`Shopping list — ${plan.profession} ${plan.from}–${plan.to}${plan.wowClass ? ` for ${plan.wowClass}` : ""} (${MODE_LABEL[plan.mode]})`];
  const group = (title: string, items: readonly ShoppingItem[]) => {
    if (items.length === 0) return;
    lines.push(`${title}:`);
    for (const item of items) lines.push(`  ${needOf(item.qty).toLocaleString("en-US")} × ${item.name} — ${formatMoney(item.unitPrice)} each, ${formatMoney(item.cost)} for ${item.qty.toFixed(1)} expected`);
  };
  group("Buy on the Auction House", plan.shopping.ah);
  group("Vendor", plan.shopping.vendor);
  group("Craft yourself (cheaper than buying)", plan.shopping.subcraft);
  if (plan.patterns.length > 0) {
    lines.push("Patterns to pick up (not from the trainer):");
    for (const recipe of plan.patterns) lines.push(`  ${craftName(recipe)} — ${recipe.sources.length > 0 ? recipe.sources.join(", ") : "source unknown"}${recipe.patternId > 0 ? ` (#${recipe.patternId})` : ""}`);
  }
  lines.push(`Expected crafts ${plan.totals.crafts.toFixed(1)} · mats ${formatMoney(plan.totals.matCost)} · resale ${formatMoney(plan.totals.resale)} · net ${formatMoney(plan.totals.net)}`);
  return lines.join("\n");
}

/** One exact-name search term per Auction House item, the shape Auctionator's shopping-list import reads. */
export function auctionatorLines(plan: LevelingPlan): string {
  return plan.shopping.ah.map((item) => `"${item.name.replace(/"/g, "")}"`).join("\n");
}

export type LevelingCsvCell = string | number | null;
const round1 = (value: number): number => Math.round(value * 10) / 10;
const copper = (value: number): number => Math.round(value);

export const LEVELING_CSV_HEADER: readonly string[] = [
  "Step", "From skill", "To skill", "Craft", "Spell ID", "Item ID", "Profession", "Specialization", "Pattern sources", "Pattern ID",
  "Colors", "Skill-up chance at start %", "Skill-up chance at end %", "Expected crafts", "Mat cost (copper)", "Expected resale (copper)", "Expected deposit (copper)", "Net cost (copper)", "Reagents",
];

/** The plan's steps as CSV rows under `LEVELING_CSV_HEADER`: one row per step, money in copper. */
export function levelingCsvRows(plan: LevelingPlan): LevelingCsvCell[][] {
  return plan.steps.map((step, i): LevelingCsvCell[] => {
    const { recipe } = step;
    return [
      i + 1,
      step.from,
      step.to,
      craftName(recipe),
      recipe.spellId === UNKNOWN ? null : recipe.spellId,
      recipe.outputItemId || null,
      recipe.profession,
      recipe.spec || null,
      recipe.sources.join(", ") || null,
      recipe.patternId > 0 ? recipe.patternId : null,
      step.colors.join(" → "),
      round1(step.chanceStart * 100),
      round1(step.chanceEnd * 100),
      round1(step.crafts),
      copper(step.matCost),
      copper(step.resale),
      copper(step.deposit),
      copper(step.net),
      recipe.reagents.map((reagent) => `${reagent.qty} × ${reagentName(reagent)}${reagent.source ? ` (${reagent.source})` : ""}`).join(", "),
    ];
  });
}

export const SHOPPING_CSV_HEADER: readonly string[] = ["Section", "Item ID", "Item", "Need", "Expected", "Unit price (copper)", "Cost (copper)"];

/** The aggregated shopping list as CSV rows under `SHOPPING_CSV_HEADER`: Auction House, vendor, then self-craft lines. */
export function shoppingCsvRows(plan: LevelingPlan): LevelingCsvCell[][] {
  const section = (label: string, items: readonly ShoppingItem[]): LevelingCsvCell[][] =>
    items.map((item): LevelingCsvCell[] => [label, item.itemId, item.name, needOf(item.qty), round1(item.qty), item.unitPrice, copper(item.cost)]);
  return [section("AH", plan.shopping.ah), section("Vendor", plan.shopping.vendor), section("Craft yourself", plan.shopping.subcraft)].flat();
}
