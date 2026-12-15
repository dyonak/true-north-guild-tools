import { and, asc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { characters, members, type Tx } from "@tn/db";
import { guildStartDate } from "./members";
import { listMemberCharacters } from "./roster";

export interface WhoMatch {
  discordId: string;
  displayName: string;
  username: string;
  status: "active" | "departed";
  /** What matched: a character name, the display name, or the handle. */
  matchedOn: string;
}

/**
 * Finds members by Discord display name, Discord handle, or any character
 * name, case-insensitive. Exact matches win; if there are none, falls back to
 * names that start with the text.
 */
export async function findMembers(db: Tx, rawQuery: string, limit = 25): Promise<WhoMatch[]> {
  const q = rawQuery.trim().replace(/^@/, "");
  if (!q) return [];
  const exact = await matchMembers(db, q, false, limit);
  if (exact.length) return exact;
  return matchMembers(db, q, true, limit);
}

async function matchMembers(db: Tx, q: string, prefix: boolean, limit: number): Promise<WhoMatch[]> {
  const pattern = prefix ? `${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%` : q.replace(/[%_\\]/g, (m) => `\\${m}`);
  const byMember = await db
    .select({
      discordId: members.discordId,
      displayName: members.displayName,
      username: members.username,
      status: members.status,
    })
    .from(members)
    .where(or(ilike(members.displayName, pattern), ilike(members.username, pattern), eq(members.discordId, q)))
    .orderBy(asc(members.displayName))
    .limit(limit);
  const byCharacter = await db
    .select({
      discordId: members.discordId,
      displayName: members.displayName,
      username: members.username,
      status: members.status,
      characterName: characters.name,
    })
    .from(characters)
    .innerJoin(members, eq(members.discordId, characters.memberId))
    .where(ilike(characters.name, pattern))
    .orderBy(asc(characters.name))
    .limit(limit);

  const out = new Map<string, WhoMatch>();
  for (const m of byMember) out.set(m.discordId, { ...m, matchedOn: m.displayName });
  for (const c of byCharacter) {
    if (!out.has(c.discordId)) {
      out.set(c.discordId, {
        discordId: c.discordId,
        displayName: c.displayName,
        username: c.username,
        status: c.status,
        matchedOn: c.characterName,
      });
    }
  }
  // Active members first.
  return [...out.values()].sort((a, b) => (a.status === b.status ? 0 : a.status === "active" ? -1 : 1)).slice(0, limit);
}

export async function memberSummary(db: Tx, discordId: string) {
  const [member] = await db.select().from(members).where(eq(members.discordId, discordId));
  if (!member) return undefined;
  const chars = await listMemberCharacters(db, discordId);
  return {
    member,
    guildStart: guildStartDate(member),
    characters: chars,
    // DKP arrives in Phase 3.
    dkp: null as null | { balance: number },
  };
}

export async function getMembersByIds(db: Tx, ids: string[]) {
  if (!ids.length) return [];
  return db.select().from(members).where(inArray(members.discordId, ids));
}

export async function listMembers(db: Tx, opts: { includeDeparted?: boolean; q?: string } = {}) {
  const conds = [];
  if (!opts.includeDeparted) conds.push(eq(members.status, "active"));
  if (opts.q?.trim()) {
    const like = `%${opts.q.trim().replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    conds.push(or(ilike(members.displayName, like), ilike(members.username, like))!);
  }
  return db
    .select({
      discordId: members.discordId,
      displayName: members.displayName,
      username: members.username,
      roles: members.roles,
      status: members.status,
      guildJoinedAt: members.guildJoinedAt,
      discordJoinedAt: members.discordJoinedAt,
      lastMessageAt: members.lastMessageAt,
      characterCount: sql<number>`(select count(*)::int from characters c where c.member_id = ${members.discordId})`,
    })
    .from(members)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(asc(sql`lower(${members.displayName})`));
}
