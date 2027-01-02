/**
 * What each WoW Forever class actually equips or consumes while leveling, behind the planner's optional Class
 * dropdown (`?class=`, the MCP's `class`): the verified per-class `core` / `useful` tiers of `classLevelingData.ts`
 * as lookups. Pure data and pure functions — no DOM, no React — so the Pages Function imports it too.
 */
import { CLASS_TIER_IDS, CONSUMABLE_ITEM_IDS, type ClassTierIds } from "./classLevelingData";
import type { LevelingRecipe } from "./leveling";

export const WOW_CLASSES = ["Warrior", "Paladin", "Hunter", "Rogue", "Shaman", "Druid", "Mage", "Warlock", "Priest"] as const;
export type WowClass = (typeof WOW_CLASSES)[number];
/** How a class takes to a craft while leveling; null when it is neither. */
export type ClassTier = "core" | "useful";

const FOLDED: ReadonlyMap<string, WowClass> = new Map(WOW_CLASSES.map((wowClass) => [wowClass.toLowerCase(), wowClass]));

/** The canonical class `raw` names, ignoring case and surrounding space; null for anything else. */
export function parseWowClass(raw: string | null | undefined): WowClass | null {
  if (typeof raw !== "string") return null;
  return FOLDED.get(raw.trim().toLowerCase()) ?? null;
}

interface ClassTiers {
  coreItems: ReadonlySet<number>;
  usefulItems: ReadonlySet<number>;
  coreSpells: ReadonlySet<number>;
  usefulSpells: ReadonlySet<number>;
}

const sets = (ids: readonly number[]): ReadonlySet<number> => new Set(ids);
const tiersOf = (ids: ClassTierIds): ClassTiers => ({
  coreItems: sets(ids.coreItems),
  usefulItems: sets(ids.usefulItems),
  coreSpells: sets(ids.coreSpells),
  usefulSpells: sets(ids.usefulSpells),
});
/** Named class by class, so a class the data lacks (or an extra one) fails the type check rather than a lookup. */
const TIERS: Readonly<Record<WowClass, ClassTiers>> = {
  Warrior: tiersOf(CLASS_TIER_IDS.Warrior),
  Paladin: tiersOf(CLASS_TIER_IDS.Paladin),
  Hunter: tiersOf(CLASS_TIER_IDS.Hunter),
  Rogue: tiersOf(CLASS_TIER_IDS.Rogue),
  Shaman: tiersOf(CLASS_TIER_IDS.Shaman),
  Druid: tiersOf(CLASS_TIER_IDS.Druid),
  Mage: tiersOf(CLASS_TIER_IDS.Mage),
  Warlock: tiersOf(CLASS_TIER_IDS.Warlock),
  Priest: tiersOf(CLASS_TIER_IDS.Priest),
};
const CONSUMABLE_ITEMS: ReadonlySet<number> = new Set(CONSUMABLE_ITEM_IDS);

/**
 * How `wowClass` takes to `recipe`'s output while leveling: `core`, `useful`, or null for a craft that is neither
 * (or that was never classified). An enchant — a recipe without an item output — is looked up by its spell id,
 * every other recipe by its output item.
 */
export function classRelevanceOf(recipe: Pick<LevelingRecipe, "outputItemId" | "spellId">, wowClass: WowClass): ClassTier | null {
  const tiers = TIERS[wowClass];
  if (recipe.outputItemId > 0) return tiers.coreItems.has(recipe.outputItemId) ? "core" : tiers.usefulItems.has(recipe.outputItemId) ? "useful" : null;
  return tiers.coreSpells.has(recipe.spellId) ? "core" : tiers.usefulSpells.has(recipe.spellId) ? "useful" : null;
}

/** An output used up on use — a consumable, or an enchant, which has no item at all — as opposed to a piece of gear made once or twice. */
export const isConsumableOutput = (recipe: Pick<LevelingRecipe, "outputItemId">): boolean => recipe.outputItemId <= 0 || CONSUMABLE_ITEMS.has(recipe.outputItemId);
