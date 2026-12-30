import { channelName, channelStatusMark, createEvent, liveChannelName, setEventDiscord, type Actor } from "@tn/core";
import { guildSettingsSchema } from "@tn/config";
import { events, members, type Db } from "@tn/db";
import { ChannelType } from "discord.js";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { actorFor, setupDb, teardownDb, testSettings } from "../../../packages/core/test/helpers";
import type { BotContext } from "../src/context";
import { EventRunner } from "../src/events";

const OFFICER = "300000000000000001";
const TZ = "America/New_York";
const CATEGORY = "600000000000000001";
const settings = guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone" } });
const DAY = 86_400_000;

let db: Db;
let officer: Actor;
let renames: [string, string][];
let sorts: { channel: string; position: number }[][];
let cache: Map<string, { id: string; type: ChannelType; name: string; parentId: string; rawPosition: number }>;

function fakeChannel(id: string, name: string, rawPosition: number) {
  const ch = {
    id,
    type: ChannelType.GuildText as const,
    name,
    parentId: CATEGORY,
    rawPosition,
    send: async () => ({ id: "700000000000000999", pinned: true }),
    messages: { edit: async () => ({}), delete: async () => {} },
    setName: async (n: string) => {
      renames.push([id, n]);
      ch.name = n;
    },
  };
  cache.set(id, ch);
  return ch;
}

function runner() {
  const ctx = {
    guild: { slug: "test", settings, timezone: TZ },
    serverId: "1",
    roleMap: new Map(),
    run: <T>(fn: (d: Db) => Promise<T>) => fn(db),
    discordGuild: async () => ({
      channels: {
        cache,
        fetch: async (id: string) => cache.get(id) ?? null,
        setPositions: async (moves: { channel: string; position: number }[]) => {
          sorts.push(moves);
          for (const m of moves) cache.get(m.channel)!.rawPosition = m.position;
        },
      },
    }),
  };
  return new EventRunner(ctx as unknown as BotContext);
}

async function eventWithChannel(title: string, startAt: Date, channelId: string, position: number) {
  const ev = await createEvent(db, officer, { settings, timezone: TZ }, { typeId: null, title, description: null, voiceChannelId: null, roleSlots: [], signupCap: null, groupOverrides: {}, startAt });
  await setEventDiscord(db, ev.id, { channelId, panelMessageId: "700000000000000002", threadId: "700000000000000003" });
  await db.update(events).set({ discordEventId: "", panelDirtyAt: null }).where(eq(events.id, ev.id));
  fakeChannel(channelId, channelName(ev, TZ), position);
  return ev;
}

beforeEach(async () => {
  db = await setupDb();
  officer = actorFor(OFFICER, ["officer"], "Olive");
  await db.insert(members).values({ discordId: OFFICER, displayName: "Olive", username: "olive", roles: ["officer"] });
  renames = [];
  sorts = [];
  cache = new Map();
});
afterEach(() => vi.restoreAllMocks());
afterAll(teardownDb);

describe("event channels in date order", () => {
  it("sorts the category soonest first, once, and renames a channel when its date changes", async () => {
    // Created in this order, so Discord has the later raid on top.
    const later = await eventWithChannel("Later Raid", new Date(Date.now() + 9 * DAY), "700000000000000010", 4);
    await eventWithChannel("Sooner Raid", new Date(Date.now() + 3 * DAY), "700000000000000011", 5);
    const r = runner();
    await r.tick();
    expect(sorts).toEqual([
      [
        { channel: "700000000000000011", position: 4 },
        { channel: "700000000000000010", position: 5 },
      ],
    ]);
    expect(renames).toEqual([]);
    // In order now: nothing more is asked of Discord.
    await r.tick();
    expect(sorts).toHaveLength(1);

    // The later raid moves to tomorrow: its channel takes the new date and goes to the top.
    const moved = new Date(Date.now() + DAY);
    await db.update(events).set({ startAt: moved }).where(eq(events.id, later.id));
    await r.tick();
    expect(renames).toEqual([["700000000000000010", channelName({ title: "Later Raid", startAt: moved }, TZ)]]);
    expect(sorts).toHaveLength(2);
    expect(cache.get("700000000000000010")!.rawPosition).toBe(4);
    await r.tick();
    expect(renames).toHaveLength(1);
    expect(sorts).toHaveLength(2);
  });

  it("marks a running raid's channel 🟢, a paused one 🟡, and clears the mark when it's stopped, within Discord's two renames per ten minutes", async () => {
    const ev = await eventWithChannel("Sunday Raid", new Date(Date.now() + 3 * DAY), "700000000000000010", 4);
    const plain = channelName(ev, TZ);
    const id = "700000000000000010";
    const r = runner() as unknown as { tidyChannels(): Promise<void> };
    const t0 = Date.now();
    const clock = vi.spyOn(Date, "now");
    const at = (min: number) => clock.mockReturnValue(t0 + min * 60_000);
    const set = (v: Partial<typeof events.$inferInsert>) => db.update(events).set(v).where(eq(events.id, ev.id));

    // Not started: no mark.
    await r.tidyChannels();
    expect(renames).toEqual([]);

    // Started, then paused a minute later: both renames go through.
    await set({ status: "live" });
    await r.tidyChannels();
    at(1);
    await set({ checksPausedAt: new Date() });
    await r.tidyChannels();
    expect(renames).toEqual([
      [id, `🟢${plain}`],
      [id, `🟡${plain}`],
    ]);

    // Resumed two minutes in: Discord wouldn't take a third rename yet, so the bot doesn't ask.
    at(2);
    await set({ checksPausedAt: null });
    await r.tidyChannels();
    at(9);
    await r.tidyChannels();
    expect(renames).toHaveLength(2);

    // Stopped while waiting: once the ten minutes are up the channel goes straight to no mark.
    await set({ endedAt: new Date() });
    at(11);
    await r.tidyChannels();
    await r.tidyChannels();
    expect(renames.slice(2)).toEqual([[id, plain]]);
  });

  it("gives no mark to events that aren't running raids", () => {
    const live = { status: "live" as const, endedAt: null, checksPausedAt: null };
    expect(channelStatusMark(live)).toBe("🟢");
    expect(channelStatusMark({ ...live, checksPausedAt: new Date() })).toBe("🟡");
    expect(channelStatusMark({ ...live, endedAt: new Date(), checksPausedAt: new Date() })).toBe("");
    expect(channelStatusMark({ ...live, awardsDkp: false })).toBe("");
    for (const status of ["scheduled", "closed", "archived", "cancelled"] as const) expect(channelStatusMark({ ...live, status })).toBe("");
    expect(liveChannelName({ ...live, title: "Sunday Raid", startAt: new Date("2026-12-20T20:00:00Z") }, "UTC")).toBe("🟢dec-20-sunday-raid");
  });
});
