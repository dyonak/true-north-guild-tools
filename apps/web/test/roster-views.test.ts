import { describe, expect, it } from "vitest";
import { searchCharacters, searchMembers, sortBy } from "../src/lib/roster-views";

const chars = [
  { name: "Alba", memberName: "Alice", memberUsername: "alice" },
  { name: "Zed", memberName: "Alice", memberUsername: "alice" },
  { name: "Kale", memberName: "Bob", memberUsername: "bobby99" },
];
const members = [
  { name: "Alice", username: "alice", characterNames: ["Alba", "Zed"] },
  { name: "Bob", username: "bobby99", characterNames: ["Kale"] },
  { name: "Cy", username: "cy", characterNames: [] },
];

describe("searchCharacters", () => {
  it("returns everything for an empty search", () => expect(searchCharacters(chars, "  ")).toHaveLength(3));
  it("matches a character's name", () => expect(searchCharacters(chars, "ZE").map((c) => c.name)).toEqual(["Zed"]));
  it("matches the player's name or handle", () => {
    expect(searchCharacters(chars, "alice").map((c) => c.name)).toEqual(["Alba", "Zed"]);
    expect(searchCharacters(chars, "99").map((c) => c.name)).toEqual(["Kale"]);
  });
});

describe("searchMembers", () => {
  it("matches name, handle, or a character's name", () => {
    expect(searchMembers(members, "cy").map((m) => m.name)).toEqual(["Cy"]);
    expect(searchMembers(members, "bobby").map((m) => m.name)).toEqual(["Bob"]);
    expect(searchMembers(members, "zed").map((m) => m.name)).toEqual(["Alice"]);
    expect(searchMembers(members, "nobody")).toEqual([]);
  });
});

describe("sortBy", () => {
  const rows = [{ n: "b", v: 2 }, { n: "a", v: null }, { n: "C", v: 10 }, { n: "d", v: 2 }];
  it("sorts numbers as numbers and keeps blanks last both ways", () => {
    expect(sortBy(rows, (r) => r.v, 1).map((r) => r.n)).toEqual(["b", "d", "C", "a"]);
    expect(sortBy(rows, (r) => r.v, -1).map((r) => r.n)).toEqual(["C", "b", "d", "a"]);
  });
  it("sorts text without regard to case", () => expect(sortBy(rows, (r) => r.n, 1).map((r) => r.n)).toEqual(["a", "b", "C", "d"]));
});
