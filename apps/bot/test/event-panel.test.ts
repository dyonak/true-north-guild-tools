import { describe, expect, it } from "vitest";
import type { EventView } from "@tn/core";
import type { BotContext } from "../src/context";
import { channelName, channelOrderMoves } from "@tn/core";
import { closeWarningText, closeWarningUsers, isPanelOf, levelNote, messageNonce, renderPanel } from "../src/events";
import { auditNonce } from "../src/audit-feed";
import { ButtonStyle } from "discord.js";
import { itemHelp } from "../src/event-items";

const start = new Date("2026-12-21T02:00:00Z"); // Sun Dec 20, 8 PM Chicago

function view(over: Partial<EventView["event"]> = {}): EventView {
  return {
    event: {
      id: 7, title: "Sunday Raid", startAt: start, status: "scheduled", description: null, voiceChannelId: null,
      signupCap: null, seriesId: null, threadId: "123456789012345678", endedAt: null, checksPausedAt: null, checksPausedMs: 0, deletedChecks: [], ...over,
    } as EventView["event"],
    groups: [
      { id: 1, name: "Tank", sortOrder: 0, isDefault: false, active: true },
      { id: 2, name: "DPS", sortOrder: 3, isDefault: true, active: true },
    ] as EventView["groups"],
    slots: [{ groupId: 1, required: 2, allowed: 3 }],
    signups: [
      { memberId: "111111111111111111", status: "going", waitlisted: false, groupId: 1, characterName: "Brakk", className: "Paladin" },
      { memberId: "222222222222222222", status: "going", waitlisted: true, groupId: 2, characterName: "Zil", className: "Wizard" },
      { memberId: "333333333333333333", status: "tentative", waitlisted: false, groupId: 2, characterName: "Mira", className: "Rogue" },
    ] as EventView["signups"],
    ticks: [],
    seriesActive: false,
    typeName: null,
    loot: [],
  };
}

const ctx = { guild: { timezone: "America/Chicago", settings: { channels: { raidVoice: null }, events: { archiveDays: 14 } } } } as unknown as BotContext;

const buttonLabels = (panel: ReturnType<typeof renderPanel>) => panel.components.flatMap((row) => row.toJSON().components.map((b) => (b as { label?: string }).label));

describe("event channel order", () => {
  const day = (n: number) => new Date(Date.UTC(2026, 11, n));
  it("puts the soonest event at the top, leaving other channels where they are", () => {
    // Created in this order: next week's raid, the archive channel (position 6, not ours), then tonight's pop.
    const moves = channelOrderMoves([
      { id: "100", position: 5, startAt: day(30), eventId: 1 },
      { id: "300", position: 7, startAt: day(23), eventId: 3 },
      { id: "200", position: 8, startAt: day(25), eventId: 2 },
    ]);
    expect(moves).toEqual([
      { id: "300", position: 5 },
      { id: "200", position: 7 },
      { id: "100", position: 8 },
    ]);
  });
  it("asks for nothing when already in date order", () => {
    expect(channelOrderMoves([{ id: "1", position: 2, startAt: day(1), eventId: 1 }, { id: "2", position: 4, startAt: day(2), eventId: 2 }])).toEqual([]);
    // Same position: Discord shows the older channel first.
    expect(channelOrderMoves([{ id: "1", position: 3, startAt: day(1), eventId: 1 }, { id: "2", position: 3, startAt: day(2), eventId: 2 }])).toEqual([]);
    expect(channelOrderMoves([])).toEqual([]);
  });
  it("spreads out channels that share a position, and moves only what must move", () => {
    expect(channelOrderMoves([{ id: "1", position: 3, startAt: day(9), eventId: 1 }, { id: "2", position: 3, startAt: day(2), eventId: 2 }])).toEqual([{ id: "1", position: 4 }]);
    const moves = channelOrderMoves([
      { id: "1", position: 1, startAt: day(1), eventId: 1 },
      { id: "2", position: 2, startAt: day(9), eventId: 2 },
      { id: "3", position: 3, startAt: day(5), eventId: 3 },
    ]);
    expect(moves).toEqual([{ id: "3", position: 2 }, { id: "2", position: 3 }]);
  });
});

describe("event channel and panel", () => {
  it("names the channel by the guild's local date", () => {
    expect(channelName({ title: "Sunday Raid!", startAt: start }, "America/Chicago")).toBe("dec-20-sunday-raid");
    expect(channelName({ title: "!!!", startAt: start }, "UTC")).toBe("dec-21-event");
  });

  it("shows roles, waitlist and tentative, with signup buttons until the start", () => {
    const panel = renderPanel(view(), ctx, new Date(start.getTime() - 60_000));
    const fields = panel.embeds[0]!.toJSON().fields!;
    const names = fields.map((f) => f.name);
    expect(names).toContain("Tank 1/3 · need 1");
    expect(names).toContain("Waitlist 1");
    expect(names).toContain("Tentative 1");
    expect(names).toContain("Discussion");
    expect(buttonLabels(panel)).toEqual(["Going", "Tentative", "Can't make it", "My attendance"]);
  });

  it("drops the signup buttons once the event begins, keeping My attendance", () => {
    expect(buttonLabels(renderPanel(view({ status: "closed" }), ctx, start))).toEqual(["My attendance"]);
    // The start time has come but the bot hasn't marked it live yet.
    expect(buttonLabels(renderPanel(view(), ctx, start))).toEqual(["My attendance"]);
  });

  it("gives an event that doesn't award DKP signup buttons only, and nothing once it starts", () => {
    const before = renderPanel(view({ awardsDkp: false }), ctx, new Date(start.getTime() - 60_000));
    expect(buttonLabels(before)).toEqual(["Going", "Tentative", "Can't make it"]);
    expect(before.embeds[0]!.toJSON().description).not.toContain("🔊");
    expect(renderPanel(view({ awardsDkp: false, minLevel: 20, maxLevel: 30 }), ctx, new Date(start.getTime() - 60_000)).embeds[0]!.toJSON().description).toContain("⭐ Level 20 to 30");
    expect(renderPanel(view({ minLevel: 50 }), ctx, new Date(start.getTime() - 60_000)).embeds[0]!.toJSON().description).toContain("⭐ Level 50+");
    const running = renderPanel(view({ awardsDkp: false, status: "live" }), ctx, new Date(start.getTime() + 60_000));
    expect(buttonLabels(running)).toEqual([]);
    expect(running.embeds[0]!.toJSON().description).not.toContain("/event item add");
  });

  it("shows the raid controls while it runs", () => {
    const at = (min: number) => new Date(start.getTime() + min * 60_000);
    const panel = (over: Partial<EventView["event"]>, min: number) => renderPanel({ ...view({ status: "live", ...over }), ticks: [{ idx: 0, kind: "tick", label: "On time", attendees: [] }] as unknown as EventView["ticks"] }, ctx, at(min));
    expect(buttonLabels(panel({}, 5))).toEqual(["Pause Event", "Stop Hourly Raid", "Add Kill", "Add No-Kill", "Add Item", "Delete Item", "My attendance"]);
    expect(buttonLabels(panel({ batphone: true }, 5))).toContain("Stop Raid");
    // A single award raid: Kill and No Kill only, no Pause or Stop, and they stay once it's marked or closed.
    expect(buttonLabels(panel({ batphone: true, singleAward: true }, 5))).toEqual(["Kill", "No Kill", "Add Item", "Delete Item", "My attendance"]);
    expect(buttonLabels(panel({ singleAward: true, outcome: "kill", endedAt: at(30), status: "closed" }, 40))).toEqual(["✓ Kill", "No Kill", "My attendance"]);
    const paused = panel({ checksPausedAt: at(21) }, 73);
    expect(buttonLabels(paused)).toEqual(["Resume Raid", "Stop Hourly Raid", "Add Kill", "Add No-Kill", "Add Item", "Delete Item", "My attendance"]);
    expect(paused.embeds[0]!.toJSON().description).toContain("Hour 1 attendance is taken 39 minutes after the raid resumes");
    expect(buttonLabels(panel({ endedAt: at(30) }, 40))).toEqual(["Add Kill", "Add No-Kill", "Add Item", "Delete Item", "My attendance"]);
  });

  it("has a green Add Item and a red Delete Item above My attendance on every live raid", () => {
    const live = (over: Partial<EventView["event"]>, loot: EventView["loot"] = []) => renderPanel({ ...view({ status: "live", ...over }), loot }, ctx, new Date(start.getTime() + 5 * 60_000));
    for (const over of [{}, { batphone: true }, { singleAward: true }]) {
      const rows = live(over).components.map((r) => r.toJSON().components as { label: string; style: number; disabled?: boolean }[]);
      expect(rows.at(-1)!.map((b) => b.label)).toEqual(["My attendance"]);
      expect(rows.at(-2)!.map((b) => [b.label, b.style])).toEqual([["Add Item", ButtonStyle.Success], ["Delete Item", ButtonStyle.Danger]]);
      // Nothing to delete yet.
      expect(rows.at(-2)![1]!.disabled).toBe(true);
    }
    const withLoot = live({}, [{ id: 1, name: "Mirage", url: null, itemId: null, characterName: "Brakk", memberId: "111111111111111111", addedBy: null, createdAt: start }]);
    expect((withLoot.components.at(-2)!.toJSON().components[1] as { disabled?: boolean }).disabled).toBeFalsy();
    // Not before the raid starts, once items are locked, or on an event that awards no DKP.
    expect(buttonLabels(renderPanel(view(), ctx, new Date(start.getTime() - 60_000)))).not.toContain("Add Item");
    expect(buttonLabels(live({ status: "closed" }))).not.toContain("Add Item");
    expect(buttonLabels(live({ awardsDkp: false }))).not.toContain("Add Item");
  });

  it("answers the item buttons with how to type the command and a link to the thread", () => {
    const ev = { threadId: "123456789012345678", channelId: "223456789012345678" };
    const o = { serverId: "323456789012345678", withCost: true, costRequired: true };
    const add = itemHelp("add", ev, o);
    expect(add.content).toContain("open this raid's thread <#123456789012345678> and type `/event item add`");
    expect(add.content).toContain("`character`: the character who won it");
    expect(add.content).toContain("`cost`: the winning bid in DKP, at least 1.");
    expect(add.components[0]!.toJSON().components).toMatchObject([{ label: "Open Thread", style: ButtonStyle.Link, url: "https://discord.com/channels/323456789012345678/123456789012345678" }]);
    // DKP not on for this person: no word about cost.
    expect(itemHelp("add", ev, { ...o, withCost: false, costRequired: false }).content).not.toMatch(/cost|DKP/);
    expect(itemHelp("add", ev, { ...o, costRequired: false }).content).toContain("Leave it out if no DKP was spent");
    const del = itemHelp("delete", ev, o);
    expect(del.content).toContain("type `/event item delete`");
    expect(del.content).toContain("goes back to the winner");
    // No thread: the channel is named instead.
    const bare = itemHelp("add", { threadId: null, channelId: "223456789012345678" }, o);
    expect(bare.content).toContain("<#223456789012345678>");
    expect(bare.components[0]!.toJSON().components).toMatchObject([{ label: "Open Channel", url: "https://discord.com/channels/323456789012345678/223456789012345678" }]);
    expect(itemHelp("add", { threadId: null, channelId: null }, o).components).toEqual([]);
  });

  it("recognises its own panel before and after the start", () => {
    for (const now of [new Date(start.getTime() - 60_000), start]) {
      const rows = renderPanel(view(), ctx, now).components.map((c) => c.toJSON());
      expect(isPanelOf(rows, 7)).toBe(true);
      expect(isPanelOf(rows, 77)).toBe(false);
    }
  });
});

describe("message nonces", () => {
  it("fit Discord's 25 characters and are stable for the same message", () => {
    const n = messageNonce("p", 123456, "1452013459836928061");
    expect(n.length).toBeLessThanOrEqual(25);
    expect(n).toBe(messageNonce("p", 123456, "1452013459836928061"));
    expect(n).not.toBe(messageNonce("p", 123456, "1452013459836928062"));
    expect(messageNonce("s", 99999999, 12).length).toBeLessThanOrEqual(25);
    expect(auditNonce([2147483647, 2147483600]).length).toBeLessThanOrEqual(25);
    expect(auditNonce([5, 9])).not.toBe(auditNonce([5, 10]));
  });
});

describe("level note", () => {
  const base = { minLevel: 50, characterLevel: 45, characterName: "Annclr" };
  it("tells under-level signups to check My characters", () => {
    const note = levelNote({ ...base, levelWarning: "low" }, "https://truenorth.page/")!;
    expect(note).toContain("level 50+");
    expect(note).toContain("**Annclr** is level 45");
    expect(note).toContain("https://truenorth.page/characters");
    expect(levelNote({ ...base, characterLevel: null, levelWarning: "missing" }, "https://x.test")).toContain("has no level");
  });
  it("names the range on events with a level range, for characters under or over it", () => {
    const range = { minLevel: 20, maxLevel: 30, characterName: "Annclr" };
    const over = levelNote({ ...range, characterLevel: 45, levelWarning: "high" }, "https://x.test")!;
    expect(over).toContain("levels 20 to 30");
    expect(over).toContain("**Annclr** is level 45");
    expect(levelNote({ ...range, characterLevel: 12, levelWarning: "low" }, "https://x.test")).toContain("is level 12");
  });
  it("says nothing otherwise", () => {
    expect(levelNote({ ...base, levelWarning: null }, "https://x.test")).toBeNull();
  });
});

describe("item card", () => {
  it("shows slot, flags, stats, classes and sources", async () => {
    const { itemEmbed } = await import("../src/commands/item");
    const e = itemEmbed({
      id: 1, name: "Robe of Shifting Sand", wikiUrl: "https://monstersandmemories.wiki/items/robe-of-shifting-sand", imageUrl: null, slot: "Chest",
      flags: ["MAGIC"], stats: [{ label: "AC", value: "12" }, { label: "INT", value: "+5" }], usableClasses: ["Wizard"], dropSources: ["Lord Ga'Duuz"], gameLinkId: null,
      statsFetchedAt: new Date(), statsError: null, createdAt: new Date(), updatedAt: new Date(),
    }, [{ name: "Thrallmaster Zladen", zone: "Fallen Pass" }, { name: "Lord Ga'Duuz", zone: null }]).toJSON();
    expect(e.url).toBeUndefined(); // the name isn't a link; the Links field is
    expect(e.fields!.at(-1)).toEqual({
      name: "Links",
      value:
        "[Miraheze Wiki](https://monstersandmemories.miraheze.org/wiki/Robe_of_Shifting_Sand) · [MnM Wiki](https://monstersandmemories.wiki/items/robe-of-shifting-sand) · [MnM DB](https://mnm-db.com/#/item/robe_of_shifting_sand)",
    });
    expect(e.description).toContain("**Slot:** Chest");
    expect(e.fields!.map((f) => f.name)).toEqual(["AC", "INT", "Usable by", "Drops From:", "Links"]);
    expect(e.fields!.at(-2)!.value).toBe("Thrallmaster Zladen (Fallen Pass)\nLord Ga'Duuz");
    expect(e.footer).toBeUndefined();
  });
  it("shows the game link as a code block when it's known", async () => {
    const { itemEmbed } = await import("../src/commands/item");
    const base = {
      id: 1, name: "Mirage", wikiUrl: null, imageUrl: null, slot: null, flags: [], stats: [], usableClasses: [], dropSources: [],
      statsFetchedAt: null, statsError: null, createdAt: new Date(), updatedAt: new Date(),
    };
    const withLink = itemEmbed({ ...base, gameLinkId: "30a7fe570b46f6ee855ebcd8" }, []).toJSON();
    expect(withLink.fields!.find((f) => f.name === "Game Link")!.value).toBe('```\n<a href="item|30a7fe570b46f6ee855ebcd8">[Mirage]</a>\n```');
    expect(itemEmbed({ ...base, gameLinkId: null }, []).toJSON().fields!.some((f) => f.name === "Game Link")).toBe(false);
  });
  it("counts droppers past the first 15", async () => {
    const { dropsText } = await import("../src/commands/item");
    const drops = Array.from({ length: 20 }, (_, i) => ({ name: `Mob ${i}`, zone: "Zone" }));
    const text = dropsText(drops);
    expect(text.split("\n")).toHaveLength(16);
    expect(text).toContain("…and 5 more");
  });
});

describe("DM commands", () => {
  it("registers /who and /item for DMs with the bot only", async () => {
    const { dmCommandPayload } = await import("../src/commands/index");
    const cmds = dmCommandPayload();
    expect(cmds.map((c) => c.name)).toEqual(["who", "item"]);
    for (const c of cmds) {
      expect(c.contexts).toEqual([1]); // BotDM
      expect(c.integration_types).toEqual([0]); // GuildInstall
    }
  });
});

describe("public option", () => {
  it("/who and /item search answer privately unless public is set", async () => {
    const { whoCommand } = await import("../src/commands/who");
    const { itemCommand } = await import("../src/commands/item");
    const who = whoCommand.toJSON().options!.find((o) => o.name === "public")!;
    expect(who).toMatchObject({ type: 5, required: false });
    const search = (itemCommand.toJSON().options![0] as { options: { name: string; type: number }[] }).options.find((o) => o.name === "public")!;
    expect(search.type).toBe(5);
  });
});

describe("loot lock warning", () => {
  it("pings the event's creator and each item winner once, and no role", () => {
    const users = closeWarningUsers("111111111111111111", ["222222222222222222", "111111111111111111", "222222222222222222"]);
    expect(users).toEqual(["111111111111111111", "222222222222222222"]);
    expect(closeWarningUsers(null, [])).toEqual([]);
    const text = closeWarningText("Sunday Raid", 1800000000, users, true);
    expect(text).toContain("<@111111111111111111> <@222222222222222222> **Sunday Raid** closes <t:1800000000:R>");
    expect(text).not.toContain("<@&");
    expect(text).toContain("only an officer can fix them");
    expect(closeWarningText("Sunday Raid", 1800000000, [], false)).toMatch(/^⏳ \*\*Sunday Raid\*\*/);
  });
});
