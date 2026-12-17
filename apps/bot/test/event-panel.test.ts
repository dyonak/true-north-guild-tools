import { describe, expect, it } from "vitest";
import type { EventView } from "@tn/core";
import type { BotContext } from "../src/context";
import { channelName, renderPanel } from "../src/events";

const start = new Date("2026-12-21T02:00:00Z"); // Sun Dec 20, 8 PM Chicago

function view(over: Partial<EventView["event"]> = {}): EventView {
  return {
    event: {
      id: 7, title: "Sunday Raid", startAt: start, status: "scheduled", description: null, voiceChannelId: null,
      signupCap: null, seriesId: null, threadId: "123456789012345678", ...over,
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
  };
}

const ctx = { guild: { timezone: "America/Chicago", settings: { channels: { raidVoice: null } } } } as unknown as BotContext;

describe("event channel and panel", () => {
  it("names the channel by the guild's local date", () => {
    expect(channelName({ title: "Sunday Raid!", startAt: start }, "America/Chicago")).toBe("dec-20-sunday-raid");
    expect(channelName({ title: "!!!", startAt: start }, "UTC")).toBe("dec-21-event");
  });

  it("shows roles, waitlist and tentative, with signup buttons while open", () => {
    const panel = renderPanel(view(), ctx);
    const fields = panel.embeds[0]!.toJSON().fields!;
    const names = fields.map((f) => f.name);
    expect(names).toContain("Tank 1/3 · need 1");
    expect(names).toContain("Waitlist 1");
    expect(names).toContain("Tentative 1");
    expect(names).toContain("Discussion");
    const buttons = panel.components[0]!.toJSON().components as { disabled?: boolean }[];
    expect(buttons.every((b) => !b.disabled)).toBe(true);
  });

  it("disables signups once closed", () => {
    const panel = renderPanel(view({ status: "closed" }), ctx);
    const buttons = panel.components[0]!.toJSON().components as { disabled?: boolean }[];
    expect(buttons.every((b) => b.disabled)).toBe(true);
  });
});
