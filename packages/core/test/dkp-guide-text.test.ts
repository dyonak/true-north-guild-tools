import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { auditLog, type Db } from "@tn/db";
import { guildSettingsSchema } from "@tn/config";
import { dkpGuideText, fillGuideText, guidePlaceholders, GUIDE_BLOCKS, parseGuideInline, parseGuideText, safeGuideHref, saveGuideBlock } from "../src/index";
import { actorFor, guildDb, setupDb, teardownDb, testSettings } from "./helpers";

const guild = { name: "True North", settings: guildSettingsSchema.parse({ ...testSettings, features: { dkp: "officers" } }) };
const leader = actorFor("900000000000000001", ["member"], "Lead");
const admin = actorFor("900000000000000002", ["member"], "Ada");
const officer = actorFor("300000000000000001", ["officer"], "Olive");

let db: Db;
beforeEach(async () => {
  db = await setupDb();
});
afterAll(teardownDb);

describe("DKP guide wording", () => {
  it("starts from the built-in text and fills in current settings", async () => {
    const t = await dkpGuideText(db);
    expect(t["synopsis-pooled"].edited).toBe(false);
    const fills = guidePlaceholders(guild);
    expect(fillGuideText(t["synopsis-pooled"].text, fills)).toBe("True North uses an open bid, pooled DKP system where your DKP is earned and spent by you, not your individual characters.");
    expect(fillGuideText("{archiveDays} {nope} {constructor}", fills)).toBe("14 days {nope} {constructor}");
    // Every placeholder the built-in text uses exists.
    for (const b of Object.values(GUIDE_BLOCKS)) expect(fillGuideText(b.text, fills)).not.toMatch(/\{\w+\}/);
  });

  it("lets Guild Leaders and Guild Admins edit, and nobody else", async () => {
    const next = { title: "Attendance", text: "Be there." };
    await expect(saveGuideBlock(db, officer, guild, "attendance", next)).rejects.toThrow(/Guild Leaders and Guild Admins/);
    await expect(saveGuideBlock(db, leader, { ...guild, settings: testSettings }, "attendance", next)).rejects.toThrow(/Guild Leaders/); // DKP off
    await saveGuideBlock(db, leader, guild, "attendance", next);
    expect((await dkpGuideText(db)).attendance).toEqual({ id: "attendance", ...next, edited: true });
    expect((await dkpGuideText(await guildDb(2))).attendance.edited).toBe(false); // other guilds keep theirs
    await saveGuideBlock(db, admin, guild, "attendance", null);
    expect((await dkpGuideText(db)).attendance).toEqual({ id: "attendance", ...GUIDE_BLOCKS.attendance, edited: false });
    expect((await db.select().from(auditLog)).filter((a) => a.action.startsWith("dkp_guide.")).map((a) => [a.type, a.action])).toEqual([
      ["dkp", "dkp_guide.edited"],
      ["dkp", "dkp_guide.reset"],
    ]);
  });

  it("refuses to overwrite someone else's edit, bad input and unknown parts", async () => {
    const base = GUIDE_BLOCKS.bonuses;
    await saveGuideBlock(db, leader, guild, "bonuses", { ...base, text: "First" }, base);
    await expect(saveGuideBlock(db, admin, guild, "bonuses", { ...base, text: "Second" }, base)).rejects.toThrow(/Someone else changed/);
    expect((await dkpGuideText(db)).bonuses.text).toBe("First");
    // Browsers send line breaks as \r\n; that isn't a change.
    const lists = GUIDE_BLOCKS.attendance;
    expect(await saveGuideBlock(db, admin, guild, "attendance", { ...lists, text: lists.text.replace(/\n/g, "\r\n") }, { ...lists, text: lists.text.replace(/\n/g, "\r\n") })).toEqual({ changed: false });
    await expect(saveGuideBlock(db, admin, guild, "bonuses", { title: " ", text: "x" })).rejects.toThrow(/heading/);
    await expect(saveGuideBlock(db, admin, guild, "bonuses", { title: "x", text: "x".repeat(6001) })).rejects.toThrow(/at most 6000/);
    await expect(saveGuideBlock(db, admin, guild, "constructor", { title: "x", text: "x" })).rejects.toThrow(/no longer exists/);
  });
});

describe("guide markdown", () => {
  it("reads paragraphs, lists, headings and tables", () => {
    expect(parseGuideText("One\ntwo\n\n- a\n  more\n- b\n\n1. x\n\n2. y\n\nAfter\n### H\n| A | B |\n| --- | --- |\n| 1 | `[x]` |").map((n) => n.t)).toEqual(["p", "ul", "ol", "p", "h", "table"]);
    const [ul] = parseGuideText("- a\n  more\n- b");
    expect(ul).toEqual({ t: "ul", items: [[{ t: "text", text: "a more" }], [{ t: "text", text: "b" }]] });
    expect(parseGuideText("| A |\n| --- |\n| 1 |")[0]).toMatchObject({ head: [[{ text: "A" }]], rows: [[[{ text: "1" }]]] });
  });

  it("reads inline styles, and only makes safe links", () => {
    expect(parseGuideInline("a **b `c`** [d](/dkp)")).toEqual([
      { t: "text", text: "a " },
      { t: "strong", children: [{ t: "text", text: "b " }, { t: "code", text: "c" }] },
      { t: "text", text: " " },
      { t: "link", href: "/dkp", children: [{ t: "text", text: "d" }] },
    ]);
    expect(parseGuideInline("[x](javascript:alert)")).toEqual([{ t: "text", text: "[x](javascript:alert)" }]);
    expect(["https://a.b/c", "/roster", "#values"].every(safeGuideHref)).toBe(true);
    expect(["javascript:x", "//evil.com", "/\\evil.com", "data:x"].some(safeGuideHref)).toBe(false);
  });
});
