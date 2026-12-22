import { describe, expect, it } from "vitest";
import { formatAudit, packAudit } from "../src/audit-feed";

function row(id: number, summary: string) {
  return { id, guildId: 1, source: "web", type: "roster", summary, createdAt: new Date(1_700_000_000_000) } as unknown as Parameters<typeof formatAudit>[0];
}

describe("packAudit", () => {
  it("packs many short entries into one message", () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(i, `Entry ${i}`));
    expect(packAudit(rows)).toHaveLength(1);
  });

  it("starts a new message before passing Discord's 2000-character limit, keeping order", () => {
    const rows = Array.from({ length: 6 }, (_, i) => row(i, "x".repeat(600)));
    const batches = packAudit(rows);
    expect(batches.length).toBeGreaterThan(1);
    for (const b of batches) expect(b.map(formatAudit).join("\n").length).toBeLessThanOrEqual(2000);
    expect(batches.flat().map((r) => r.id)).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe("formatAudit", () => {
  it("shows a robot for bot actions and a type icon before the type name", () => {
    const base = row(1, "Did a thing") as unknown as Record<string, unknown>;
    const fmt = (source: string, type: string) => formatAudit({ ...base, source, type } as unknown as Parameters<typeof formatAudit>[0]);
    expect(fmt("discord", "event")).toBe("🤖 <t:1700000000:f> 📅 **Event** · Did a thing");
    expect(fmt("web", "dkp")).toBe("🌐 <t:1700000000:f> 💵 **DKP** · Did a thing");
    expect(fmt("web", "roster")).toBe("🌐 <t:1700000000:f> 👤 **Roster** · Did a thing");
    expect(fmt("system", "admin")).toBe("⚙️ <t:1700000000:f> 🔑 **Admin** · Did a thing");
    expect(fmt("discord", "timers")).toBe("🤖 <t:1700000000:f> ⏰ **Timers** · Did a thing");
    expect(fmt("web", "system")).toBe("🌐 <t:1700000000:f> 🔧 **System** · Did a thing");
  });
});
