import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, createLoginTicket, guildDomains, normalizeHost, publicHost, readLoginTicket, resolveHost, syncLegacyConfig, getGuildById, useLoginTicket, type Db } from "@tn/db";
import type { AppConfig } from "@tn/config";
import { setupDb, teardownDb, TEST_DB_URL } from "./helpers";

let db: Db;
let client: { end: (o?: object) => Promise<void> };
beforeAll(async () => {
  await setupDb();
  ({ db, client } = createDb(TEST_DB_URL, 1));
  await db.delete(guildDomains);
  await db.insert(guildDomains).values([
    { domain: "truenorth.page", guildId: 1, verified: true },
    { domain: "pending.example", guildId: 2, verified: false },
  ]);
});
afterAll(async () => {
  await client.end({ timeout: 5 });
  await teardownDb();
});

const multi = { baseDomain: "dkphall.com", superAdmins: [], homeGuildId: 1 };
const single = { superAdmins: [], homeGuildId: 1 };

describe("which guild a web address serves", () => {
  it("normalizes hosts", () => {
    expect(normalizeHost("TrueNorth.Page:443")).toBe("truenorth.page");
    expect(normalizeHost("dkphall.com.")).toBe("dkphall.com");
  });

  it("serves the home guild on every address without a base domain", async () => {
    for (const host of ["truenorth.page", "localhost:3000", "anything.example"]) {
      const t = await resolveHost(db, host, single);
      expect(t.kind === "guild" && t.guild.id).toBe(1);
    }
  });

  it("routes the base domain, subdomains, and verified custom domains", async () => {
    expect((await resolveHost(db, "dkphall.com", multi)).kind).toBe("platform");
    expect((await resolveHost(db, "www.dkphall.com", multi)).kind).toBe("platform");
    const sub = await resolveHost(db, "other.dkphall.com", multi);
    expect(sub.kind === "guild" && sub.guild.name).toBe("Other Guild");
    const custom = await resolveHost(db, "truenorth.page", multi);
    expect(custom.kind === "guild" && custom.guild.id).toBe(1);
    expect(custom.kind === "guild" && custom.canonicalHost).toBeFalsy();
    // The www./bare twin of a registered domain serves the guild and names the registered host.
    const twin = await resolveHost(db, "www.truenorth.page", multi);
    expect(twin.kind === "guild" && twin.guild.id).toBe(1);
    expect(twin.kind === "guild" && twin.canonicalHost).toBe("truenorth.page");
    expect((await resolveHost(db, "www.pending.example", multi)).kind).toBe("unknown");
    expect((await resolveHost(db, "pending.example", multi)).kind).toBe("unknown");
    expect((await resolveHost(db, "nope.dkphall.com", multi)).kind).toBe("unknown");
    expect((await resolveHost(db, "a.b.dkphall.com", multi)).kind).toBe("unknown");
  });

  it("copies config.yml's guild settings to the home guild", async () => {
    const config = {
      timezone: "America/New_York",
      platform: single,
      web: { url: "https://truenorth.page", authSecret: "x".repeat(32) },
      discord: {
        token: "t",
        clientId: "c",
        clientSecret: "s",
        guildId: "123456789012345678",
        roles: { applicant: "Applicant", member: "Member", recruiter: "Recruiter", officer: "Officers" },
        guildLeaders: ["900000000000000009"],
        guildAdmins: [],
        channels: { audit: "111111111111111111" },
      },
    } as unknown as AppConfig;
    expect(await syncLegacyConfig(db, config)).toBe(true);
    const g = (await getGuildById(db, 1))!;
    expect(g.discordGuildId).toBe("123456789012345678");
    expect(g.timezone).toBe("America/New_York");
    expect(g.settings.roles.officer).toBe("Officers");
    expect(g.settings.guildLeaders).toEqual(["900000000000000009"]);
    expect(g.settings.channels.audit).toBe("111111111111111111");
    // Without discord.guildId nothing is copied.
    expect(await syncLegacyConfig(db, { ...config, discord: { ...config.discord, guildId: undefined } } as AppConfig)).toBe(false);
  });
});

describe("login tickets", () => {
  const secret = "s".repeat(40);
  const base = { discordId: "300000000000000001", name: "Alice", image: null, guildId: 1, host: "truenorth.page" };

  it("accepts a fresh ticket once, for its own address only", async () => {
    const token = createLoginTicket(base, secret);
    expect(readLoginTicket(token, secret, "other.dkphall.com")).toBeNull();
    expect(readLoginTicket(token, "x".repeat(40), "truenorth.page")).toBeNull();
    const t = readLoginTicket(token, secret, "truenorth.page")!;
    expect(t.guildId).toBe(1);
    expect(await useLoginTicket(db, t)).toBe(true);
    expect(await useLoginTicket(db, t)).toBe(false);
  });

  it("rejects expired and tampered tickets", () => {
    const old = createLoginTicket(base, secret, Date.now() - 120_000);
    expect(readLoginTicket(old, secret, "truenorth.page")).toBeNull();
    const [body, mac] = createLoginTicket(base, secret).split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), guildId: 2 })).toString("base64url");
    expect(readLoginTicket(`${forged}.${mac}`, secret, "truenorth.page")).toBeNull();
  });
});

describe("public host", () => {
  const from = (h: Record<string, string>) => publicHost((n) => h[n]);
  it("uses the Host header, but not Next's internal localhost call after a redirect", () => {
    expect(from({ host: "www.truenorth.page" })).toBe("www.truenorth.page");
    expect(from({ host: "localhost:3000", "x-forwarded-host": "fuse.dkphall.com" })).toBe("fuse.dkphall.com");
    expect(from({ host: "localhost:3000", origin: "https://www.truenorth.page" })).toBe("www.truenorth.page");
    expect(from({ host: "localhost:3000", referer: "https://www.truenorth.page/schedule/new" })).toBe("www.truenorth.page");
    expect(from({ host: "127.0.0.1:3456", origin: "http://localhost:3000" })).toBe("127.0.0.1:3456");
    // A real Host is never overridden by Origin.
    expect(from({ host: "www.truenorth.page", origin: "https://evil.example.com" })).toBe("www.truenorth.page");
  });
});
