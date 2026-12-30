import { describe, expect, it } from "vitest";
import { BONUS_BUTTON_PREFIX, bonusCheckChoices, bonusReply, handleBonusButton } from "../src/commands/event";

const at = (h: number) => new Date(Date.UTC(2026, 11, 22, 1 + h)); // 8 PM New York + h
const check = (idx: number, label: string, people: number | null, bonus: { kind: "flat" | "multiplier"; value: number } | null = null) => ({ key: String(idx), idx, label, at: at(idx % 100), people, mobId: null, bonus });
const TZ = "America/New_York";

describe("/event bonus dropdown", () => {
  const checks = [check(0, "On time", 22), check(1, "Hour 1", 1, { kind: "multiplier", value: 2 }), ...[2, 3, 4, 5].map((i) => check(i, `Hour ${i}`, null))];

  it("lists All checks, the checks taken and the next few", () => {
    expect(bonusCheckChoices(checks, null, "", TZ).map((c) => c.name)).toEqual([
      "All checks (including later ones)",
      "On time · 8:00 PM · 22 people",
      "Hour 1 · 9:00 PM · 1 person · bonus ×2",
      "Hour 2 · 10:00 PM · upcoming",
      "Hour 3 · 11:00 PM · upcoming",
      "Hour 4 · 12:00 AM · upcoming",
    ]);
    // Typing finds the later ones.
    expect(bonusCheckChoices(checks, null, "hour 5", TZ)).toEqual([{ name: "Hour 5 · 1:00 AM · upcoming", value: "5" }]);
  });

  it("lists only what has a bonus for remove", () => {
    expect(bonusCheckChoices(checks, null, "", TZ, true).map((c) => c.value)).toEqual(["1"]);
    expect(bonusCheckChoices(checks, { kind: "flat", value: 5 }, "", TZ, true).map((c) => c.value)).toEqual(["all", "1"]);
  });
});

describe("/event bonus reply", () => {
  const base = { lines: [], own: [] };
  it("says what a check pays now, and who set it", () => {
    const bonus = { kind: "multiplier" as const, value: 2 };
    expect(bonusReply({ ...base, label: "Hour 2", bonus, check: { base: 5, pays: 10, people: 21, inherited: null } }, "Olive")).toBe("✅ **×2** on **Hour 2**, set by Olive. It now pays **10** DKP each instead of 5, to 21 people.");
    expect(bonusReply({ ...base, label: "Hour 2", bonus: null, check: { base: 5, pays: 5, people: 21, inherited: null } }, "Olive")).toBe("🗑️ Bonus removed from **Hour 2** by Olive. It pays **5** DKP each again, to 21 people.");
  });
  it("adds the justification", () => {
    const bonus = { kind: "flat" as const, value: 5, why: "Held the camp overnight" };
    expect(bonusReply({ ...base, label: "Hour 2", bonus, check: { base: 5, pays: 10, people: 1, inherited: null } }, "Olive")).toBe("✅ **+5** on **Hour 2**, set by Olive · Held the camp overnight. It now pays **10** DKP each instead of 5, to 1 person.");
  });
  it("lists each payout for all checks", () => {
    const r = bonusReply({ label: "all checks", bonus: { kind: "flat", value: 5 }, check: null, lines: [{ name: "On time", base: 10, pays: 15 }], own: [{ label: "Hour 2", bonus: { kind: "multiplier", value: 2 } }] }, "Olive");
    expect(r).toBe("✅ **+5** on **all checks**, including later ones, set by Olive.\nDKP each: On time 10 → **15**\nKeeping their own bonus: Hour 2 (×2).");
  });
});

describe("Remove Bonus button", () => {
  const click = async (roleOk: boolean, bonuses: object) => {
    const calls: { update?: { content?: string; components: unknown[] }; followUp?: { content: string } } = {};
    let removed = false;
    const ctx = {
      guild: { settings: { features: { dkp: "everyone" } } },
      actorFor: () => ({ name: "Olive", access: { isOfficer: roleOk } }),
      // First call loads the event, the second removes the bonus.
      run: async () => {
        if (!removed) return (removed = true), { status: "live", bonuses };
        return { label: "Hour 2", bonus: null, check: { base: 5, pays: 5, people: 21, inherited: null }, lines: [], own: [] };
      },
    };
    const interaction = {
      customId: `${BONUS_BUTTON_PREFIX}7:2:flat:5`,
      member: {},
      message: { content: "✅ **+5** on **Hour 2**" },
      update: async (p: never) => void (calls.update = p),
      followUp: async (p: never) => void (calls.followUp = p),
    };
    await handleBonusButton(ctx as never, interaction as never);
    return calls;
  };

  it("removes the bonus for officers and crosses out the announcement", async () => {
    const c = await click(true, { "2": { kind: "flat", value: 5 } });
    expect(c.update!.components).toEqual([]);
    expect(c.update!.content).toBe("~~✅ **+5** on **Hour 2**~~\n🗑️ Bonus removed from **Hour 2** by Olive. It pays **5** DKP each again, to 21 people.");
  });
  it("refuses everyone else", async () => {
    await expect(click(false, { "2": { kind: "flat", value: 5 } })).rejects.toThrow(/Only officers/);
  });
  it("leaves a newer bonus alone", async () => {
    const c = await click(true, { "2": { kind: "multiplier", value: 2 } });
    expect(c.update).toEqual({ components: [] });
    expect(c.followUp!.content).toMatch(/already changed/);
  });
});
