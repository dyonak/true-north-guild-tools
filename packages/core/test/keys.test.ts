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
  it("requires a name, takes an optional web link, and only officers can change it", async () => {
    expect(cleanWikiUrl("  https://example.com/a b ")).toBe("https://example.com/a%20b");
    expect(cleanWikiUrl("")).toBeNull();
    expect(cleanWikiUrl("   ")).toBeNull();
    expect(cleanWikiUrl(undefined)).toBeNull();
    expect(() => cleanWikiUrl("monstersandmemories.wiki/Key")).toThrow(/full web address/);
    expect(() => cleanWikiUrl("javascript:alert(1)")).toThrow(/https/);

    await expect(addKeyEntry(db, alice, { name: "Crypt Key", wikiUrl: WIKI, description: "Opens the crypt" })).rejects.toBeInstanceOf(PermissionError);
    await expect(addKeyEntry(db, officer, { name: "Crypt Key", wikiUrl: "not a link", description: "d" })).rejects.toBeInstanceOf(UserError);
    // The wiki link is optional: blank or missing saves the key without one, and an edit can add or clear it.
    const plain = await addKeyEntry(db, officer, { name: "Plain Key", wikiUrl: "", description: "No wiki page yet" });
    expect(plain.wikiUrl).toBeNull();
    expect((await addKeyEntry(db, officer, { name: "Other Plain Key", description: "No link given" })).wikiUrl).toBeNull();
    expect((await updateKeyEntry(db, officer, plain.id, { wikiUrl: WIKI })).wikiUrl).toBe(WIKI);
    expect((await updateKeyEntry(db, officer, plain.id, { wikiUrl: "" })).wikiUrl).toBeNull();
    await expect(addKeyEntry(db, officer, { name: "Crypt Key", wikiUrl: WIKI, description: "  " })).rejects.toThrow(/description/);
    await expect(addKeyEntry(db, officer, { name: "", wikiUrl: WIKI, description: "Opens the crypt" })).rejects.toThrow(/2 to 60/);

    const crypt = await addKeyEntry(db, officer, { name: "Crypt Key", wikiUrl: WIKI, description: "Opens the crypt" });
    expect(crypt.isRaid).toBe(false);
    const sky = await addKeyEntry(db, officer, { name: "Sky Shard", wikiUrl: "https://example.com/sky", description: "Sky raid", isRaid: true });
    await expect(addKeyEntry(db, officer, { name: "crypt key", wikiUrl: WIKI, description: "Opens the crypt" })).rejects.toThrow(/already exists/);

    const edited = await updateKeyEntry(db, officer, crypt.id, { isRaid: true, wikiUrl: "https://example.com/crypt", description: " Opens   the crypt door " });
    expect(edited.isRaid).toBe(true);
    expect(edited.description).toBe("Opens the crypt door");
    await expect(updateKeyEntry(db, officer, crypt.id, { name: "Sky Shard" })).rejects.toThrow(/already exists/);
    await updateKeyEntry(db, officer, sky.id, { active: false });
    expect((await listCatalog(db)).keys.map((k) => k.name)).toEqual(["Crypt Key", "Other Plain Key", "Plain Key"]);
    expect((await listCatalog(db, { includeInactive: true })).keys).toHaveLength(4);

    const actions = (await db.select().from(auditLog)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["key.added", "key.edited", "key.retired"]));
  });

  it("lets owners add and remove keys on their characters", async () => {
    const crypt = await addKeyEntry(db, officer, { name: "Crypt Key", wikiUrl: WIKI, description: "Opens the crypt" });
    const sky = await addKeyEntry(db, officer, { name: "Sky Shard", wikiUrl: "https://example.com/sky", description: "Sky raid", isRaid: true });
    const c = await createCharacter(db, alice, { name: "Elowen" });

    await addCharacterKey(db, alice, c.id, crypt.id);
    await addCharacterKey(db, alice, c.id, "sky shard");
    await expect(addCharacterKey(db, alice, c.id, crypt.id)).rejects.toThrow(/already has Crypt Key/);
    await expect(addCharacterKey(db, bob, c.id, crypt.id)).rejects.toBeInstanceOf(PermissionError);

    const [char] = await listMemberCharacters(db, ALICE);
    // Raid keys come first.
    expect(char!.keys.map((k) => [k.keyName, k.isRaid, k.wikiUrl, k.description])).toEqual([
      ["Sky Shard", true, "https://example.com/sky", "Sky raid"],
      ["Crypt Key", false, WIKI, "Opens the crypt"],
    ]);

    // Characters point at the key itself, so a later edit to its name, description or wiki link
    // (adding one, changing it, or clearing it) shows on every character that already has it.
    const plain = await addKeyEntry(db, officer, { name: "Vault Key", description: "Opens the vault" });
    await addCharacterKey(db, alice, c.id, plain.id);
    const held = async () => (await listMemberCharacters(db, ALICE))[0]!.keys.find((k) => k.keyId === plain.id)!;
    expect(await held()).toMatchObject({ keyName: "Vault Key", wikiUrl: null, description: "Opens the vault" });
    await updateKeyEntry(db, officer, plain.id, { name: "Deep Vault Key", wikiUrl: "https://example.com/vault", description: "Opens the deep vault" });
    expect(await held()).toMatchObject({ keyName: "Deep Vault Key", wikiUrl: "https://example.com/vault", description: "Opens the deep vault" });
    await updateKeyEntry(db, officer, plain.id, { wikiUrl: "" });
    expect((await held()).wikiUrl).toBeNull();
    await removeCharacterKey(db, alice, c.id, plain.id);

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
    const crypt = await addKeyEntry(db, officer, { name: "Crypt Key", wikiUrl: WIKI, description: "Opens the crypt" });
    expect((await listCatalog(g2)).keys).toEqual([]);
    await join(g2, ALICE, "Alice", [ROLE_IDS.member]);
    const c2 = await createCharacter(g2, alice, { name: "Elowen" });
    await expect(addCharacterKey(g2, alice, c2.id, crypt.id)).rejects.toThrow(/Unknown key/);
  });
});
