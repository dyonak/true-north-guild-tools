import { describe, expect, it } from "vitest";
import { deleteChoices, NO_EVENT_ITEMS } from "../src/commands/item";
import { commandPayload } from "../src/commands";

describe("/event item delete choices", () => {
  it("says there are no items when the event has none", () => {
    expect(deleteChoices([], "")).toEqual([{ name: NO_EVENT_ITEMS, value: "none" }]);
  });

  it("pairs each item with its winner and numbers repeats of the same pair", () => {
    const loot = [
      { id: 7, name: "Robe of Shifting Sand", characterName: "Thorin" },
      { id: 8, name: "Robe of Shifting Sand", characterName: "Kaela" },
      { id: 9, name: "Mirage", characterName: "Thorin" },
      { id: 10, name: "Mirage", characterName: "Thorin" },
    ];
    expect(deleteChoices(loot, "")).toEqual([
      { name: "Robe of Shifting Sand → Thorin", value: "7" },
      { name: "Robe of Shifting Sand → Kaela", value: "8" },
      { name: "Mirage → Thorin (1 of 2)", value: "9" },
      { name: "Mirage → Thorin (2 of 2)", value: "10" },
    ]);
    expect(deleteChoices(loot, "kae").map((c) => c.value)).toEqual(["8"]);
  });
});

describe("command list", () => {
  it("has item add/delete under /event and only search under /item", () => {
    const cmds = commandPayload();
    const item = cmds.find((c) => c.name === "item")!;
    expect(item.options!.map((o) => o.name)).toEqual(["search"]);
    const group = cmds.find((c) => c.name === "event")!.options!.find((o) => o.name === "item") as { options: { name: string }[] };
    expect(group.options.map((o) => o.name)).toEqual(["add", "delete"]);
  });
});
