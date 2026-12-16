import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { auditLog, characterKeys, type Db } from "@tn/db";
import {
  addCharacterKey,
  addKeyEntry,
  cleanWikiUrl,
  createCharacter,
  deleteCharacter,
  listCatalog,
  listMemberCharacters,
  PermissionError,
  removeCharacterKey,
  resolveRoleMap,
  syncMember,
  updateKeyEntry,
  UserError,
} from "../src/index";
import { actorFor, guildDb, ROLE_IDS, setupDb, teardownDb, testSettings } from "./helpers";

const roleMap = resolveRoleMap(testSettings, [
  { id: ROLE_IDS.member, name: "Member" },
  { id: ROLE_IDS.officer, name: "Officer" },
]);
const ALICE = "300000000000000001";
const BOB = "300000000000000002";
const OFFICER = "300000000000000003";
const WIKI = "https://monstersandmemories.wiki/wiki/Key_to_the_Crypt";

async function join(db: Db, id: string, name: string, roleIds: string[]) {
  return syncMember(db, { discordId: id, username: name.toLowerCase(), displayName: name, roleIds }, roleMap, "daily_sync");
}

let db: Db;
beforeEach(async () => {
  db = await setupDb();
  await join(db, ALICE, "Alice", [ROLE_IDS.member]);
  await join(db, BOB, "Bob", [ROLE_IDS.member]);
  await join(db, OFFICER, "Olga", [ROLE_IDS.officer]);
});
afterAll(teardownDb);

const alice = actorFor(ALICE, ["member"], "Alice");
const bob = actorFor(BOB, ["member"], "Bob");
const officer = actorFor(OFFICER, ["officer"], "Olga");

describe("keys catalog", () => {
  it("requires a name and a web link, and only officers can change it", async () => {
    expect(cleanWikiUrl("  https://example.com/a b ")).toBe("https://example.com/a%20b");
    expect(() => cleanWikiUrl("")).toThrow(/wiki page/);
    expect(() => cleanWikiUrl("monstersandmemories.wiki/Key")).toThrow(/full web address/);
    expect(() => cleanWikiUrl("javascript:alert(1)")).toThrow(/https/);

    await expect(addKeyEntry(db, alice, { name: "Crypt Key", wikiUrl: WIKI })).rejects.toBeInstanceOf(PermissionError);
    await expect(addKeyEntry(db, officer, { name: "Crypt Key", wikiUrl: "" })).rejects.toBeInstanceOf(UserError);
    await expect(addKeyEntry(db, officer, { name: "", wikiUrl: WIKI })).rejects.toThrow(/2 to 60/);

    const crypt = await addKeyEntry(db, officer, { name: "Crypt Key", wikiUrl: WIKI });
    expect(crypt.isRaid).toBe(false);
    const sky = await addKeyEntry(db, officer, { name: "Sky Shard", wikiUrl: "https://example.com/sky", isRaid: true });
    await expect(addKeyEntry(db, officer, { name: "crypt key", wikiUrl: WIKI })).rejects.toThrow(/already exists/);

    const edited = await updateKeyEntry(db, officer, crypt.id, { isRaid: true, wikiUrl: "https://example.com/crypt" });
    expect(edited.isRaid).toBe(true);
    await expect(updateKeyEntry(db, officer, crypt.id, { name: "Sky Shard" })).rejects.toThrow(/already exists/);
    await updateKeyEntry(db, officer, sky.id, { active: false });
    expect((await listCatalog(db)).keys.map((k) => k.name)).toEqual(["Crypt Key"]);
    expect((await listCatalog(db, { includeInactive: true })).keys).toHaveLength(2);

    const actions = (await db.select().from(auditLog)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["key.added", "key.edited", "key.retired"]));
  });

  it("lets owners add and remove keys on their characters", async () => {
    const crypt = await addKeyEntry(db, officer, { name: "Crypt Key", wikiUrl: WIKI });
    const sky = await addKeyEntry(db, officer, { name: "Sky Shard", wikiUrl: "https://example.com/sky", isRaid: true });
    const c = await createCharacter(db, alice, { name: "Elowen" });

    await addCharacterKey(db, alice, c.id, crypt.id);
    await addCharacterKey(db, alice, c.id, "sky shard");
    await expect(addCharacterKey(db, alice, c.id, crypt.id)).rejects.toThrow(/already has Crypt Key/);
    await expect(addCharacterKey(db, bob, c.id, crypt.id)).rejects.toBeInstanceOf(PermissionError);

    const [char] = await listMemberCharacters(db, ALICE);
    // Raid keys come first.
    expect(char!.keys.map((k) => [k.keyName, k.isRaid, k.wikiUrl])).toEqual([
      ["Sky Shard", true, "https://example.com/sky"],
      ["Crypt Key", false, WIKI],
    ]);

    await removeCharacterKey(db, officer, c.id, "Sky shard");
    await expect(removeCharacterKey(db, alice, c.id, sky.id)).rejects.toThrow(/doesn't have Sky Shard/);

    // A retired key can't be added, but stays on characters that already have it.
    await updateKeyEntry(db, officer, sky.id, { active: false });
    await expect(addCharacterKey(db, alice, c.id, sky.id)).rejects.toThrow(/Unknown key/);
    await updateKeyEntry(db, officer, crypt.id, { active: false });
    expect((await listMemberCharacters(db, ALICE))[0]!.keys).toHaveLength(1);

    await deleteCharacter(db, alice, c.id);
    expect(await db.select().from(characterKeys)).toHaveLength(0);
  });

  it("keeps keys separate per guild", async () => {
    const g2 = await guildDb(2);
    const crypt = await addKeyEntry(db, officer, { name: "Crypt Key", wikiUrl: WIKI });
    expect((await listCatalog(g2)).keys).toEqual([]);
    await join(g2, ALICE, "Alice", [ROLE_IDS.member]);
    const c2 = await createCharacter(g2, alice, { name: "Elowen" });
    await expect(addCharacterKey(g2, alice, c2.id, crypt.id)).rejects.toThrow(/Unknown key/);
  });
});
