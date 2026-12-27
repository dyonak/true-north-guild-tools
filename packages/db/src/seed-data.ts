import type { Tx } from "./index";
import { eq, sql } from "drizzle-orm";
import { classes, classGroups, hourlyRoles, races, settings, skills } from "./schema";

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

/** Default event roles. Classes not listed fall in the default group (DPS). */
export const SEED_CLASS_GROUPS: { name: string; classes: string[]; isDefault?: boolean }[] = [
  { name: "Tank", classes: ["Fighter", "Inquisitor", "Paladin", "Shadow Knight"] },
  { name: "Healer", classes: ["Cleric", "Druid", "Shaman"] },
  { name: "Crowd Control", classes: ["Enchanter", "Bard"] },
  { name: "DPS", classes: [], isDefault: true },
];

/**
 * Gives a guild the default class groups the first time it has none. Officers
 * manage them in Taxonomy afterwards. Run inside withGuild().
 */
export async function seedClassGroups(db: Tx) {
  const [existing] = await db.select({ id: classGroups.id }).from(classGroups).limit(1);
  if (existing) return 0;
  let order = 0;
  for (const g of SEED_CLASS_GROUPS) {
    const [row] = await db
      .insert(classGroups)
      .values({ name: g.name, sortOrder: order++, isDefault: !!g.isDefault })
      .returning({ id: classGroups.id });
    if (g.classes.length) {
      const names = g.classes.map((n) => n.toLowerCase());
      await db
        .update(classes)
        .set({ groupId: row!.id })
        .where(sql`lower(${classes.name}) in (${sql.join(names.map((n) => sql`${n}`), sql`, `)})`);
    }
  }
  return SEED_CLASS_GROUPS.length;
}

/**
 * Seeds one guild's catalog once per seed version. Officers can rename or
 * retire seeded entries afterwards without the seed bringing them back.
 * Run inside withGuild(): rows go to that guild.
 */
/**
 * The hourly role a new guild starts with: tracking a raid mob's spawn
 * window. It is an ordinary role (officers can change every setting, or
 * remove it), built from the same settings as any role they add.
 */
export const STARTER_HOURLY_ROLE = {
  name: "Tracking",
  icon: "👁️",
  maxMinutes: 12 * 60,
  mobOverride: true,
  requiresMob: true,
  windowOnly: true,
  instructions: `**Be in place before you start.** Only start tracking once you're at {mob}'s spawn point with eyes on it. Tracking time counts from now.

When it spawns:

1. In Discord, type \`/pop mob:{mob} batphone:True\`. That marks it up, sends the @everyone batphone, and opens the raid channel.
2. Stay on it and post what you see in the raid channel until the raid arrives.
3. When it dies, record it with \`/tod mob:{mob}\`.`,
};

/** Only for a guild that has never had an hourly role (removed ones count), so a removed starter stays removed. */
async function seedHourlyRoles(db: Tx) {
  const [any] = await db.select({ id: hourlyRoles.id }).from(hourlyRoles).limit(1);
  if (!any) await db.insert(hourlyRoles).values(STARTER_HOURLY_ROLE).onConflictDoNothing();
}

export async function seedCatalog(db: Tx, { force = false } = {}) {
  const [marker] = await db.select().from(settings).where(eq(settings.key, SEED_MARKER));
  if (!force && marker && Number(marker.value) >= SEED_VERSION) {
    await seedClassGroups(db);
    await seedHourlyRoles(db);
    return { classes: 0, races: 0, skills: 0 };
  }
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
  await seedClassGroups(db);
  await seedHourlyRoles(db);
  return { classes: c.length, races: r.length, skills: s.length };
}
