import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { auditLog, members, roleHistory, type Db } from "@tn/db";
import {
  applyImport,
  cleanOriginalOwner,
  computeAccess,
  viewAsAccess,
  viewAsOptions,
  createCharacter,
  normalizeCharacterName,
  resolveCharacterByName,
  splitCharacterName,
  suggestCharacters,
  deleteCharacter,
  detectColumns,
  durationSince,
  findMembers,
  listImportRows,
  markLeftServer,
  memberSummary,
  parseCsv,
  PermissionError,
  removeCharacterSkill,
  resolveImportRow,
  resolveRoleMap,
  rosterCharacterDetails,
  rosterMembers,
  searchRoster,
  setCharacterSkill,
  stageImport,
  syncMember,
  updateCharacter,
  updateMemberRecord,
  UserError,
} from "../src/index";
import { actorFor, ROLE_IDS, setupDb, teardownDb, testSettings } from "./helpers";

const guildRoles = [
  { id: ROLE_IDS.applicant, name: "Applicant" },
  { id: ROLE_IDS.member, name: "Member" },
  { id: ROLE_IDS.recruiter, name: "Recruiter" },
  { id: ROLE_IDS.officer, name: "Officer" },
  { id: "299999999999999999", name: "Raider" },
];
const roleMap = resolveRoleMap(testSettings, guildRoles);

const ALICE = "300000000000000001";
const BOB = "300000000000000002";
const OFFICER = "300000000000000003";

async function addMember(db: Db, id: string, name: string, roleIds: string[], source: "daily_sync" | "live" = "daily_sync") {
  return syncMember(db, { discordId: id, username: name.toLowerCase(), displayName: name, roleIds, discordJoinedAt: new Date("2024-01-01T00:00:00Z") }, roleMap, source);
}

let db: Db;
beforeEach(async () => {
  db = await setupDb();
});
afterAll(teardownDb);

describe("access", () => {
  it("maps roles to levels and flags leaders and admins", () => {
    expect(computeAccess("1", [], testSettings).level).toBe("visitor");
    expect(computeAccess("1", ["applicant"], testSettings).isGuildMember).toBe(true);
    expect(computeAccess("1", ["member", "officer"], testSettings).isOfficer).toBe(true);
    const leader = computeAccess("900000000000000001", [], testSettings);
    expect(leader.isOfficer && leader.canManageSystem && leader.isGuildLeader).toBe(true);
    const admin = computeAccess("900000000000000002", [], testSettings);
    // Guild Admins have every officer right.
    expect(admin.canManageSystem && admin.isOfficer && admin.isGuildMember).toBe(true);
    expect(computeAccess("1", ["member"], testSettings, { inServer: false }).level).toBe("visitor");
  });

  it("lets officers and above view as lower roles only", () => {
    const officer = computeAccess("1", ["officer"], testSettings);
    const leader = computeAccess("900000000000000001", ["officer"], testSettings);
    const admin = computeAccess("900000000000000002", [], testSettings);
    expect(viewAsOptions(officer)).toEqual(["recruiter", "member", "applicant"]);
    expect(viewAsOptions(leader)).toEqual(["officer", "recruiter", "member", "applicant"]);
    expect(viewAsOptions(admin)).toEqual(["guild_leader", "officer", "recruiter", "member", "applicant"]);
    expect(viewAsOptions(computeAccess("1", ["recruiter"], testSettings))).toEqual([]);
    // Same or higher roles, unknown values, and people under Officer get nothing.
    for (const role of ["officer", "guild_leader", "guild_admin", "visitor", "", null]) expect(viewAsAccess(officer, role)).toBeNull();
    expect(viewAsAccess(leader, "guild_leader")).toBeNull();
    expect(viewAsAccess(computeAccess("1", ["recruiter"], testSettings), "member")).toBeNull();
  });

  it("gives a viewed role exactly what a real holder has", () => {
    const admin = computeAccess("900000000000000002", ["officer"], testSettings, { superAdmin: true });
    for (const role of ["officer", "recruiter", "member", "applicant"] as const) {
      expect(viewAsAccess(admin, role)).toEqual({ ...computeAccess("1", [role], testSettings), discordId: admin.discordId });
    }
    const asLeader = viewAsAccess(admin, "guild_leader")!;
    expect(asLeader).toMatchObject({ isGuildLeader: true, canManageSystem: true, isOfficer: true, isGuildAdmin: false, isSuperAdmin: false });
  });

  it("resolves role names and IDs", () => {
    expect(roleMap.get(ROLE_IDS.officer)).toBe("officer");
    expect(roleMap.has("299999999999999999")).toBe(false);
    const byId = resolveRoleMap({ roles: { applicant: ROLE_IDS.applicant, member: "Member", recruiter: "Nope", officer: "Officer" } }, guildRoles);
    expect(byId.get(ROLE_IDS.applicant)).toBe("applicant");
    expect([...byId.values()]).not.toContain("recruiter");
  });
});

describe("role sync", () => {
  it("ignores people with no guild roles", async () => {
    expect(await addMember(db, ALICE, "Alice", ["299999999999999999"])).toBeNull();
  });

  it("records unknown start dates for roles held when first seen, and dated grants after", async () => {
    await addMember(db, ALICE, "Alice", [ROLE_IDS.applicant]);
    let [m] = await db.select().from(members).where(eq(members.discordId, ALICE));
    expect(m!.roles).toEqual(["applicant"]);
    expect(m!.guildJoinedAt).toBeNull();

    await addMember(db, ALICE, "Alice", [ROLE_IDS.member], "live");
    [m] = await db.select().from(members).where(eq(members.discordId, ALICE));
    expect(m!.roles).toEqual(["member"]);
    expect(m!.guildJoinedAt).not.toBeNull();
    const history = await db.select().from(roleHistory).where(eq(roleHistory.memberId, ALICE));
    const applicant = history.find((h) => h.role === "applicant")!;
    expect(applicant.grantedAt).toBeNull();
    expect(applicant.removedAt).not.toBeNull();
    expect(history.find((h) => h.role === "member")!.grantedAt).not.toBeNull();
  });

  it("dates a live grant for a brand new member", async () => {
    await addMember(db, BOB, "Bob", [ROLE_IDS.applicant], "live");
    const [m] = await db.select().from(members).where(eq(members.discordId, BOB));
    expect(m!.guildJoinedAt).not.toBeNull();
  });

  it("marks departed on losing all roles or leaving, and back on rejoin", async () => {
    await addMember(db, ALICE, "Alice", [ROLE_IDS.member]);
    await addMember(db, ALICE, "Alice", []);
    let [m] = await db.select().from(members).where(eq(members.discordId, ALICE));
    expect(m!.status).toBe("departed");
    await addMember(db, ALICE, "Alice", [ROLE_IDS.member]);
    [m] = await db.select().from(members).where(eq(members.discordId, ALICE));
    expect(m!.status).toBe("active");
    await markLeftServer(db, ALICE);
    [m] = await db.select().from(members).where(eq(members.discordId, ALICE));
    expect(m!.status).toBe("departed");
    expect(m!.inServer).toBe(false);
    expect(m!.roles).toEqual([]);
    const actions = (await db.select().from(auditLog)).map((a) => a.action);
    expect(actions).toContain("member.departed");
    expect(actions).toContain("member.left_server");
  });

  it("keeps an officer's departed mark through unchanged syncs", async () => {
    await addMember(db, ALICE, "Alice", [ROLE_IDS.member]);
    await addMember(db, OFFICER, "Olga", [ROLE_IDS.member, ROLE_IDS.officer]);
    await updateMemberRecord(db, actorFor(OFFICER, ["member", "officer"]), ALICE, { status: "departed", notes: "Quit the game" });
    await addMember(db, ALICE, "Alice", [ROLE_IDS.member]);
    const [m] = await db.select().from(members).where(eq(members.discordId, ALICE));
    expect(m!.status).toBe("departed");
    expect(m!.notes).toBe("Quit the game");
    await expect(updateMemberRecord(db, actorFor(ALICE, ["member"]), ALICE, { notes: "x" })).rejects.toBeInstanceOf(PermissionError);
  });
});

describe("characters", () => {
  beforeEach(async () => {
    await addMember(db, ALICE, "Alice", [ROLE_IDS.member]);
    await addMember(db, BOB, "Bob", [ROLE_IDS.applicant]);
    await addMember(db, OFFICER, "Olga", [ROLE_IDS.member, ROLE_IDS.officer]);
  });

  it("lets members manage their own characters and officers manage anyone's", async () => {
    const alice = actorFor(ALICE, ["member"], "Alice");
    const bob = actorFor(BOB, ["applicant"], "Bob");
    const officer = actorFor(OFFICER, ["member", "officer"], "Olga");

    const c = await createCharacter(db, alice, { name: "Thrandor", level: 12, className: "fighter", raceName: "Dwarf" });
    expect(c.className).toBe("Fighter");
    expect(c.raceName).toBe("Dwarf");

    await expect(createCharacter(db, bob, { name: "thrandor" })).rejects.toThrow(/already on the roster \(played by Alice\)/);
    await expect(updateCharacter(db, bob, c.id, { level: 13 })).rejects.toBeInstanceOf(PermissionError);
    await expect(createCharacter(db, bob, { name: "Sneaky", memberId: ALICE })).rejects.toBeInstanceOf(PermissionError);
    await expect(createCharacter(db, alice, { name: "Bad1" })).rejects.toBeInstanceOf(UserError);
    // Plain letters, at most a first and a last name: no punctuation, digits or accents, on add or rename.
    for (const bad of ["Three Word Name", "D'arko", "Vel-Kor", "Zoë", "Ab", "Bad_Name", "Emoji😀", "Good B4d", "Good X"]) {
      await expect(createCharacter(db, alice, { name: bad })).rejects.toThrow(/first name/);
      await expect(updateCharacter(db, alice, c.id, { name: bad })).rejects.toThrow(/first name/);
    }
    // Outer and doubled spaces are trimmed and each name's first letter is capitalized.
    expect(normalizeCharacterName("  mcTavish ")).toBe("McTavish");
    expect(normalizeCharacterName(" bob   mcSmith ")).toBe("Bob McSmith");
    expect(splitCharacterName("Bob McSmith")).toEqual({ first: "Bob", last: "McSmith" });
    expect(splitCharacterName("Bob")).toEqual({ first: "Bob", last: null });
    await expect(createCharacter(db, alice, { name: "Lvl", level: 0 })).rejects.toThrow(/Level/);
    await expect(createCharacter(db, alice, { name: "Lvl", level: 61 })).rejects.toThrow(/Level must be 1 to 60/);
    await expect(createCharacter(db, alice, { name: "Classy", className: "Pirate" })).rejects.toThrow(/Unknown class/);

    const up = await updateCharacter(db, officer, c.id, { level: 20, memberId: BOB, originalOwner: "alice" });
    expect(up.level).toBe(20);
    expect(up.memberId).toBe(BOB);
    await expect(updateCharacter(db, alice, c.id, { level: 21 })).rejects.toBeInstanceOf(PermissionError);
    await expect(updateCharacter(db, bob, c.id, { originalOwner: "me" })).rejects.toBeInstanceOf(PermissionError);

    await setCharacterSkill(db, bob, c.id, "carpentry", 186);
    await setCharacterSkill(db, bob, c.id, "Mining", 40);
    await expect(setCharacterSkill(db, bob, c.id, "Mining", 301)).rejects.toThrow(/0 to 300/);
    await setCharacterSkill(db, bob, c.id, "Mining", 300);
    const found = await searchRoster(db, { skillId: (await db.query.skills.findFirst({ where: (s, { eq }) => eq(s.name, "Carpentry") }))!.id, minSkill: 150 });
    expect(found.map((r) => [r.name, r.skillValue])).toEqual([["Thrandor", 186]]);
    const details = await rosterCharacterDetails(db, [c.id, 999999]);
    expect(details.get(c.id)!.skills.map((x) => [x.name, x.value])).toEqual([["Carpentry", 186], ["Mining", 300]]);
    expect(details.get(c.id)!.keys).toEqual([]);
    expect(details.get(999999)).toEqual({ keys: [], skills: [] });
    // Members with no characters are on the member list too.
    expect((await rosterMembers(db)).map((m) => m.displayName)).toEqual(expect.arrayContaining(["Alice", "Bob"]));
    await removeCharacterSkill(db, bob, c.id, "Mining");
    await expect(removeCharacterSkill(db, bob, c.id, "Mining")).rejects.toThrow(/no Mining/);

    await deleteCharacter(db, officer, c.id);
    expect(await searchRoster(db, {})).toEqual([]);
    const actions = (await db.select().from(auditLog)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["character.created", "character.updated", "character.skill_set", "character.skill_removed", "character.deleted"]));
    expect(new Set((await db.select().from(auditLog)).map((a) => a.type))).toEqual(new Set(["roster"]));
  });

  it("treats first and last name together as the character's identity", async () => {
    const alice = actorFor(ALICE, ["member"], "Alice");
    const bob = actorFor(BOB, ["applicant"], "Bob");
    const solo = await createCharacter(db, alice, { name: "Korgan" });
    const smith = await createCharacter(db, alice, { name: "thrandor smith" });
    expect(smith.name).toBe("Thrandor Smith");
    // One character with the first name: the first name alone finds it.
    expect((await resolveCharacterByName(db, "thrandor"))?.id).toBe(smith.id);
    // Another player's character can share the first name, but not the full name.
    const jones = await createCharacter(db, bob, { name: "Thrandor Jones" });
    await expect(createCharacter(db, bob, { name: "Thrandor  SMITH" })).rejects.toThrow(/Thrandor Smith is already on the roster \(played by Alice\)/);
    // A shared first name is refused with the full names, never guessed.
    await expect(resolveCharacterByName(db, "Thrandor")).rejects.toThrow(/More than one character is called Thrandor: Thrandor Jones \(Bob\), Thrandor Smith \(Alice\)\. Use the full name\./);
    expect((await resolveCharacterByName(db, "thrandor jones"))?.id).toBe(jones.id);
    expect(await resolveCharacterByName(db, "Thrandor Brown")).toBeUndefined();
    // A character with no last name is its own identity beside the ones with one.
    const bare = await createCharacter(db, bob, { name: "Thrandor" });
    expect((await resolveCharacterByName(db, "Thrandor"))?.id).toBe(bare.id);
    // A last name can be added later by renaming.
    const renamed = await updateCharacter(db, alice, solo.id, { name: "Korgan Ironfist" });
    expect(renamed.name).toBe("Korgan Ironfist");
    // Someone else's character can't be renamed, except by an officer.
    await expect(updateCharacter(db, bob, solo.id, { name: "Korgan Stolen" })).rejects.toBeInstanceOf(PermissionError);
    const byOfficer = await updateCharacter(db, actorFor(OFFICER, ["member", "officer"], "Olga"), jones.id, { name: "Thrandor Jonas" });
    expect(byOfficer.name).toBe("Thrandor Jonas");
    expect((await resolveCharacterByName(db, "korgan"))?.id).toBe(solo.id);
    // Autocomplete finds a character by the start of either name.
    const names = (await suggestCharacters(db, alice, "iron")).map((r) => r.name);
    expect(names).toEqual(["Korgan Ironfist"]);
  });

  it("capitalizes names and ignores yes/no answers as original owners", async () => {
    const alice = actorFor(ALICE, ["member"], "Alice");
    const c = await createCharacter(db, alice, { name: "  elowen ", level: 1, originalOwner: "yes" });
    expect(c.name).toBe("Elowen");
    expect(c.originalOwner).toBeNull();
    const d = await createCharacter(db, alice, { name: "brakk", originalOwner: "@carl" });
    expect(d.name).toBe("Brakk");
    expect(d.originalOwner).toBe("carl");
    expect(cleanOriginalOwner("No")).toBeNull();
    expect(cleanOriginalOwner(" ")).toBeNull();
  });

  it("blocks visitors and hides departed members from the default roster", async () => {
    const visitor = actorFor("399999999999999999", []);
    await expect(createCharacter(db, visitor, { name: "Nobody" })).rejects.toBeInstanceOf(PermissionError);
    const alice = actorFor(ALICE, ["member"], "Alice");
    await createCharacter(db, alice, { name: "Elowen", className: "Druid" });
    await addMember(db, ALICE, "Alice", []);
    expect(await searchRoster(db, {})).toHaveLength(0);
    expect(await searchRoster(db, { includeDeparted: true })).toHaveLength(1);
  });

  it("finds members for /who by display name, handle, or character", async () => {
    const alice = actorFor(ALICE, ["member"], "Alice");
    await createCharacter(db, alice, { name: "Elowen", className: "Druid", level: 30 });
    expect((await findMembers(db, "ELOWEN")).map((m) => m.discordId)).toEqual([ALICE]);
    expect((await findMembers(db, "alice")).map((m) => m.discordId)).toEqual([ALICE]);
    expect((await findMembers(db, "@bob"))[0]!.discordId).toBe(BOB);
    expect((await findMembers(db, "elo"))[0]!.matchedOn).toBe("Elowen");
    expect(await findMembers(db, "zzz")).toEqual([]);
    const summary = await memberSummary(db, ALICE);
    expect(summary!.characters.map((c) => c.name)).toEqual(["Elowen"]);
    expect(summary!.guildStart?.toISOString()).toBe("2024-01-01T00:00:00.000Z");
  });
});

describe("import", () => {
  const csv = [
    "Timestamp,Discord Handle,Character First Name,Class,Original Owner",
    "1/5/2025 10:00:00,alice,Elowen,Druid,",
    '1/6/2025 10:00:00,@Alice,"Brakk",Warrior,carl',
    "1/7/2025 10:00:00,unknownguy,Ghosty,Rogue,",
    "1/8/2025 10:00:00,bob,elowen,Cleric,",
    "1/9/2025 10:00:00,bob,Mendel,Cleric,bob",
  ].join("\r\n");

  it("parses CSV and detects columns", () => {
    const rows = parseCsv('a,"b,c","d ""q"""\n1,2,3\n');
    expect(rows).toEqual([["a", "b,c", 'd "q"'], ["1", "2", "3"]]);
    expect(detectColumns(parseCsv(csv)[0]!)).toEqual({ timestamp: 0, handle: 1, character: 2, className: 3, originalOwner: 4 });
  });

  it("stages, lets officers resolve, and applies", async () => {
    await addMember(db, ALICE, "Alice", [ROLE_IDS.member]);
    await addMember(db, BOB, "Bob", [ROLE_IDS.member]);
    await addMember(db, OFFICER, "Olga", [ROLE_IDS.member, ROLE_IDS.officer]);
    const officer = actorFor(OFFICER, ["member", "officer"], "Olga");
    await expect(stageImport(db, actorFor(ALICE, ["member"]), csv)).rejects.toBeInstanceOf(PermissionError);

    const { batchId } = await stageImport(db, officer, csv);
    let rows = await listImportRows(db, batchId);
    expect(rows.map((r) => r.row.status)).toEqual(["pending", "pending", "unmatched", "skipped", "pending"]);

    const ghost = rows.find((r) => r.row.characterName === "Ghosty")!;
    await resolveImportRow(db, officer, ghost.row.id, { memberId: BOB });

    const resolved = (await db.select().from(auditLog)).find((a) => a.action === "import.row_resolved");
    expect(resolved?.type).toBe("roster");
    expect(resolved?.summary).toMatch(/matched roster sheet row \d+ \(Ghosty\) to Bob/);

    const result = await applyImport(db, officer, batchId);
    expect(result.imported).toBe(4);
    rows = await listImportRows(db, batchId);
    expect(rows.find((r) => r.row.characterName === "Brakk")!.row.note).toMatch(/Unknown class/);

    const roster = await searchRoster(db, {});
    const byName = Object.fromEntries(roster.map((r) => [r.name, r]));
    expect(byName.Brakk!.originalOwner).toBe("carl");
    expect(byName.Mendel!.originalOwner).toBeNull();
    expect(byName.Elowen!.className).toBe("Druid");
    expect(byName.Ghosty!.memberId).toBe(BOB);
    const [a] = await db.select().from(members).where(eq(members.discordId, ALICE));
    expect(a!.guildJoinedAt).not.toBeNull();
  });
});

describe("format", () => {
  it("describes durations", () => {
    const now = new Date("2026-12-15T00:00:00Z");
    expect(durationSince(new Date("2024-09-01T00:00:00Z"), now)).toBe("2 years, 3 months");
    expect(durationSince(new Date("2026-12-03T00:00:00Z"), now)).toBe("12 days");
    expect(durationSince(null, now)).toBe("unknown");
  });
});
