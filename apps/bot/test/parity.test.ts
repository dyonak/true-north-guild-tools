import { describe, expect, it } from "vitest";
import { commandPayload, COMMANDS } from "../src/commands/index";
import { connectionKey } from "../src/service";

describe("bot connections", () => {
  it("routes guilds with their own bot to their own connection", () => {
    const own = new Map([[1, "tn-token"]]);
    expect(connectionKey(1, own, "shared-token")).toBe("guild:1");
    expect(connectionKey(2, own, "shared-token")).toBe("shared");
    // The same token as the shared bot is just the shared bot.
    expect(connectionKey(1, own, "tn-token")).toBe("shared");
  });

  it("registers one command set for every bot", () => {
    // Every connection calls commandPayload(); there is no per-bot list to drift.
    expect(commandPayload().map((c) => c.name).sort()).toEqual(["batphone", "bp", "character", "dkp", "earthquake", "event", "item", "jokerphone", "jp", "polarishelp", "pop", "role", "tod", "who"]);
    expect(commandPayload()).toEqual(COMMANDS.map((c) => c.toJSON()));
  });
});
