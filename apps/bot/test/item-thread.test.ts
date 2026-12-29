import { describe, expect, it, vi } from "vitest";
import type { ModalSubmitInteraction } from "discord.js";
import type { BotContext } from "../src/context";
import { deliver } from "../src/event-items";

const THREAD = "123456789012345678";
const CHANNEL = "223456789012345678";

function setup(thread: unknown) {
  const sent: string[] = [];
  const t = thread === "ok" ? { isThread: () => true, locked: false, send: async (m: { content: string }) => void sent.push(m.content) } : thread;
  const ctx = { discordGuild: async () => ({ channels: { fetch: async () => t } }) } as unknown as BotContext;
  const reply = vi.fn(async (_m: { content: string; flags?: number }) => undefined);
  const interaction = { channelId: CHANNEL, deferred: false, isStringSelectMenu: () => false, reply, editReply: vi.fn(), followUp: vi.fn() };
  return { ctx, sent, reply, interaction: interaction as unknown as ModalSubmitInteraction<"cached"> };
}

describe("where an item button's message goes", () => {
  it("posts in the event's discussion thread and tells only the presser", async () => {
    const s = setup("ok");
    await deliver(s.ctx, { id: 7, threadId: THREAD }, s.interaction, "💰 Mirage went to Kaela.");
    expect(s.sent).toEqual(["💰 Mirage went to Kaela."]);
    const arg = s.reply.mock.calls[0]![0];
    expect(arg.content).toBe(`Posted in <#${THREAD}>: 💰 Mirage went to Kaela.`);
    expect(arg.flags).toBeTruthy(); // private
  });

  it("falls back to the event channel when there's no thread, or it's locked or gone", async () => {
    for (const [thread, threadId] of [["ok", null], [{ isThread: () => true, locked: true }, THREAD], [null, THREAD]] as const) {
      const s = setup(thread);
      await deliver(s.ctx, { id: 7, threadId }, s.interaction, "💰 Mirage went to Kaela.");
      expect(s.sent).toEqual([]);
      const arg = s.reply.mock.calls[0]![0];
      expect(arg.content).toBe("💰 Mirage went to Kaela.");
      expect(arg.flags).toBeUndefined(); // public
    }
  });
});

vi.mock("@tn/core", async (orig) => {
  const real = await orig<typeof import("@tn/core")>();
  return { ...real, pendingLootNotices: vi.fn(), lootNoticeDone: vi.fn() };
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
