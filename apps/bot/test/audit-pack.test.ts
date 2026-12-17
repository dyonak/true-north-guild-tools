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
