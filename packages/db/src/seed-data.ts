import type { Tx } from "./index";
import { eq } from "drizzle-orm";
import { classes, races, settings, skills } from "./schema";

const SEED_MARKER = "catalog_seed_version";
const SEED_VERSION = 1;

/** From monstersandmemories.wiki as of 2026-12-15. Officers can add more in the web app. */
export const SEED_CLASSES = [
  "Archer", "Bard", "Beastmaster", "Cleric", "Druid", "Elementalist", "Enchanter", "Fighter", "Inquisitor",
  "Monk", "Necromancer", "Paladin", "Ranger", "Rogue", "Shadow Knight", "Shaman", "Spellblade", "Wizard",
];

export const SEED_RACES = [
  "Human", "Gnome", "Deep Gnome", "Dwarf", "Deep Dwarf", "High Elf", "Wood Elf", "Deep Elf", "Ogre",
  "Halfling", "Troll", "Goblin", "Var'nai",
];

export const SEED_SKILLS: Record<"crafting" | "gathering" | "refining" | "utility", string[]> = {
  crafting: [
    "Alchemy", "Blacksmithing", "Carpentry", "Cooking", "Enchanting", "Fletching", "Jewelcrafting",
    "Leatherworking", "Poison Making", "Scrapping & Dropped Item Improvement", "Tailoring", "Tinkering",
    "Brewing", "Pottery", "Spellcrafting",
  ],
  gathering: ["Fishing", "Foraging", "Herbalism", "Lumberjacking", "Mining", "Archaeology", "Farming", "Skinning"],
  refining: ["Disenchanting", "Smelting", "Stone Cutting", "Tanning", "Woodworking", "Fermenting", "Spinning"],
  utility: ["Survival", "Animal Taming", "First Aid", "Navigation", "Riding", "Spycraft", "Wagoneering", "Wilderness"],
};

/**
 * Seeds one guild's catalog once per seed version. Officers can rename or
 * retire seeded entries afterwards without the seed bringing them back.
 * Run inside withGuild(): rows go to that guild.
 */
export async function seedCatalog(db: Tx, { force = false } = {}) {
  const [marker] = await db.select().from(settings).where(eq(settings.key, SEED_MARKER));
  if (!force && marker && Number(marker.value) >= SEED_VERSION) return { classes: 0, races: 0, skills: 0 };
  const c = await db
    .insert(classes)
    .values(SEED_CLASSES.map((name) => ({ name })))
    .onConflictDoNothing()
    .returning({ id: classes.id });
  const r = await db
    .insert(races)
    .values(SEED_RACES.map((name) => ({ name })))
    .onConflictDoNothing()
    .returning({ id: races.id });
  const skillRows = Object.entries(SEED_SKILLS).flatMap(([category, names]) =>
    names.map((name) => ({ name, category: category as keyof typeof SEED_SKILLS })),
  );
  const s = await db.insert(skills).values(skillRows).onConflictDoNothing().returning({ id: skills.id });
  await db
    .insert(settings)
    .values({ key: SEED_MARKER, value: SEED_VERSION })
    .onConflictDoUpdate({ target: [settings.guildId, settings.key], set: { value: SEED_VERSION, updatedAt: new Date() } });
  return { classes: c.length, races: r.length, skills: s.length };
}
