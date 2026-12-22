import { describe, expect, it } from "vitest";
import { groupRoster, pickLead } from "../src/lib/roster-groups";

const row = (memberId: string, memberName: string, name: string, level: number | null) => ({
  id: name,
  name,
  level,
  memberId,
  memberName,
  memberUsername: memberName.toLowerCase(),
});

const rows = [
  row("1", "Alice", "Alba", 12),
  row("1", "Alice", "Zed", 40),
  row("1", "Alice", "Moss", null),
  row("2", "Bob", "Kale", null),
  row("2", "Bob", "Brin", null),
  row("3", "Cy", "Solo", 5),
];
const none = () => false;

describe("pickLead", () => {
  it("takes the highest level", () => expect(pickLead(rows.slice(0, 3)).name).toBe("Zed"));
  it("falls back to the first name when no levels are known", () => expect(pickLead(rows.slice(3, 5)).name).toBe("Brin"));
});

describe("groupRoster", () => {
  it("collapses each member to their lead by default", () => {
    const g = groupRoster(rows, "", none);
    expect(g.map((x) => x.shown.map((r) => r.name))).toEqual([["Zed"], ["Brin"], ["Solo"]]);
    expect(g[0].chars.map((r) => r.name)).toEqual(["Zed", "Alba", "Moss"]);
  });

  it("shows every character of an expanded member, lead first", () => {
    const g = groupRoster(rows, "", (id) => id === "1");
    expect(g[0].shown.map((r) => r.name)).toEqual(["Zed", "Alba", "Moss"]);
    expect(g[0].open).toBe(true);
    expect(g[1].shown.map((r) => r.name)).toEqual(["Brin"]);
  });

  it("finds an alt hidden by the collapsed row and opens its member", () => {
    const g = groupRoster(rows, "mos", none);
    expect(g).toHaveLength(1);
    expect(g[0].shown.map((r) => r.name)).toEqual(["Moss"]);
    expect(g[0].forced).toBe(true);
    expect(g[0].open).toBe(true);
  });

  it("keeps a member collapsed when the search matches the player", () => {
    const g = groupRoster(rows, "alice", none);
    expect(g[0].shown.map((r) => r.name)).toEqual(["Zed"]);
    expect(g[0].forced).toBe(false);
  });

  it("does not force open when only the lead matches", () => {
    const g = groupRoster(rows, "zed", none);
    expect(g[0].shown.map((r) => r.name)).toEqual(["Zed"]);
    expect(g[0].open).toBe(false);
  });

  it("with member lines, shows no character until a member is opened", () => {
    expect(groupRoster(rows, "", none, true).map((g) => [g.shown.length, g.open])).toEqual([[0, false], [0, false], [0, false]]);
    const g = groupRoster(rows, "", () => true, true);
    expect(g.map((x) => x.shown.map((r) => r.name))).toEqual([["Zed", "Alba", "Moss"], ["Brin", "Kale"], ["Solo"]]);
    expect(g[2].open).toBe(true);
  });

  it("with member lines, opens a member when a character matches, even their lead", () => {
    expect(groupRoster(rows, "zed", none, true).map((g) => g.shown.map((r) => r.name))).toEqual([["Zed"]]);
    expect(groupRoster(rows, "alice", none, true)[0].shown).toEqual([]);
  });

  it("orders groups by where their lead sits in the sorted rows", () => {
    const byLevelAsc = [...rows].sort((a, b) => (a.level ?? 99) - (b.level ?? 99));
    expect(groupRoster(byLevelAsc, "", none).map((g) => g.memberId)).toEqual(["3", "1", "2"]);
  });
});
