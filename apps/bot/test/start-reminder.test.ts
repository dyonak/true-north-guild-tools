import { createEvent, getEvent, listTicks, setEventDiscord, type Actor } from "@tn/core";
import { guildSettingsSchema } from "@tn/config";
import { events, eventSignups, members, type Db } from "@tn/db";
import { ChannelType, DiscordAPIError } from "discord.js";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { actorFor, setupDb, teardownDb, testSettings, TEST_DB_URL } from "../../../packages/core/test/helpers";
import type { BotContext } from "../src/context";
import { EventRunner } from "../src/events";

// The site link is read on the platform connection, which is never used here (no platform domain) but needs a URL to exist.
process.env.DATABASE_URL ??= TEST_DB_URL;

const OFFICER = "300000000000000001";
const TZ = "America/New_York";
const settings = guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone" } });

let db: Db;
let officer: Actor;
/** What is in the fake channel, and what sending or deleting should do. */
let messages: Map<string, string>;
let deleteError: Error | null;
let next = 500;

function runner() {
  const channel = {
    id: "700000000000000001",
    type: ChannelType.GuildText,
    send: async (p: { content: string }) => {
      const id = String(700000000000000000n + BigInt(next++));
      messages.set(id, p.content);
      return { id, pinned: true };
    },
    messages: {
      edit: async () => ({}),
      delete: async (id: string) => {
        if (deleteError) throw deleteError;
        messages.delete(id);
      },
    },
  };
  const ctx = {
    guild: { id: 1, slug: "test", settings, timezone: TZ },
    config: { platform: {}, web: { url: "https://tn.example/" } },
    serverId: "1",
    roleMap: new Map(),
    run: <T>(fn: (d: Db) => Promise<T>) => fn(db),
    discordGuild: async () => ({ channels: { cache: new Map(), fetch: async (id: string) => (id === channel.id ? channel : null) } }),
  };
  return new EventRunner(ctx as unknown as BotContext);
}

const contents = () => [...messages.values()];

/** A raid with one person Going whose reminder has just been posted. */
async function reminded() {
  const ev = await createEvent(db, officer, { settings, timezone: TZ }, {
    typeId: null, title: "Sunday Raid", description: null, voiceChannelId: null, roleSlots: [], signupCap: null, groupOverrides: {}, startAt: new Date(Date.now() + 10 * 60_000),
  });
  await setEventDiscord(db, ev.id, { channelId: "700000000000000001", panelMessageId: "700000000000000002", threadId: "700000000000000003" });
  await db.update(events).set({ discordEventId: "" }).where(eq(events.id, ev.id));
  await db.insert(eventSignups).values({ eventId: ev.id, memberId: OFFICER, status: "going" });
  await runner().tick();
  expect(contents()).toEqual([expect.stringContaining("starts <t:")]);
  return ev.id;
}

const begin = (id: number) => db.update(events).set({ startAt: new Date(Date.now() - 1000) }).where(eq(events.id, id));

beforeEach(async () => {
  db = await setupDb();
  officer = actorFor(OFFICER, ["officer"], "Olive");
  await db.insert(members).values({ discordId: OFFICER, displayName: "Olive", username: "olive", roles: ["officer"] });
  messages = new Map();
  deleteError = null;
});
afterAll(teardownDb);

describe("start reminder", () => {
  it("is deleted in the pass that starts the raid, and the attendance check posts nothing", async () => {
    const id = await reminded();
    await begin(id);
    // A fresh runner, as after a restart: what to delete comes from the database.
    await runner().tick();
    // The On time check is taken without a post (its count shows in the panel); only the "has begun" note goes out.
    expect(contents()).toEqual([
      `This event has begun! To add items or use other \`/event\` commands use the thread <#700000000000000003> or the event's page on the website <https://tn.example/schedule/${id}>`,
    ]);
    expect(await listTicks(db, id)).toHaveLength(1);
    // Said once: a later pass adds nothing.
    await runner().tick();
    expect(contents()).toHaveLength(1);
    expect(await getEvent(db, id)).toMatchObject({ status: "live", reminderMessageId: null });
  });

  it("gives up when Discord says the message is gone, and retries after a connection error", async () => {
    const id = await reminded();
    await begin(id);
    deleteError = new Error("socket hang up");
    await runner().tick();
    expect(contents()).toHaveLength(2); // The reminder is still there, and the "has begun" note still went out.
    expect(await listTicks(db, id)).toHaveLength(1); // The attendance check was still taken.
    expect((await getEvent(db, id))!.reminderMessageId).not.toBeNull();
    deleteError = new DiscordAPIError({ code: 10008, message: "Unknown Message" }, 10008, 404, "DELETE", "", {});
    await runner().tick();
    expect((await getEvent(db, id))!.reminderMessageId).toBeNull();
  });
});
