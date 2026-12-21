import { and, asc, eq, sql } from "drizzle-orm";
import { items, mobItems, mobs, zones, type MobKind, type Tx } from "@tn/db";
import { recordAudit, type Actor } from "./audit";
import { isUniqueViolation, PermissionError, UserError } from "./errors";
import { saveMobZone } from "./scrape";
import { fetchMobPage, wikiKind, WIKI_HOSTS, type LootItem, type WikiRef } from "./wiki-loot";

export type Mob = typeof mobs.$inferSelect & { loot: LootItem[]; zoneName: string | null; zoneUrl: string | null };

function requireOfficer(actor: Actor) {
  if (!actor.access?.isOfficer) throw new PermissionError("Only officers can change the mob list.");
}

function cleanMobName(raw: string) {
  const name = raw.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 80) throw new UserError("Mob names are 2 to 80 characters.");
  return name;
}

/** Blank is allowed (no link). A link must be a page on one of the two wikis. */
export function cleanMobWikiUrl(raw: string | null | undefined): string | null {
  const v = raw?.trim() ?? "";
  if (!v) return null;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    throw new UserError("The wiki link must be a full web address, starting with https://.");
  }
  if (v.length > 500) throw new UserError("The wiki link is too long.");
  if (!wikiKind(v)) throw new UserError(`The wiki link must be a page on ${WIKI_HOSTS.mmwiki} or ${WIKI_HOSTS.miraheze}.`);
  url.protocol = "https:";
  url.hash = "";
  return url.toString();
}

function asMob(r: { mob: typeof mobs.$inferSelect; zoneName: string | null; zoneUrl: string | null }): Mob {
  return { ...r.mob, loot: Array.isArray(r.mob.loot) ? (r.mob.loot as LootItem[]) : [], zoneName: r.zoneName, zoneUrl: r.zoneUrl };
}

function selectMobs(db: Tx) {
  return db.select({ mob: mobs, zoneName: zones.name, zoneUrl: zones.wikiUrl }).from(mobs).leftJoin(zones, eq(zones.id, mobs.zoneId));
}

/** Mobs by name. `kind` keeps only raid mobs (the officers' list, with timers and events) or general mobs. */
export async function listMobs(db: Tx, { includeInactive = false, kind }: { includeInactive?: boolean; kind?: MobKind } = {}): Promise<Mob[]> {
  const rows = await selectMobs(db)
    .where(and(includeInactive ? undefined : eq(mobs.active, true), kind ? eq(mobs.kind, kind) : undefined))
    .orderBy(asc(sql`lower(${mobs.name})`));
  return rows.map(asMob);
}

export async function getMob(db: Tx, id: number): Promise<Mob | undefined> {
  const [r] = await selectMobs(db).where(eq(mobs.id, id));
  return r ? asMob(r) : undefined;
}

/** Items each mob drops, from the item list (mob id → items by name). */
export async function mobDrops(db: Tx): Promise<Map<number, { id: number; name: string; wikiUrl: string | null }[]>> {
  const rows = await db
    .select({ mobId: mobItems.mobId, id: items.id, name: items.name, wikiUrl: items.wikiUrl })
    .from(mobItems)
    .innerJoin(items, eq(items.id, mobItems.itemId))
    .orderBy(asc(sql`lower(${items.name})`));
  const out = new Map<number, { id: number; name: string; wikiUrl: string | null }[]>();
  for (const r of rows) {
    const list = out.get(r.mobId) ?? [];
    list.push({ id: r.id, name: r.name, wikiUrl: r.wikiUrl });
    out.set(r.mobId, list);
  }
  return out;
}

/** Turns a general mob (added from an item's droppers) into a raid mob, so it gets timers and can be tied to events. */
export async function upgradeMob(db: Tx, actor: Actor, id: number) {
  requireOfficer(actor);
  const mob = await getMob(db, id);
  if (!mob) throw new UserError("That mob no longer exists.");
  if (mob.kind === "raid") throw new UserError(`${mob.name} is already a raid mob.`);
  await db.update(mobs).set({ kind: "raid", updatedAt: new Date() }).where(eq(mobs.id, id));
  await recordAudit(db, actor, {
    type: "event",
    action: "mob.upgraded",
    summary: `${actor.name} upgraded ${mob.name} to a raid mob`,
    entityType: "mob",
    entityId: id,
    before: { kind: "general" },
    after: { kind: "raid" },
  });
  return { ...mob, kind: "raid" as const };
}

async function nameTaken(db: Tx, name: string, exceptId?: number) {
  const rows = await db.select({ id: mobs.id }).from(mobs).where(sql`lower(${mobs.name}) = lower(${name})`);
  return rows.some((r) => r.id !== exceptId);
}

export interface MobTimerInput {
  /** Hours from death to respawn; null = no timer. */
  respawnHours: number | null;
  /** Hours either side of the respawn time; null or 0 = exact. */
  varianceHours: number | null;
}

const MAX_RESPAWN_HOURS = 24 * 90;

/** Hours (decimals allowed) to stored minutes. A variance needs a respawn time and can't exceed it. */
export function cleanMobTimer(input: MobTimerInput): { respawnMinutes: number | null; varianceMinutes: number } {
  const { respawnHours: r, varianceHours: v } = input;
  for (const n of [r, v]) if (n !== null && !Number.isFinite(n)) throw new UserError("Respawn and variance must be numbers of hours.");
  if (r === null) {
    if (v) throw new UserError("Set a respawn time to use a variance.");
    return { respawnMinutes: null, varianceMinutes: 0 };
  }
  if (r <= 0 || r > MAX_RESPAWN_HOURS) throw new UserError(`Respawn time must be more than 0 and at most ${MAX_RESPAWN_HOURS} hours.`);
  const variance = v ?? 0;
  if (variance < 0) throw new UserError("Variance can't be negative.");
  if (variance > r) throw new UserError("Variance can't be longer than the respawn time.");
  return { respawnMinutes: Math.round(r * 60), varianceMinutes: Math.round(variance * 60) };
}

/** Stored minutes back to hours, for forms and display (null = no timer). */
export function mobTimerHours(mob: { respawnMinutes: number | null; varianceMinutes: number }) {
  if (mob.respawnMinutes === null) return null;
  const h = (m: number) => Math.round((m / 60) * 100) / 100;
  return { respawn: h(mob.respawnMinutes), variance: h(mob.varianceMinutes) };
}

export async function addMob(db: Tx, actor: Actor, input: { name: string; wikiUrl?: string | null; timer?: MobTimerInput }) {
  requireOfficer(actor);
  const name = cleanMobName(input.name);
  const wikiUrl = cleanMobWikiUrl(input.wikiUrl);
  const timer = cleanMobTimer(input.timer ?? { respawnHours: null, varianceHours: null });
  if (await nameTaken(db, name)) throw new UserError(`There is already a mob called ${name}.`);
  try {
    const [row] = await db.insert(mobs).values({ name, wikiUrl, ...timer }).returning();
    await recordAudit(db, actor, { type: "event", action: "mob.added", summary: `${actor.name} added the mob ${name}`, entityType: "mob", entityId: row!.id, after: { name, wikiUrl, ...timer } });
    return asMob({ mob: row!, zoneName: null, zoneUrl: null });
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError(`There is already a mob called ${name}.`);
    throw err;
  }
}

/** Returns the mob and whether its wiki link changed (so the caller re-reads loot). */
export async function updateMob(db: Tx, actor: Actor, id: number, patch: { name?: string; wikiUrl?: string | null; timer?: MobTimerInput; active?: boolean }) {
  requireOfficer(actor);
  const existing = await getMob(db, id);
  if (!existing) throw new UserError("That mob no longer exists.");
  const set: Partial<typeof mobs.$inferInsert> = {};
  if (patch.name !== undefined) {
    const name = cleanMobName(patch.name);
    if (name !== existing.name) {
      if (await nameTaken(db, name, id)) throw new UserError(`There is already a mob called ${name}.`);
      set.name = name;
    }
  }
  if (patch.wikiUrl !== undefined) {
    const wikiUrl = cleanMobWikiUrl(patch.wikiUrl);
    if (wikiUrl !== existing.wikiUrl) {
      set.wikiUrl = wikiUrl;
      Object.assign(set, { zoneId: null, zoneCheckedAt: null });
      if (!wikiUrl) Object.assign(set, { loot: [], lootFetchedAt: null, lootError: null });
    }
  }
  if (patch.timer !== undefined) {
    const t = cleanMobTimer(patch.timer);
    if (existing.kind === "general" && t.respawnMinutes !== null) throw new UserError(`Upgrade ${existing.name} to a raid mob to give it a timer.`);
    if (t.respawnMinutes !== existing.respawnMinutes) set.respawnMinutes = t.respawnMinutes;
    if (t.varianceMinutes !== existing.varianceMinutes) set.varianceMinutes = t.varianceMinutes;
  }
  if (patch.active !== undefined && patch.active !== existing.active) set.active = patch.active;
  if (Object.keys(set).length === 0) return { mob: existing, linkChanged: false };
  set.updatedAt = new Date();
  try {
    const [row] = await db.update(mobs).set(set).where(eq(mobs.id, id)).returning();
    const verb = set.active === false ? "retired" : set.active === true ? "restored" : "edited";
    const changed = Object.keys(set).filter((k) => ["name", "wikiUrl", "respawnMinutes", "varianceMinutes", "active"].includes(k));
    await recordAudit(db, actor, {
      type: "event",
      action: `mob.${verb}`,
      summary: `${actor.name} ${verb} the mob ${existing.name}${set.name ? ` → ${set.name}` : ""}`,
      entityType: "mob",
      entityId: id,
      before: Object.fromEntries(changed.map((k) => [k, (existing as Record<string, unknown>)[k]])),
      after: Object.fromEntries(changed.map((k) => [k, (set as Record<string, unknown>)[k]])),
    });
    return { mob: (await getMob(db, id))!, linkChanged: set.wikiUrl !== undefined && !!set.wikiUrl };
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError(`There is already a mob called ${set.name}.`);
    throw err;
  }
}

/** Stores the result of a loot lookup (and the zone the page names). */
export async function saveMobLoot(db: Tx, actor: Actor, id: number, result: { loot: LootItem[]; zone?: WikiRef | null } | { error: string }) {
  requireOfficer(actor);
  const mob = await getMob(db, id);
  if (!mob) throw new UserError("That mob no longer exists.");
  if ("error" in result) {
    await db.update(mobs).set({ lootError: result.error, updatedAt: new Date() }).where(eq(mobs.id, id));
    await recordAudit(db, actor, { type: "system", action: "mob.loot_failed", summary: `Loot lookup for ${mob.name} failed: ${result.error}`, entityType: "mob", entityId: id });
    return;
  }
  await db.update(mobs).set({ loot: result.loot, lootFetchedAt: new Date(), lootError: null, updatedAt: new Date() }).where(eq(mobs.id, id));
  if (result.zone !== undefined) await saveMobZone(db, id, result.zone);
  await recordAudit(db, actor, {
    type: "system",
    action: "mob.loot_updated",
    summary: `${actor.name} updated ${mob.name}'s loot from the wiki (${result.loot.length} item${result.loot.length === 1 ? "" : "s"})`,
    entityType: "mob",
    entityId: id,
    before: { loot: mob.loot.map((l) => l.name) },
    after: { loot: result.loot.map((l) => l.name) },
  });
}

/** Reads loot from the wiki (outside any transaction) and turns failures into a message. */
export async function lookupMobLoot(wikiUrl: string): Promise<{ loot: LootItem[]; zone: WikiRef | null } | { error: string }> {
  try {
    return await fetchMobPage(wikiUrl);
  } catch (err) {
    if (err instanceof UserError) return { error: err.message };
    const e = err as Error;
    if (e?.name === "TimeoutError" || e?.name === "AbortError") return { error: "The wiki took too long to answer." };
    return { error: "Couldn't reach the wiki." };
  }
}
