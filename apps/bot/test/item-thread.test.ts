import { describe, expect, it, vi } from "vitest";
import type { BotContext } from "../src/context";

const THREAD = "123456789012345678";
const CHANNEL = "223456789012345678";

vi.mock("@tn/core", async (orig) => {
  const real = await orig<typeof import("@tn/core")>();
  return { ...real, pendingLootNotices: vi.fn(), lootNoticeDone: vi.fn(), earlierSameLoot: vi.fn(async (_db: unknown, l: { id: number }) => (l.id === 9 ? 1 : 0)) };
});

describe("items added on the site", () => {
  const loot = (id: number, ageMin = 0) => ({ id, eventId: 7, name: "Mirage", url: null, characterName: "Kaela", memberId: "333333333333333333", cost: 25, createdAt: new Date(Date.now() - ageMin * 60_000) });
  async function run(rows: unknown[], channels: Record<string, unknown>) {
    const core = await import("@tn/core");
    const { announceSiteItems } = await import("../src/event-items");
    const { DiscordAPIError } = await import("discord.js");
    vi.mocked(core.pendingLootNotices).mockReset().mockResolvedValue(rows as never);
    vi.mocked(core.lootNoticeDone).mockReset();
    const sent: { to: string; content: string; nonce: string }[] = [];
    const fetch = async (id: string) => {
      const c = channels[id];
      if (c === "gone") throw Object.assign(Object.create(DiscordAPIError.prototype), { code: 10003 });
      if (c === "down") throw new Error("socket hang up");
      if (!c) return null;
      return { isTextBased: () => true, isThread: () => id === THREAD, locked: c === "locked", send: async (m: { content: string; nonce: string }) => void sent.push({ to: id, content: m.content, nonce: m.nonce }) };
    };
    const ctx = { run: (f: (db: unknown) => unknown) => f({}), discordGuild: async () => ({ channels: { fetch } }) } as unknown as BotContext;
    await announceSiteItems(ctx, (id) => `li.${id}`);
    return { sent, done: vi.mocked(core.lootNoticeDone).mock.calls.map((c) => c[1]) };
  }
  const row = (id: number, over: object = {}, ageMin = 0) => ({ loot: loot(id, ageMin), title: "Sandlord", channelId: CHANNEL, threadId: THREAD, addedByName: "Olive", ...over });

  it("are posted once in the event's thread, saying who added them", async () => {
    const r = await run([row(1)], { [THREAD]: "ok", [CHANNEL]: "ok" });
    expect(r.sent).toEqual([{ to: THREAD, content: "💰 **Mirage** went to **Kaela** <@333333333333333333> at Sandlord. Cost: **25**. Added on the site by Olive.", nonce: "li.1" }]);
    expect(r.done).toEqual([1]);
  });

  it("say so, pinging the winner and whoever entered it, when the same item is there twice for one person", async () => {
    const r = await run([row(9, { loot: { ...loot(9), addedBy: "444444444444444444" } })], { [THREAD]: "ok" });
    expect(r.sent[0]!.content).toContain("Added on the site by Olive.\n⚠️ <@333333333333333333> <@444444444444444444> **Mirage** is now recorded twice for Kaela at this raid");
    expect(r.sent[0]!.content).toContain("/event item delete");
  });

  it("go to the event channel when the thread is locked, gone or missing", async () => {
    for (const [thread, over] of [["locked", {}], ["gone", {}], ["ok", { threadId: null }]] as const) {
      const r = await run([row(2, over)], { [THREAD]: thread, [CHANNEL]: "ok" });
      expect(r.sent.map((m) => m.to)).toEqual([CHANNEL]);
      expect(r.done).toEqual([2]);
    }
  });

  it("wait for the next pass when Discord can't be reached, and are dropped once old or with nowhere to post", async () => {
    const down = await run([row(3)], { [THREAD]: "down", [CHANNEL]: "ok" });
    expect([down.sent, down.done]).toEqual([[], []]);
    const old = await run([row(4, {}, 90), row(5, { threadId: null, channelId: null })], { [THREAD]: "ok", [CHANNEL]: "ok" });
    expect([old.sent, old.done]).toEqual([[], [4, 5]]);
  });
});
