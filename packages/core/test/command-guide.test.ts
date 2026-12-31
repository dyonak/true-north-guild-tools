import { describe, expect, it } from "vitest";
import { COMMAND_GUIDE, commandGuideFor } from "../src/command-guide";

describe("command guide", () => {
  it("groups commands into General, Timers & Tracking, Character and Event", () => {
    expect(COMMAND_GUIDE.map((c) => c.title)).toEqual(["General", "Timers & Tracking", "Character", "Event"]);
    const general = COMMAND_GUIDE.find((c) => c.id === "general")!.commands.map((c) => c.command);
    expect(general).toEqual(expect.arrayContaining(["/batphone · /bp", "/jokerphone · /jp", "/who", "/item search"]));
    const timers = COMMAND_GUIDE.find((c) => c.id === "timers")!.commands.map((c) => c.command);
    expect(timers).toEqual(["/pop", "/tod", "/earthquake", "/role start", "/role stop", "/role enable · /role disable"]);
    const event = COMMAND_GUIDE.find((c) => c.id === "event")!.commands.map((c) => c.command);
    expect(event).toEqual(expect.arrayContaining(["/event item add", "/event item delete"]));
  });

  it("fits a Discord embed: at most 25 fields of 1024 characters, 6000 in all", () => {
    for (const cat of COMMAND_GUIDE) {
      expect(cat.commands.length).toBeLessThanOrEqual(25);
      let total = 0;
      for (const c of cat.commands) {
        const value = [c.what, c.note, c.example].filter(Boolean).join("\n") + "\nExample: ``-# ";
        expect(value.length).toBeLessThanOrEqual(1024);
        total += value.length + c.command.length + 2;
      }
      expect(total).toBeLessThan(5900);
    }
  });

  it("leaves out event commands for people without the events feature", () => {
    const guide = commandGuideFor(false);
    expect(guide.map((c) => c.id)).toEqual(["general", "character"]);
    expect(guide[0]!.commands.map((c) => c.command)).toEqual(["/who", "/polarishelp"]);
    expect(commandGuideFor(true).map((c) => c.id)).toEqual(["general", "timers", "character", "event"]);
  });

  it("shows only the tracking commands to people with timers but not events", () => {
    const timers = commandGuideFor(false, false, true).find((c) => c.id === "timers")!;
    expect(timers.commands.map((c) => c.command)).toEqual(["/role start", "/role stop"]);
  });
});
