import { describe, expect, it } from "vitest";
import { COMMAND_GUIDE, commandGuideFor } from "../src/command-guide";

describe("command guide", () => {
  it("groups commands into General, Character and Event", () => {
    expect(COMMAND_GUIDE.map((c) => c.title)).toEqual(["General", "Character", "Event"]);
    const general = COMMAND_GUIDE.find((c) => c.id === "general")!.commands.map((c) => c.command);
    expect(general).toEqual(expect.arrayContaining(["/pop", "/batphone", "/tod", "/who", "/item search"]));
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
    expect(commandGuideFor(true)).toHaveLength(3);
  });
});
