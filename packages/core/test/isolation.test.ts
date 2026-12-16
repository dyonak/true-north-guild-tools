import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { auditLog, characters, classes, createDb, members, type Db } from "@tn/db";
import {
  createCharacter,
  findMembers,
  getCharacter,
  listCatalog,
  resolveRoleMap,
  searchRoster,
  syncMember,
  updateCharacter,
  UserError,
} from "../src/index";
import { actorFor, guildDb, ROLE_IDS, setupDb, teardownDb, TEST_DB_URL, testSettings } from "./helpers";

const roleMap = resolveRoleMap(testSettings, [
  { id: ROLE_IDS.member, name: "Member" },
  { id: ROLE_IDS.officer, name: "Officer" },
]);
const ALICE = "300000000000000001";
const OFFICER = "300000000000000003";

async function join(db: Db, id: string, name: string, roleIds: string[]) {
  return syncMember(db, { discordId: id, username: name.toLowerCase(), displayName: name, roleIds }, roleMap, "daily_sync");
}

let g1: Db;
let g2: Db;
beforeEach(async () => {
  g1 = await setupDb();
  g2 = await guildDb(2);
});
afterAll(teardownDb);

describe("guild isolation", () => {
  it("keeps each guild's members, characters, catalog and audit separate", async () => {
    // The same Discord user can belong to two guilds, with the same character name in each.
    await join(g1, ALICE, "Alice", [ROLE_IDS.member]);
    await join(g2, ALICE, "Alice Two", [ROLE_IDS.member]);
    const alice = actorFor(ALICE, ["member"]);
    const c1 = await createCharacter(g1, alice, { name: "Elowen", className: "Cleric" });
    const c2 = await createCharacter(g2, alice, { name: "Elowen", className: "Wizard" });
    expect(c1.id).not.toBe(c2.id);

    expect((await searchRoster(g1, {})).map((r) => r.className)).toEqual(["Cleric"]);
    expect((await searchRoster(g2, {})).map((r) => r.className)).toEqual(["Wizard"]);
    expect((await findMembers(g2, "Alice")).map((m) => m.displayName)).toEqual(["Alice Two"]);
    expect(await getCharacter(g2, c1.id)).toBeUndefined();

    // Each guild has its own 18 seeded classes.
    expect((await listCatalog(g1)).classes).toHaveLength(18);
    expect((await listCatalog(g2)).classes).toHaveLength(18);

    const audits1 = await g1.select().from(auditLog);
    const audits2 = await g2.select().from(auditLog);
    expect(audits1.length).toBeGreaterThan(0);
    expect(audits1.every((a) => a.guildId === 1)).toBe(true);
    expect(audits2.every((a) => a.guildId === 2)).toBe(true);
  });

  it("refuses to touch another guild's rows by id", async () => {
    await join(g1, ALICE, "Alice", [ROLE_IDS.member]);
    await join(g2, OFFICER, "Olga", [ROLE_IDS.officer]);
    const c1 = await createCharacter(g1, actorFor(ALICE, ["member"]), { name: "Elowen" });
    const officer2 = actorFor(OFFICER, ["officer"]);

    await expect(updateCharacter(g2, officer2, c1.id, { level: 50 })).rejects.toBeInstanceOf(UserError);

    // A class id from guild 1 can't be used in guild 2.
    const [g1Class] = await g1.select().from(classes).limit(1);
    await join(g2, ALICE, "Alice", [ROLE_IDS.member]);
    await expect(createCharacter(g2, officer2, { name: "Borin", memberId: ALICE, classId: g1Class!.id })).rejects.toThrow("Unknown class");

    // Writing a row for another guild is blocked by the database itself.
    await expect(g2.insert(characters).values({ guildId: 1, name: "Sneaky", memberId: ALICE })).rejects.toThrow();
    const [check] = (await g1.execute(sql`select count(*)::int as n from characters where name = 'Sneaky'`)) as unknown as [{ n: number }];
    expect(check.n).toBe(0);
  });

  it("shows nothing to the app role when no guild is set", async () => {
    await join(g1, ALICE, "Alice", [ROLE_IDS.member]);
    const { db, client } = createDb(TEST_DB_URL, 1);
    try {
      await db.execute(sql`set role tn_app`);
      expect(await db.select().from(members)).toHaveLength(0);
      await expect(db.insert(members).values({ discordId: OFFICER, displayName: "X", username: "x" })).rejects.toThrow();
    } finally {
      await client.end({ timeout: 5 });
    }
  });
});
