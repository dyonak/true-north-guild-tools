import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { desc } from "drizzle-orm";
import { deflateSync } from "node:zlib";
import { auditLog, getGuildById, type Db } from "@tn/db";
import { getGuildLogo, LOGO_MAX_HEIGHT, MAX_LOGO_BYTES, pngSize, removeGuildLogo, saveGuildLogo, saveGuildSettings } from "../src/index";
import { actorFor, guildDb, platformTestDb, setupDb, teardownDb } from "./helpers";

let db: Db;
beforeEach(async () => {
  db = await setupDb();
});
afterAll(teardownDb);

/** A PNG header for the given size, followed by filler (only the header is read). */
function png(width: number, height: number, extra = 0): Uint8Array {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8);
  head.write("IHDR", 12, "latin1");
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return new Uint8Array(Buffer.concat([head, deflateSync(Buffer.alloc(64)), Buffer.alloc(extra)]));
}

const leader = actorFor("900000000000000001", []);
const guild = async () => (await getGuildById(platformTestDb(), 1))!;

describe("guild logo", () => {
  it("reads a PNG's size and rejects other bytes", () => {
    expect(pngSize(png(600, 172))).toEqual({ width: 600, height: 172 });
    expect(pngSize(new Uint8Array(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")))).toBeNull();
    expect(pngSize(new Uint8Array(4))).toBeNull();
  });

  it("stores the logo, notes its size in settings, and writes the audit log", async () => {
    const pdb = platformTestDb();
    expect((await guild()).settings.branding.logo).toBeUndefined();
    const bytes = png(600, 172);
    const first = await saveGuildLogo(pdb, leader, await guild(), bytes);
    expect(first.logo).toMatchObject({ width: 600, height: 172 });
    expect((await guild()).settings.branding.logo).toEqual(first.logo);
    const stored = await getGuildLogo(pdb, 1);
    expect(stored?.contentType).toBe("image/png");
    expect(new Uint8Array(stored!.bytes)).toEqual(bytes);
    // The guild's own connection can read it; another guild has none.
    expect(await getGuildLogo(db, 1)).not.toBeNull();
    expect(await getGuildLogo(await guildDb(2), 1)).toBeNull();
    expect(await getGuildLogo(pdb, 2)).toBeNull();

    // A second upload replaces the first and gets a new version.
    const second = await saveGuildLogo(pdb, leader, await guild(), png(300, 80));
    expect(second.logo.version).not.toBe(first.logo.version);
    expect((await guild()).settings.branding.logo).toMatchObject({ width: 300, height: 80 });
    const log = await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(2);
    expect(log.map((l) => [l.type, l.action, l.summary])).toEqual([
      ["admin", "guild_logo.changed", "Tester replaced the site logo (300 × 80)"],
      ["admin", "guild_logo.changed", "Tester set the site logo (600 × 172)"],
    ]);
  });

  it("survives a Settings save made from a page loaded before the upload", async () => {
    const pdb = platformTestDb();
    const stale = await guild();
    const { logo } = await saveGuildLogo(pdb, leader, stale, png(600, 172));
    const s = stale.settings;
    await saveGuildSettings(pdb, leader, stale, { timezone: stale.timezone, roles: s.roles, channels: s.channels, features: s.features, events: s.events, guildLeaders: s.guildLeaders, guildAdmins: s.guildAdmins });
    expect((await guild()).settings.branding.logo).toEqual(logo);
  });

  it("goes back to the name when removed", async () => {
    const pdb = platformTestDb();
    await saveGuildLogo(pdb, leader, await guild(), png(600, 172));
    await removeGuildLogo(pdb, leader, await guild());
    expect((await guild()).settings.branding.logo).toBeUndefined();
    expect(await getGuildLogo(pdb, 1)).toBeNull();
    const [last] = await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1);
    expect(last).toMatchObject({ type: "admin", action: "guild_logo.removed" });
  });

  it("is for Guild Leaders and Guild Admins, and only takes small PNGs", async () => {
    const pdb = platformTestDb();
    const g = await guild();
    await expect(saveGuildLogo(pdb, actorFor("300000000000000001", ["officer"]), g, png(600, 172))).rejects.toThrow(/Only Guild Leaders/);
    await expect(removeGuildLogo(pdb, actorFor("300000000000000001", ["officer"]), g)).rejects.toThrow(/Only Guild Leaders/);
    await expect(saveGuildLogo(pdb, leader, g, new Uint8Array(Buffer.from("GIF89a-not-a-png-at-all-really")))).rejects.toThrow(/couldn't be read/);
    await expect(saveGuildLogo(pdb, leader, g, png(600, LOGO_MAX_HEIGHT + 1))).rejects.toThrow(/at most/);
    await expect(saveGuildLogo(pdb, leader, g, png(600, 172, MAX_LOGO_BYTES))).rejects.toThrow(/too large/);
    expect(await getGuildLogo(pdb, 1)).toBeNull();
  });
});
