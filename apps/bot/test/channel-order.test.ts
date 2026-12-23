import { channelName, createEvent, setEventDiscord, type Actor } from "@tn/core";
import { guildSettingsSchema } from "@tn/config";
import { events, members, type Db } from "@tn/db";
import { ChannelType } from "discord.js";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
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
});
