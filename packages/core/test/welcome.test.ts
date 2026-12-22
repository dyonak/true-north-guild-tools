import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { guildSettingsSchema } from "@tn/config";
import { auditLog, members, type Db } from "@tn/db";
import { claimWelcome, DEFAULT_WELCOME_MESSAGE, finishWelcome, finishWelcomeTest, pendingWelcomes, pendingWelcomeTests, PermissionError, renderWelcome, requestWelcomeTest, resolveRoleMap, syncMember, UserError } from "../src/index";
import { actorFor, ROLE_IDS, setupDb, teardownDb, testSettings } from "./helpers";

const roleMap = resolveRoleMap(testSettings, [
  { id: ROLE_IDS.applicant, name: "Applicant" },
  { id: ROLE_IDS.member, name: "Member" },
  { id: ROLE_IDS.recruiter, name: "Recruiter" },
  { id: ROLE_IDS.officer, name: "Officer" },
]);
const ALICE = "300000000000000001";
const BOB = "300000000000000002";

function sync(db: Db, id: string, name: string, roleIds: string[], source: "daily_sync" | "live" | "login" = "live", discordJoinedAt?: Date) {
  return syncMember(db, { discordId: id, username: name.toLowerCase(), displayName: name, roleIds, discordJoinedAt }, roleMap, source);
}
async function state(db: Db, id: string) {
  const [m] = await db.select().from(members).where(eq(members.discordId, id));
  return m?.welcomeState ?? null;
}

let db: Db;
beforeEach(async () => {
  db = await setupDb();
});
afterAll(teardownDb);

describe("applicant welcome", () => {
  it("queues a welcome when someone is seen getting Applicant", async () => {
    await sync(db, ALICE, "Alice", [ROLE_IDS.applicant], "live");
    expect(await state(db, ALICE)).toBe("pending");
    // Another update doesn't queue it again once sent.
    await finishWelcome(db, ALICE, "Alice", "sent");
    await sync(db, ALICE, "Alice", [], "live");
    await sync(db, ALICE, "Alice", [ROLE_IDS.applicant], "live");
    expect(await state(db, ALICE)).toBe("sent");
  });

  it("doesn't welcome people who already held Applicant when first seen, or members", async () => {
    await sync(db, ALICE, "Alice", [ROLE_IDS.applicant], "daily_sync");
    expect(await state(db, ALICE)).toBeNull();
    await sync(db, ALICE, "Alice", [ROLE_IDS.applicant], "live"); // no role change
    expect(await state(db, ALICE)).toBeNull();
    await sync(db, BOB, "Bob", [ROLE_IDS.applicant, ROLE_IDS.member], "live");
    expect(await state(db, BOB)).toBeNull();
  });

  it("queues a newcomer the sync finds with Applicant when they joined the server recently", async () => {
    await sync(db, ALICE, "Alice", [ROLE_IDS.applicant], "daily_sync", new Date(Date.now() - 60 * 60_000));
    expect(await state(db, ALICE)).toBe("pending");
    await sync(db, BOB, "Bob", [ROLE_IDS.applicant], "daily_sync", new Date(Date.now() - 30 * 24 * 60 * 60_000));
    expect(await state(db, BOB)).toBeNull();
  });

  it("audits skipped and posted welcomes with the reason", async () => {
    await sync(db, ALICE, "Alice", [ROLE_IDS.applicant], "live");
    await finishWelcome(db, ALICE, "Alice", "skipped", "the welcome is turned off in Settings");
    await sync(db, BOB, "Bob", [ROLE_IDS.applicant], "live");
    await finishWelcome(db, BOB, "Bob", "posted");
    expect(await state(db, BOB)).toBe("sent");
    const [skip] = await db.select().from(auditLog).where(eq(auditLog.action, "member.welcome_skipped"));
    expect(skip!.summary).toContain("turned off in Settings");
    const [posted] = await db.select().from(auditLog).where(eq(auditLog.action, "member.welcome_posted"));
    expect(posted!.summary).toContain("DMs closed");
  });

  it("queues a grant the daily sync catches for a known member (bot was offline)", async () => {
    await sync(db, ALICE, "Alice", [ROLE_IDS.recruiter], "daily_sync");
    await sync(db, ALICE, "Alice", [ROLE_IDS.applicant], "daily_sync");
    expect(await state(db, ALICE)).toBe("pending");
  });

  it("claims once, puts retries back, and audits the outcome", async () => {
    await sync(db, ALICE, "Alice", [ROLE_IDS.applicant], "live");
    expect((await pendingWelcomes(db)).map((m) => m.discordId)).toEqual([ALICE]);
    expect(await claimWelcome(db, ALICE)).toBe(true);
    expect(await state(db, ALICE)).toBe("sending");
    await finishWelcome(db, ALICE, "Alice", "retry");
    expect(await state(db, ALICE)).toBe("pending");
    await claimWelcome(db, ALICE);
    await finishWelcome(db, ALICE, "Alice", "failed");
    expect(await claimWelcome(db, ALICE)).toBe(false);
    expect(await pendingWelcomes(db)).toEqual([]);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "member.welcome_failed"));
    expect(audits[0]!.summary).toContain("DMs are closed");
  });

  it("fills in the name, guild and site link", () => {
    const text = renderWelcome(testSettings, { name: "Kaela", guild: "True North", site: "https://tn.example.com/" });
    expect(text).toContain("Welcome to True North, Kaela!");
    expect(text).toContain("https://tn.example.com/characters");
    expect(text).not.toMatch(/\{(name|guild|site)\}/);
    const custom = guildSettingsSchema.parse({ ...testSettings, welcome: { enabled: true, message: "Hi {name}, see {site}/roster" } });
    expect(renderWelcome(custom, { name: "Kaela", guild: "TN", site: "https://x.test" })).toBe("Hi Kaela, see https://x.test/roster");
    expect(DEFAULT_WELCOME_MESSAGE.length).toBeLessThan(1800);
  });

  it("queues a test for a Guild Admin, clears it when done, and audits both", async () => {
    const ADMIN = "900000000000000002";
    await sync(db, ADMIN, "Dee", [ROLE_IDS.member, ROLE_IDS.officer], "daily_sync");
    await expect(requestWelcomeTest(db, actorFor(ALICE, ["member"], "Alice"))).rejects.toThrow(PermissionError);
    await expect(requestWelcomeTest(db, actorFor("900000000000000001", ["member"], "Lee"))).rejects.toThrow(UserError); // not on the roster
    await requestWelcomeTest(db, actorFor(ADMIN, ["member", "officer"], "Dee"));
    expect((await pendingWelcomeTests(db)).map((t) => t.discordId)).toEqual([ADMIN]);
    expect(await state(db, ADMIN)).toBeNull(); // a test never touches the real welcome
    await finishWelcomeTest(db, ADMIN, "Dee", "failed", "your DMs from server members are closed");
    expect(await pendingWelcomeTests(db)).toEqual([]);
    const [a] = await db.select().from(auditLog).where(eq(auditLog.action, "welcome.test_failed"));
    expect(a!.summary).toContain("DMs from server members are closed");
  });
});
