import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getGuildById, syncLegacyConfig } from "@tn/db";
import type { AppConfig } from "@tn/config";
import { featureEnabled,
  featureInTesting, googleCredentials, parseIdList, saveGoogleCredentials, saveGuildSettings, type GuildSettingsInput } from "../src/index";
import { actorFor, platformTestDb, setupDb, teardownDb } from "./helpers";

const LEADER = "900000000000000001";
const ADMIN = "900000000000000002";
const config = {
  timezone: "America/Chicago",
  platform: { superAdmins: [], homeGuildId: 1 },
  web: { url: "http://localhost:3000", authSecret: "x".repeat(32) },
  google: {},
  discord: {
    token: "t",
    clientId: "c",
    clientSecret: "s",
    guildId: "100000000000000001",
    roles: { applicant: "Applicant", member: "Member", recruiter: "Recruiter", officer: "From YAML" },
    guildLeaders: [LEADER],
    guildAdmins: [ADMIN],
    channels: {},
  },
} as unknown as AppConfig;

beforeAll(async () => {
  await setupDb();
});
afterAll(teardownDb);

async function input(over: Partial<GuildSettingsInput> = {}): Promise<GuildSettingsInput> {
  const g = (await getGuildById(platformTestDb(), 1))!;
  return { timezone: g.timezone, roles: g.settings.roles, channels: g.settings.channels, features: g.settings.features, events: g.settings.events, guildLeaders: g.settings.guildLeaders, guildAdmins: g.settings.guildAdmins, ...over };
}

describe("guild settings", () => {
  it("lets leaders change settings but only admins change the people lists", async () => {
    const db = platformTestDb();
    const guild = (await getGuildById(db, 1))!;
    const leader = actorFor(LEADER, []);
    await saveGuildSettings(db, leader, guild, await input({ features: { events: "admins" }, events: { archiveDays: 10, reminderMinutes: 5 } }));
    const after = (await getGuildById(db, 1))!;
    expect(after.settings.features.events).toBe("admins");
    expect(after.settings.events.archiveDays).toBe(10);
    expect(after.settings.editedInWeb).toBe(true);
    await expect(saveGuildSettings(db, leader, after, await input({ guildLeaders: [] }))).rejects.toThrow(/Only Guild Admins/);
    await expect(saveGuildSettings(db, actorFor("300000000000000001", ["officer"]), after, await input())).rejects.toThrow(/Only Guild Leaders/);
  });

  it("stops a Guild Admin from removing themselves", async () => {
    const db = platformTestDb();
    const guild = (await getGuildById(db, 1))!;
    const admin = actorFor(ADMIN, []);
    await expect(saveGuildSettings(db, admin, guild, await input({ guildAdmins: [] }))).rejects.toThrow(/can't remove yourself/);
    await saveGuildSettings(db, admin, guild, await input({ guildAdmins: [ADMIN, "900000000000000003"] }));
    expect((await getGuildById(db, 1))!.settings.guildAdmins).toContain("900000000000000003");
    await expect(saveGuildSettings(db, admin, guild, await input({ timezone: "Mars/Olympus" }))).rejects.toThrow(/time zone/);
  });

  it("keeps config.yml from overwriting settings saved on the web", async () => {
    const db = platformTestDb();
    expect(await syncLegacyConfig(db, config)).toBe(false);
    expect((await getGuildById(db, 1))!.settings.roles.officer).not.toBe("From YAML");
  });

  it("parses ID lists and feature switches", () => {
    expect(parseIdList("900000000000000001, 900000000000000001\n900000000000000004")).toEqual(["900000000000000001", "900000000000000004"]);
    expect(() => parseIdList("Dustin")).toThrow(/Not a Discord user ID/);
    const admin = actorFor(ADMIN, []).access;
    const officer = actorFor("300000000000000001", ["officer"]).access;
    expect(featureEnabled({ features: { events: "admins" } }, "events", admin)).toBe(true);
    expect(featureEnabled({ features: { events: "admins" } }, "events", officer)).toBe(false);
    expect(featureEnabled({ features: { events: "officers" } }, "events", officer)).toBe(true);
    expect(featureEnabled({ features: { events: "officers" } }, "events", admin)).toBe(true);
    expect(featureEnabled({ features: { events: "officers" } }, "events", actorFor("300000000000000009", ["member"]).access)).toBe(false);
    expect(featureInTesting({ features: { events: "officers" } }, "events")).toBe(true);
    expect(featureInTesting({ features: { events: "everyone" } }, "events")).toBe(false);
    expect(featureEnabled({ features: { events: "everyone" } }, "events", officer)).toBe(true);
    expect(featureEnabled({ features: { events: "off" } }, "events", admin)).toBe(false);
  });

  it("stores the Google OAuth client encrypted and keeps the secret when left blank", async () => {
    const db = platformTestDb();
    expect(await googleCredentials(db, config)).toBeNull();
    const admin = actorFor(ADMIN, []);
    await expect(saveGoogleCredentials(db, admin, 1, config, "nope", "secret")).rejects.toThrow(/client ID/);
    await saveGoogleCredentials(db, admin, 1, config, "123-abc.apps.googleusercontent.com", "s3cret");
    await saveGoogleCredentials(db, admin, 1, config, "456-abc.apps.googleusercontent.com", "");
    expect(await googleCredentials(db, config)).toEqual({ clientId: "456-abc.apps.googleusercontent.com", clientSecret: "s3cret", source: "web" });
  });
});
