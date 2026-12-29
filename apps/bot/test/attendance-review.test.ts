import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BotContext } from "../src/context";

vi.mock("@tn/core", async (orig) => {
  const real = await orig<typeof import("@tn/core")>();
  return { ...real, claimReviewDms: vi.fn(), finishReviewDm: vi.fn(), finishedReviewBatches: vi.fn(), reportReviewBatch: vi.fn(), attendanceReview: vi.fn(), getEvent: vi.fn() };
});
vi.mock("@tn/db", async (orig) => {
  const real = await orig<typeof import("@tn/db")>();
  return { ...real, guildSiteUrl: vi.fn(async () => "https://tn.example/"), platformDb: vi.fn(() => ({})) };
});

const A = "300000000000000003";
const B = "300000000000000004";
const CHANNEL = "223456789012345678";
const everyone = { settings: { features: { dkp: "everyone" }, events: { archiveDays: 14 } }, name: "True North", slug: "tn" };

const review = (over: object = {}) => ({
  eventId: 7,
  title: "Zladen Raid",
  startAt: new Date("2026-12-20T01:00:00Z"),
  character: "Annmain",
  single: false,
  checks: [{ label: "On time", on: true, worth: 1 }],
  once: [],
  open: null,
  hand: 0,
  total: 1,
  loot: [],
  closeAt: new Date("2026-12-21T01:00:00Z"),
  archiveAt: new Date("2027-01-03T01:00:00Z"),
  itemsOpen: true,
  ...over,
});

type Sent = { content: string; components?: { toJSON(): { components: { custom_id?: string; url?: string; label: string }[] } }[]; nonce: string; allowedMentions: unknown };

async function run(opts: { rows: { eventId: number; memberId: string }[]; event?: object | null; guild?: object; dm?: Record<string, number | "down">; batches?: object[]; review?: object | null }) {
  const core = await import("@tn/core");
  const { sendAttendanceReviews } = await import("../src/attendance-review");
  vi.mocked(core.claimReviewDms).mockResolvedValue(opts.rows as never);
  vi.mocked(core.finishedReviewBatches).mockResolvedValue((opts.batches ?? []) as never);
  vi.mocked(core.getEvent).mockResolvedValue((opts.event === undefined ? { id: 7, title: "Zladen Raid", status: "live", awardsDkp: true, beforeDkpStart: false, channelId: CHANNEL } : opts.event) as never);
  vi.mocked(core.attendanceReview).mockResolvedValue((opts.review === undefined ? review() : opts.review) as never);
  const dms: (Sent & { to: string })[] = [];
  const posts: Sent[] = [];
  const ctx = {
    guild: opts.guild ?? everyone,
    config: {},
    run: (f: (db: unknown) => unknown) => f({}),
    client: {
      users: {
        fetch: async (id: string) => ({
          send: async (m: Sent) => {
            const fail = opts.dm?.[id];
            if (fail === "down") throw new Error("socket hang up");
            if (fail) throw Object.assign(new Error("refused"), { code: fail });
            dms.push({ to: id, ...m });
          },
        }),
      },
    },
    discordGuild: async () => ({ channels: { fetch: async () => ({ isTextBased: () => true, send: async (m: Sent) => void posts.push(m) }) } }),
  } as unknown as BotContext;
  await sendAttendanceReviews(ctx);
  return {
    dms,
    posts,
    outcomes: vi.mocked(core.finishReviewDm).mock.calls.map((c) => [c[2], c[3]]),
    reported: vi.mocked(core.reportReviewBatch).mock.calls.length,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("attendance overview DMs", () => {
  it("DMs the overview with buttons to fix attendance and add a missed item", async () => {
    const r = await run({ rows: [{ eventId: 7, memberId: A }] });
    expect(r.outcomes).toEqual([[A, "sent"]]);
    expect(r.dms).toHaveLength(1);
    const dm = r.dms[0]!;
    expect(dm.to).toBe(A);
    expect(dm.content).toContain("Your attendance at Zladen Raid");
    expect(dm.content).toContain("https://tn.example/schedule/7");
    expect(dm.content).toContain("It is your responsibility to ensure the accuracy of your DKP data");
    // The same ids as the raid panel's buttons, so they do the same thing from the DM.
    expect(dm.components![0]!.toJSON().components.map((c) => c.custom_id ?? c.url)).toEqual(["ev:att:7", "ev:additem:7", "https://tn.example/schedule/7"]);
    expect(dm.nonce.length).toBeLessThanOrEqual(25);
  });

  it("leaves out Add Missed Item once the raid has closed and items are locked", async () => {
    const r = await run({ rows: [{ eventId: 7, memberId: A }], review: review({ itemsOpen: false }) });
    expect(r.dms[0]!.components![0]!.toJSON().components.map((c) => c.label)).toEqual(["Fix My Attendance", "Event page"]);
  });

  it("sends nothing while DKP isn't on for Everyone, or once the event is over", async () => {
    for (const level of ["off", "admins", "officers"]) {
      const r = await run({ rows: [{ eventId: 7, memberId: A }], guild: { ...everyone, settings: { ...everyone.settings, features: { dkp: level } } } });
      expect(r.dms).toEqual([]);
      expect(r.outcomes.at(-1)).toEqual([A, "skipped"]);
    }
    for (const event of [null, { id: 7, status: "archived", awardsDkp: true }, { id: 7, status: "live", awardsDkp: true, beforeDkpStart: true }, { id: 7, status: "live", awardsDkp: false }]) {
      const r = await run({ rows: [{ eventId: 7, memberId: A }], event });
      expect(r.dms).toEqual([]);
      expect(r.outcomes.at(-1)).toEqual([A, "skipped"]);
    }
    // They took themselves off the attendance before it was sent.
    const gone = await run({ rows: [{ eventId: 7, memberId: A }], review: null });
    expect(gone.dms).toEqual([]);
  });

  it("marks closed DMs, retries when Discord is unreachable", async () => {
    const r = await run({ rows: [{ eventId: 7, memberId: A }, { eventId: 7, memberId: B }], dm: { [A]: 50007, [B]: "down" } });
    expect(r.outcomes).toEqual([
      [A, "closed"],
      [B, "retry"],
    ]);
  });

  it("pings people with closed DMs in the event channel once, then sums the event up", async () => {
    const r = await run({ rows: [], batches: [{ eventId: 7, sent: 3, skipped: 0, failed: 0, closed: [A] }] });
    expect(r.posts).toHaveLength(1);
    expect(r.posts[0]!.content).toContain(`<@${A}> your attendance overview for **Zladen Raid** couldn't be sent because your DMs are closed`);
    expect(r.posts[0]!.content).toContain("It is your responsibility");
    expect(r.posts[0]!.allowedMentions).toEqual({ users: [A] });
    expect(r.reported).toBe(1);
    // Everyone got their DM: nothing is posted in the channel.
    const quiet = await run({ rows: [], batches: [{ eventId: 7, sent: 3, skipped: 0, failed: 0, closed: [] }] });
    expect(quiet.posts).toEqual([]);
    expect(quiet.reported).toBe(2); // counted across both runs
  });
});
