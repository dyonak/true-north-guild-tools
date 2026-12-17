import { describe, expect, it } from "vitest";
import { discordOccurrences } from "../src/discord-events";

const tz = "America/Chicago";
const iso = (ds: Date[]) => ds.map((d) => d.toISOString());

describe("Discord scheduled event occurrences", () => {
  it("shows a one-off event only in its window", () => {
    const ev = { scheduled_start_time: "2026-12-18T02:00:00.000Z" };
    expect(iso(discordOccurrences(ev, new Date("2026-12-13T00:00:00Z"), new Date("2026-12-20T00:00:00Z"), tz))).toEqual(["2026-12-18T02:00:00.000Z"]);
    expect(discordOccurrences(ev, new Date("2026-12-20T00:00:00Z"), new Date("2026-12-27T00:00:00Z"), tz)).toEqual([]);
  });

  it("repeats a weekly event every week from its first date, keeping local time over DST", () => {
    // Wednesday 8 PM Chicago, first on Dec 9 2026.
    const ev = { scheduled_start_time: "2026-12-10T02:00:00.000Z", recurrence_rule: { start: "2026-12-10T02:00:00.000Z", frequency: 2, interval: 1, by_weekday: [2] } };
    expect(iso(discordOccurrences(ev, new Date("2026-12-13T00:00:00Z"), new Date("2026-12-27T00:00:00Z"), tz))).toEqual([
      "2026-12-17T02:00:00.000Z",
      "2026-12-24T02:00:00.000Z",
    ]);
    // After DST starts (Mar 8 2027) 8 PM Chicago is 01:00 UTC.
    expect(iso(discordOccurrences(ev, new Date("2027-03-14T00:00:00Z"), new Date("2027-03-21T00:00:00Z"), tz))).toEqual(["2027-03-18T01:00:00.000Z"]);
    // Nothing before it started.
    expect(discordOccurrences(ev, new Date("2026-11-29T00:00:00Z"), new Date("2026-12-06T00:00:00Z"), tz)).toEqual([]);
  });

  it("handles every other week and weekday-only daily events", () => {
    const biweekly = { scheduled_start_time: "2026-12-10T02:00:00.000Z", recurrence_rule: { start: "2026-12-10T02:00:00.000Z", frequency: 2, interval: 2, by_weekday: [2] } };
    expect(discordOccurrences(biweekly, new Date("2026-12-13T00:00:00Z"), new Date("2026-12-20T00:00:00Z"), tz)).toEqual([]);
    expect(discordOccurrences(biweekly, new Date("2026-12-20T00:00:00Z"), new Date("2026-12-27T00:00:00Z"), tz)).toHaveLength(1);
    const weekdays = { scheduled_start_time: "2026-12-14T18:00:00.000Z", recurrence_rule: { start: "2026-12-14T18:00:00.000Z", frequency: 3, by_weekday: [0, 1, 2, 3, 4] } };
    expect(discordOccurrences(weekdays, new Date("2026-12-13T06:00:00Z"), new Date("2026-12-20T06:00:00Z"), tz)).toHaveLength(5);
  });

  it("handles the nth weekday of the month", () => {
    // 2nd Tuesday, 7 PM Chicago.
    const ev = { scheduled_start_time: "2026-12-09T01:00:00.000Z", recurrence_rule: { start: "2026-12-09T01:00:00.000Z", frequency: 1, by_n_weekday: [{ n: 2, day: 1 }] } };
    expect(iso(discordOccurrences(ev, new Date("2027-01-01T00:00:00Z"), new Date("2027-02-01T00:00:00Z"), tz))).toEqual(["2027-01-13T01:00:00.000Z"]);
  });
});
