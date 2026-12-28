/**
 * The layout and arithmetic of gear sets, with nothing imported, so the gear
 * set page can run it in the browser: stats there add up exactly as the
 * server would add them.
 */

/** A gear set's slots, in the order the game's inventory window shows them. */
export const GEAR_SLOT_KEYS = [
  "ear1", "neck", "head", "face", "ear2",
  "chest", "shirt", "wrist1", "waist", "finger1", "legs",
  "back", "shoulders", "wrist2", "hands", "finger2", "feet",
  "primary", "secondary", "range", "ammo",
] as const;
export type GearSlotKey = (typeof GEAR_SLOT_KEYS)[number];

/** Each slot's name on the page and the slot word the wikis give an item that fits it. */
export const GEAR_SLOT_INFO: Record<GearSlotKey, { label: string; wiki: string }> = {
  ear1: { label: "Ear", wiki: "EAR" },
  neck: { label: "Neck", wiki: "NECK" },
  head: { label: "Head", wiki: "HEAD" },
  face: { label: "Face", wiki: "FACE" },
  ear2: { label: "Ear", wiki: "EAR" },
  chest: { label: "Chest", wiki: "CHEST" },
  shirt: { label: "Shirt", wiki: "SHIRT" },
  wrist1: { label: "Wrist", wiki: "WRIST" },
  waist: { label: "Waist", wiki: "WAIST" },
  finger1: { label: "Finger", wiki: "FINGER" },
  legs: { label: "Legs", wiki: "LEGS" },
  back: { label: "Back", wiki: "BACK" },
  shoulders: { label: "Shoulders", wiki: "SHOULDERS" },
  wrist2: { label: "Wrist", wiki: "WRIST" },
  hands: { label: "Hands", wiki: "HANDS" },
  finger2: { label: "Finger", wiki: "FINGER" },
  feet: { label: "Feet", wiki: "FEET" },
  primary: { label: "Primary", wiki: "PRIMARY" },
  secondary: { label: "Secondary", wiki: "SECONDARY" },
  range: { label: "Range", wiki: "RANGE" },
  ammo: { label: "Ammo", wiki: "AMMO" },
};

/**
 * Where the slots sit around the stats, as in the game's inventory window:
 * five across the top, six down each side, and the four hand slots along the
 * bottom between the last slot of each side.
 */
export const GEAR_LAYOUT = {
  top: ["ear1", "neck", "head", "face", "ear2"],
  left: ["chest", "shirt", "wrist1", "waist", "finger1", "legs"],
  right: ["back", "shoulders", "wrist2", "hands", "finger2", "feet"],
  bottom: ["primary", "secondary", "range", "ammo"],
} as const satisfies Record<string, readonly GearSlotKey[]>;

export function isGearSlot(v: string): v is GearSlotKey {
  return (GEAR_SLOT_KEYS as readonly string[]).includes(v);
}

type StatDef = { key: string; label: string; title?: string; match: RegExp };

/**
 * The stats a gear set adds up, in the three groups the page shows, with the
 * labels each wiki uses for them.
 */
export const GEAR_STAT_GROUPS = {
  core: [
    { key: "hp", label: "HP", match: /^(hp|hit points|health)$/i },
    { key: "mana", label: "Mana", match: /^(mana|mp)$/i },
    { key: "end", label: "Endurance", match: /^(end|endurance)$/i },
    { key: "ac", label: "Armor Class", match: /^(ac|armor class)$/i },
  ],
  attributes: [
    { key: "str", label: "STR", title: "Strength", match: /^(str|strength)$/i },
    { key: "sta", label: "STA", title: "Stamina", match: /^(sta|stamina)$/i },
    { key: "agi", label: "AGI", title: "Agility", match: /^(agi|agility)$/i },
    { key: "dex", label: "DEX", title: "Dexterity", match: /^(dex|dexterity)$/i },
    { key: "int", label: "INT", title: "Intelligence", match: /^(int|intelligence)$/i },
    { key: "wis", label: "WIS", title: "Wisdom", match: /^(wis|wisdom)$/i },
    { key: "cha", label: "CHA", title: "Charisma", match: /^(cha|charisma)$/i },
  ],
  resists: [
    { key: "cold", label: "COLD", title: "Cold", match: /^(cr|cold|sv ?cold|save vs cold|cold resist(ance)?)$/i },
    { key: "corr", label: "CORR", title: "Corruption", match: /^(cor|corr|corruption|sv ?corr(uption)?|save vs corruption|corruption resist(ance)?)$/i },
    { key: "dis", label: "DIS", title: "Disease", match: /^(dr|dis|disease|sv ?disease|save vs disease|disease resist(ance)?)$/i },
    { key: "elec", label: "ELEC", title: "Electric", match: /^(er|elec|electric(ity)?|sv ?elec(tric(ity)?)?|save vs electric(ity)?|electric(ity)? resist(ance)?)$/i },
    { key: "fire", label: "FIRE", title: "Fire", match: /^(fr|fire|sv ?fire|save vs fire|fire resist(ance)?)$/i },
    { key: "holy", label: "HOLY", title: "Holy", match: /^(hr|holy|sv ?holy|save vs holy|holy resist(ance)?)$/i },
    { key: "mag", label: "MAG", title: "Magic", match: /^(mr|mag|magic|sv ?magic|save vs magic|magic resist(ance)?)$/i },
    { key: "poi", label: "POI", title: "Poison", match: /^(pr|poi|poison|sv ?poison|save vs poison|poison resist(ance)?)$/i },
  ],
} as const satisfies Record<string, readonly StatDef[]>;

export type GearStatKey = (typeof GEAR_STAT_GROUPS)[keyof typeof GEAR_STAT_GROUPS][number]["key"];
export type GearStatNumbers = Partial<Record<GearStatKey, number>>;

const ALL_STATS: readonly StatDef[] = [...GEAR_STAT_GROUPS.core, ...GEAR_STAT_GROUPS.attributes, ...GEAR_STAT_GROUPS.resists];

/** An item's numbers for the stats a gear set adds up (only those it has). */
export function gearStatNumbers(stats: readonly { label: string; value: string }[]): GearStatNumbers {
  const out: Record<string, number> = {};
  for (const s of stats) {
    const def = ALL_STATS.find((d) => d.match.test(s.label.trim()));
    if (!def || out[def.key] !== undefined) continue;
    const m = /[-+]?\d+(?:\.\d+)?/.exec(s.value);
    if (m && Number(m[0]) !== 0) out[def.key] = Number(m[0]);
  }
  return out as GearStatNumbers;
}

/** What a whole set adds: every item's numbers summed. Stats nothing adds are 0. */
export function gearTotals(items: readonly (GearStatNumbers | null | undefined)[]): Record<GearStatKey, number> {
  const out = Object.fromEntries(ALL_STATS.map((d) => [d.key, 0])) as Record<GearStatKey, number>;
  for (const n of items) {
    if (!n) continue;
    for (const [k, v] of Object.entries(n)) out[k as GearStatKey] += v ?? 0;
  }
  return out;
}

/** Whether an item with these wiki slot words fits a gear slot ("PRIMARY SECONDARY" fits both hands). */
export function slotFits(itemSlot: string | null | undefined, slot: GearSlotKey): boolean {
  return (itemSlot ?? "").toUpperCase().split(/[\s,]+/).includes(GEAR_SLOT_INFO[slot].wiki);
}

/** One item in a gear slot, or offered for one. */
export interface GearItem {
  id: number;
  name: string;
  /** Whether we hold its icon picture; without one the slot shows a question mark. */
  icon: string | null;
  n: GearStatNumbers;
  /** A short line such as "AC 22 · HP 15 · STR 2" for lists. */
  summary: string;
  /** The item's flags and every stat as the wiki lists them, for its stats card. */
  flags: string[];
  stats: { label: string; value: string }[];
  /** The enchant on the item in this slot of a gear set (see gearEnchant), if any. */
  enchant?: string | null;
}

/** A short stat line for an item, in the page's order. */
export function gearSummary(n: GearStatNumbers): string {
  return ALL_STATS.filter((d) => n[d.key as GearStatKey] !== undefined)
    .map((d) => `${d.key === "ac" ? "AC" : d.label} ${n[d.key as GearStatKey]}`)
    .join(" · ");
}

/**
 * Enchants: the Enchanting tradeskill's scrolls, each made for one kind of
 * item ("Enchant Bracer: Exceptional Wisdom"). The last two tiers are
 * offered, as Dustin asked: Tier 4, the Greater scrolls (skill 185 to 240),
 * and Tier 5, the Exceptional scrolls (245 to 300). Both tiers have the same
 * 60 scrolls. Read from monstersandmemories.wiki/tradeskills/enchanting on
 * 2026-12-28.
 */
const ENCHANT_TIERS = [
  { key: "exceptional", name: "Exceptional", adds: { attribute: 5, big: 25, resist: 10 } },
  { key: "greater", name: "Greater", adds: { attribute: 4, big: 20, resist: 8 } },
] as const;

/** Each stat's name on a scroll, and which size of bonus it gets ("big" is HP and Mana). */
const ENCHANT_STATS = {
  hp: ["Health", "big"],
  mana: ["Mana", "big"],
  str: ["Strength", "attribute"],
  sta: ["Stamina", "attribute"],
  agi: ["Agility", "attribute"],
  dex: ["Dexterity", "attribute"],
  int: ["Intelligence", "attribute"],
  wis: ["Wisdom", "attribute"],
  cha: ["Charisma", "attribute"],
  cold: ["Cold Resistance", "resist"],
  corr: ["Corruption Resistance", "resist"],
  dis: ["Disease Resistance", "resist"],
  elec: ["Electric Resistance", "resist"],
  fire: ["Fire Resistance", "resist"],
  holy: ["Holy Resistance", "resist"],
  mag: ["Magic Resistance", "resist"],
  poi: ["Poison Resistance", "resist"],
} as const satisfies Partial<Record<GearStatKey, readonly [string, "attribute" | "big" | "resist"]>>;
type EnchantStat = keyof typeof ENCHANT_STATS;

const RESISTS = ["cold", "corr", "dis", "elec", "fire", "holy", "mag", "poi"] as const;

/** The kinds of item the scrolls are made for, and the stats the scrolls of each add. */
const ENCHANT_KINDS = {
  Belt: ["agi", "elec", "holy", "str"],
  Boots: ["agi", "cold", "dex", "fire"],
  Bracer: ["int", "sta", "str", "wis"],
  Chest: ["fire", "hp", "mag", "mana"],
  Cloak: ["agi", "cold", "corr", "mag", "poi"],
  Earring: ["cha", "mana"],
  Gloves: ["agi", "cold", "dex", "elec"],
  Helm: ["dis", "int", "sta", "wis"],
  Legs: [...RESISTS, "sta", "str"],
  Mask: ["cha", "dex", "dis", "poi"],
  Necklace: ["cha", "int", "wis"],
  Ring: ["cha", "hp"],
  Shoulder: [...RESISTS, "dex", "str"],
} as const satisfies Record<string, readonly EnchantStat[]>;
export type GearEnchantKind = keyof typeof ENCHANT_KINDS;

/** Which kind of scroll goes on the item in each slot. Slots not listed (shirt, weapons, ammo) can't be enchanted. */
export const GEAR_SLOT_ENCHANT_KIND: Partial<Record<GearSlotKey, GearEnchantKind>> = {
  ear1: "Earring",
  ear2: "Earring",
  neck: "Necklace",
  head: "Helm",
  face: "Mask",
  chest: "Chest",
  wrist1: "Bracer",
  wrist2: "Bracer",
  waist: "Belt",
  finger1: "Ring",
  finger2: "Ring",
  legs: "Legs",
  back: "Cloak",
  shoulders: "Shoulder",
  hands: "Gloves",
  feet: "Boots",
};

export interface GearEnchant {
  /** What's stored with the slot, such as "exceptional-wis". */
  id: string;
  /** "Exceptional Wisdom +5": the scroll's name without its "Enchant Bracer:" start. */
  label: string;
  n: GearStatNumbers;
}

/** The enchants an item in this slot can take: Exceptional first, then Greater, each A to Z. Empty for slots that can't be enchanted. */
export function gearEnchantsFor(slot: GearSlotKey): GearEnchant[] {
  const kind = GEAR_SLOT_ENCHANT_KIND[slot];
  if (!kind) return [];
  return ENCHANT_TIERS.flatMap((tier) =>
    ENCHANT_KINDS[kind]
      .map((stat): GearEnchant => {
        const [name, size] = ENCHANT_STATS[stat];
        const value = tier.adds[size];
        return { id: `${tier.key}-${stat}`, label: `${tier.name} ${name} +${value}`, n: { [stat]: value } };
      })
      .sort((a, b) => a.label.localeCompare(b.label)),
  );
}

/** The enchant with this id, if an item in the slot can take it. */
export function gearEnchant(slot: GearSlotKey, id: string | null | undefined): GearEnchant | undefined {
  return id ? gearEnchantsFor(slot).find((e) => e.id === id) : undefined;
}

/** What a set's slots add: every item's numbers and every enchant's. */
export function gearSlotTotals(slots: Partial<Record<GearSlotKey, GearItem>>): Record<GearStatKey, number> {
  const parts: (GearStatNumbers | undefined)[] = [];
  for (const [slot, item] of Object.entries(slots) as [GearSlotKey, GearItem | undefined][]) {
    if (!item) continue;
    parts.push(item.n, gearEnchant(slot, item.enchant)?.n);
  }
  return gearTotals(parts);
}
