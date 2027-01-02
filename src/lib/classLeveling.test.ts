/**
 * The merged class tiers behind the planner's Class dropdown: all three scouts' encodings landed in one shape, the
 * Forever rules the scouts verified hold in the shipped data, and the consumable / gear split is the one the planner's
 * copy cap relies on. Item and spell ids are the catalog's own; the names in the comments come from the scouts.
 */
import { describe, expect, test } from "vitest";
import { CLASS_TIER_IDS, CONSUMABLE_ITEM_IDS } from "./classLevelingData";
import { WOW_CLASSES, classRelevanceOf, isConsumableOutput, parseWowClass, type WowClass } from "./classLeveling";

const CASTERS: readonly WowClass[] = ["Mage", "Warlock", "Priest"];
/** A recipe with an item output, as the lookups see it. */
const item = (outputItemId: number) => ({ outputItemId, spellId: 0 });
/** An enchant formula: no item output, known by its spell id. */
const enchant = (spellId: number) => ({ outputItemId: 0, spellId });
/** Each class's tier for an item output, in `WOW_CLASSES` order. */
const tiersOfItem = (outputItemId: number) => WOW_CLASSES.map((wowClass) => classRelevanceOf(item(outputItemId), wowClass));
/** Each class's tier for an enchant spell, in `WOW_CLASSES` order. */
const tiersOfSpell = (spellId: number) => WOW_CLASSES.map((wowClass) => classRelevanceOf(enchant(spellId), wowClass));

describe("parseWowClass", () => {
  test("the nine canonical names, matched ignoring case and surrounding space; anything else is null", () => {
    expect(WOW_CLASSES).toEqual(["Warrior", "Paladin", "Hunter", "Rogue", "Shaman", "Druid", "Mage", "Warlock", "Priest"]);
    for (const wowClass of WOW_CLASSES) {
      expect(parseWowClass(wowClass)).toBe(wowClass);
      expect(parseWowClass(wowClass.toUpperCase())).toBe(wowClass);
      expect(parseWowClass(` ${wowClass.toLowerCase()} `)).toBe(wowClass);
    }
    for (const junk of ["", "  ", "Death Knight", "palidan", "any", "1", "War locks", "Warrior/Paladin", "Warlockk"]) expect(parseWowClass(junk), JSON.stringify(junk)).toBeNull();
    expect(parseWowClass(null)).toBeNull();
    expect(parseWowClass(undefined)).toBeNull();
  });
});

describe("the merged tiers", () => {
  test("all nine classes, each list sorted, unique and positive; core never overlaps useful; the consumable ids likewise", () => {
    expect(Object.keys(CLASS_TIER_IDS)).toEqual([...WOW_CLASSES]);
    for (const wowClass of WOW_CLASSES) {
      const ids = CLASS_TIER_IDS[wowClass];
      for (const list of [ids.coreItems, ids.usefulItems, ids.coreSpells, ids.usefulSpells]) {
        expect(list.length, wowClass).toBeGreaterThan(0);
        expect(list.every((id) => Number.isSafeInteger(id) && id > 0), wowClass).toBe(true);
        expect([...list].sort((a, b) => a - b), wowClass).toEqual(list);
        expect(new Set(list).size, wowClass).toBe(list.length);
      }
      expect(ids.coreItems.filter((id) => ids.usefulItems.includes(id)), wowClass).toEqual([]);
      expect(ids.coreSpells.filter((id) => ids.usefulSpells.includes(id)), wowClass).toEqual([]);
    }
    expect(CONSUMABLE_ITEM_IDS.length).toBeGreaterThan(0);
    expect([...CONSUMABLE_ITEM_IDS].sort((a, b) => a - b)).toEqual(CONSUMABLE_ITEM_IDS);
    expect(new Set(CONSUMABLE_ITEM_IDS).size).toBe(CONSUMABLE_ITEM_IDS.length);
  });

  test("Forever proficiencies, not Classic's: Paladin swords, axes, maces and polearms but no dagger, staff or fist weapon; Rogue one-handed axes; Druid polearms; Shaman neither swords nor polearms", () => {
    // Forever gave Paladins the sword and polearm families (the plate-mail scout's ClassMask evidence), so every weapon family is theirs.
    for (const [id, name] of [[2847, "Copper Shortsword"], [3487, "Heavy Copper Broadsword"], [2849, "Bronze Axe"], [3488, "Copper Battle Axe"], [3492, "Mighty Iron Hammer"], [250603, "Bronze Dory"]] as const) {
      expect(classRelevanceOf(item(id), "Paladin"), name).not.toBeNull();
    }
    for (const [id, name] of [[3490, "Deadly Bronze Poniard"], [12795, "Blood Talon"], [249392, "Glimmering Staff"]] as const) {
      expect(classRelevanceOf(item(id), "Paladin"), name).toBeNull();
    }
    // A dagger is the Rogue's: Deadly Bronze Poniard is core for the Rogue, useful for the Warrior, Hunter and Druid, nobody else's.
    expect(tiersOfItem(3490)).toEqual(["useful", null, "useful", "core", null, "useful", null, null, null]);
    // Rogues can learn one-handed axes on Forever.
    for (const id of [2845, 2849, 7942]) expect(classRelevanceOf(item(id), "Rogue"), `axe ${id}`).toBe("useful");
    // Druids can use polearms on Forever: the three Forever-only ones are core for a Druid.
    for (const id of [250603, 250605, 250615]) expect(classRelevanceOf(item(id), "Druid"), `polearm ${id}`).toBe("core");
    // Shamans cannot use swords or polearms.
    for (const id of [2847, 3487, 250603]) expect(classRelevanceOf(item(id), "Shaman"), `sword or polearm ${id}`).toBeNull();
    expect(classRelevanceOf(item(3492), "Shaman")).toBe("core"); // …but a mace is theirs
  });

  test("First Aid owns the healing potions and Enchanting the wand ladder and the oils: potions core for every class, wands for the three casters only, oils theirs with the Paladin's blessing", () => {
    for (const id of [118, 858, 929, 1710, 3928, 13446]) expect(tiersOfItem(id), `potion ${id}`).toEqual(WOW_CLASSES.map(() => "core")); // Minor → Major Healing Potion
    const wands = [11287, 11288, 11289, 217287, 247789, 249144, 249232, 249234, 249237, 249385]; // Lesser Magic Wand → Brilliant Wand: ten steps
    const casterOnly = WOW_CLASSES.map((wowClass) => (CASTERS.includes(wowClass) ? "core" : null));
    for (const id of wands) expect(tiersOfItem(id), `wand ${id}`).toEqual(casterOnly);
    // Wizard and Mana Oils (including Brilliant): casters and hybrids share them, non-mana classes do not.
    for (const id of [20744, 20746, 20749, 20750]) {
      expect(tiersOfItem(id), `wizard oil ${id}`).toEqual([null, "useful", null, null, "useful", "useful", "core", "core", "core"]);
    }
    for (const id of [20745, 20747]) {
      expect(tiersOfItem(id), `mana oil ${id}`).toEqual([null, "core", null, null, "core", "core", "core", "core", "core"]);
    }
    expect(tiersOfItem(20748), "mana oil 20748").toEqual([null, "core", null, null, "core", "core", "useful", "useful", "core"]);
  });

  test("cross-scout shared consumables, Well Fed foods, flasks, bags and caster/universal enchants stay consistent across all nine classes", () => {
    const allPresent = (id: number, label: string) => {
      expect(tiersOfItem(id).every((tier) => tier !== null), label).toBe(true);
    };
    // Well Fed +5% XP foods across all nine classes; Thistle Tea stays Rogue/Druid only; plain no-buff Everyday Meals stay off Mage.
    for (const id of [724, 2680, 2681, 3662, 3665, 3726, 3728, 4592, 5474, 5479, 5480, 6888, 12209, 12212, 12213, 12214, 12215, 13927, 13928, 13930, 13934, 18045, 21023]) {
      allPresent(id, `well fed ${id}`);
      expect(isConsumableOutput(item(id)), `well fed consumable ${id}`).toBe(true);
    }
    expect(tiersOfItem(7676)).toEqual([null, null, null, "core", null, "core", null, null, null]);
    for (const id of [3666, 3729, 5472, 5525, 5527, 6038, 12217, 16766, 17222, 250081]) {
      expect(classRelevanceOf(item(id), "Mage"), `plain meal ${id}`).toBeNull();
    }
    // Mana potions: core for mana classes, useful for Hunter, absent for Warrior and Rogue.
    for (const id of [2455, 3385, 3827, 6149, 13443, 13444]) {
      expect(tiersOfItem(id), `mana potion ${id}`).toEqual([null, "core", "useful", null, "core", "core", "core", "core", "core"]);
      expect(isConsumableOutput(item(id)), `mana potion consumable ${id}`).toBe(true);
    }
    // Caster flasks: at least useful for every mana class, absent for Warrior, Hunter and Rogue.
    for (const id of [13511, 13512]) {
      const tiers = tiersOfItem(id);
      expect([tiers[0], tiers[2], tiers[3]], `flask non-mana ${id}`).toEqual([null, null, null]);
      for (const idx of [1, 4, 5, 6, 7, 8]) expect(tiers[idx], `flask ${id} ${WOW_CLASSES[idx]}`).not.toBeNull();
      expect(isConsumableOutput(item(id)), `flask consumable ${id}`).toBe(true);
    }
    // Discolored Healing Potions and Troll's Blood elixirs: at least useful for every class.
    for (const id of [4596, 241650, 247239, 247240, 247241, 247242, 3382, 3388, 3826, 20004]) {
      allPresent(id, `shared potion/elixir ${id}`);
      expect(isConsumableOutput(item(id)), `shared consumable ${id}`).toBe(true);
    }
    // Universal Tailoring bags: present for every class and never consumable.
    for (const id of [4238, 4240, 4241, 4245, 5762, 5763, 5764, 5765, 10050, 10051, 14046, 14155, 14156]) {
      allPresent(id, `bag ${id}`);
      expect(isConsumableOutput(item(id)), `bag non-consumable ${id}`).toBe(false);
    }
    // Oils remain consumable.
    for (const id of [20744, 20745, 20746, 20747, 20748, 20749, 20750]) {
      expect(isConsumableOutput(item(id)), `oil consumable ${id}`).toBe(true);
    }
    // Universal and mana-class Enchanting spells.
    for (const spellId of [13626, 13700, 13941, 20025]) {
      expect(tiersOfSpell(spellId).every((tier) => tier !== null), `stats spell ${spellId}`).toBe(true);
    }
    for (const spellId of [1248458, 13622, 13822, 20008, 1248661, 7443, 7776, 13607, 13663, 13917, 20028, 7793, 20036, 23804, 1219577, 23801]) {
      const tiers = tiersOfSpell(spellId);
      for (const idx of [1, 4, 5, 6, 7, 8]) expect(tiers[idx], `spell ${spellId} ${WOW_CLASSES[idx]}`).not.toBeNull();
    }
    // Spellblasting potions across all mana classes; Dreamless Sleep and Mana Well exclude Warrior and Rogue; Rejuvenation/Wildvine cover all mana users.
    for (const id of [250932, 250933, 250934, 250935, 250936, 250937]) {
      const tiers = tiersOfItem(id);
      expect([tiers[0], tiers[2], tiers[3]], `spellblasting non-mana ${id}`).toEqual([null, null, null]);
      for (const idx of [1, 4, 5, 6, 7, 8]) expect(tiers[idx], `spellblasting ${id} ${WOW_CLASSES[idx]}`).not.toBeNull();
      expect(isConsumableOutput(item(id)), `spellblasting consumable ${id}`).toBe(true);
    }
    for (const id of [12190, 20002, 279956]) {
      const tiers = tiersOfItem(id);
      expect([tiers[0], tiers[3]], `mana recovery non-mana ${id}`).toEqual([null, null]);
      for (const idx of [1, 2, 4, 5, 6, 7, 8]) expect(tiers[idx], `mana recovery ${id} ${WOW_CLASSES[idx]}`).not.toBeNull();
      expect(isConsumableOutput(item(id)), `mana recovery consumable ${id}`).toBe(true);
    }
    for (const id of [2456, 9144, 18253]) {
      const tiers = tiersOfItem(id);
      expect([tiers[0], tiers[3]], `rejuv non-mana ${id}`).toEqual([null, null]);
      for (const idx of [1, 2, 4, 5, 6, 7, 8]) expect(tiers[idx], `rejuv ${id} ${WOW_CLASSES[idx]}`).not.toBeNull();
      expect(isConsumableOutput(item(id)), `rejuv consumable ${id}`).toBe(true);
    }
    // Soothing and Delightful Drinks across all seven mana classes, absent for Warrior and Rogue.
    for (const id of [249865, 249866, 249867, 249868, 249869, 249870, 249871, 249872, 249873, 249874, 249875, 249876]) {
      const tiers = tiersOfItem(id);
      expect([tiers[0], tiers[3]], `drink non-mana ${id}`).toEqual([null, null]);
      for (const idx of [1, 2, 4, 5, 6, 7, 8]) expect(tiers[idx], `drink ${id} ${WOW_CLASSES[idx]}`).not.toBeNull();
      expect(isConsumableOutput(item(id)), `drink consumable ${id}`).toBe(true);
    }
    // Universal Camping items across all nine classes; Kodo Hide Bag likewise, and non-consumable.
    for (const id of [279972, 279973, 279978, 279981]) {
      allPresent(id, `camping ${id}`);
    }
    allPresent(5081, "bag 5081");
    expect(isConsumableOutput(item(5081)), "bag 5081 non-consumable").toBe(false);
    // Healing Power enchants across all four healers; Off-Hand enchants across all six caster/healer classes; Spirit enchants on casters/hybrids.
    for (const spellId of [1248459, 1248498, 1248636, 22750, 23802, 25079, 1249058]) {
      const tiers = tiersOfSpell(spellId);
      for (const idx of [1, 4, 5, 8]) expect(tiers[idx], `healing power ${spellId} ${WOW_CLASSES[idx]}`).not.toBeNull();
    }
    for (const spellId of [1219577, 1219578, 1219579]) {
      const tiers = tiersOfSpell(spellId);
      for (const idx of [1, 4, 5, 6, 7, 8]) expect(tiers[idx], `off-hand ${spellId} ${WOW_CLASSES[idx]}`).not.toBeNull();
    }
    for (const spellId of [7766, 7859, 13642, 13846, 20009, 13380, 13687, 20024, 20035, 23803]) {
      const tiers = tiersOfSpell(spellId);
      for (const idx of [6, 7, 8]) expect(tiers[idx], `spirit ${spellId} ${WOW_CLASSES[idx]}`).not.toBeNull();
    }
    for (const spellId of [7766, 7859, 13642, 13846, 20009]) {
      const tiers = tiersOfSpell(spellId);
      for (const idx of [4, 5]) expect(tiers[idx], `bracer spirit ${spellId} ${WOW_CLASSES[idx]}`).not.toBeNull();
    }
    // Crystal Infused Bandage follows the bandage ladder; First Aid Curatives cover all nine classes.
    expect(tiersOfItem(23684)).toEqual(["core", "core", "core", "core", "core", "core", "core", "core", "useful"]);
    expect(isConsumableOutput(item(23684))).toBe(true);
    for (const id of [19440, 255715, 255719, 255721]) {
      allPresent(id, `curative ${id}`);
      expect(isConsumableOutput(item(id)), `curative consumable ${id}`).toBe(true);
    }
    // Tailoring reagent bags: present for every class and never consumable.
    for (const id of [253664, 253667, 253973, 254035, 254079, 254133, 254139]) {
      allPresent(id, `reagent bag ${id}`);
      expect(isConsumableOutput(item(id)), `reagent bag non-consumable ${id}`).toBe(false);
    }
  });

  test("the three enchant encodings merged into spell ids: a negated id, `spell:<id>`, and a per-class spells block all read the same", () => {
    // Enchant Weapon - Crusader (the plate-mail scout's `-20034`): core for five melee classes, useful for the Hunter, nothing to a caster.
    expect(tiersOfSpell(20034)).toEqual(["core", "core", "useful", "core", "core", "core", null, null, null]);
    // Enchant Cloak - Agility (the leather-hybrid scout's `spell:1219587`).
    expect(tiersOfSpell(1219587)).toEqual(["core", "core", "core", "core", "useful", "core", null, null, null]);
    // Enchant Bracer - Lesser Intellect (the cloth-casters scout's `Enchanting.spells.core`, useful for two melee classes on the way).
    expect(tiersOfSpell(13622)).toEqual([null, "useful", "useful", null, "core", "core", "core", "core", "core"]);
    // An item output is read by its item id, never by a spell id that happens to match one.
    expect(classRelevanceOf({ outputItemId: 13622, spellId: 13622 }, "Mage")).toBeNull();
    expect(classRelevanceOf({ outputItemId: 0, spellId: -1 }, "Mage")).toBeNull(); // a recipe without a spell id
  });

  test("consumables are used up and gear is kept — the split the copy cap relies on — and no armour, weapon, bag, wand or conflicted device reads as consumable", () => {
    for (const [id, name] of [[118, "Minor Healing Potion"], [3928, "Superior Healing Potion"], [14529, "Runecloth Bandage"], [12404, "Dense Sharpening Stone"], [2304, "Light Armor Kit"], [20750, "Wizard Oil"], [10577, "Goblin Mortar"]] as const) {
      expect(isConsumableOutput(item(id)), name).toBe(true);
      expect(CONSUMABLE_ITEM_IDS, name).toContain(id);
    }
    for (const [id, name] of [[15060, "Living Leggings"], [15063, "Devilsaur Gauntlets"], [4238, "Linen Bag"], [11287, "Lesser Magic Wand"], [2847, "Copper Shortsword"]] as const) {
      expect(isConsumableOutput(item(id)), name).toBe(false);
    }
    // Target Dummy, Advanced Target Dummy and Minor Recombobulator: the scouts disagreed, so they stay gear and keep the cap.
    for (const id of [4366, 4392, 4381]) expect(isConsumableOutput(item(id)), `device ${id}`).toBe(false);
    // An enchant has no item at all: consumable by rule, so it is never capped.
    expect(isConsumableOutput(enchant(20034))).toBe(true);
    expect(isConsumableOutput({ outputItemId: -1 })).toBe(true);
  });
});
