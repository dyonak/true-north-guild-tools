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
