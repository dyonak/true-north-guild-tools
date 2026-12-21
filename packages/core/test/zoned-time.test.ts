import { describe, expect, it } from "vitest";
import { parseZonedDateTime, viewerTimeZone } from "../src/zoned-time";

describe("viewerTimeZone", () => {
  it("uses the zone the browser sent", () => {
    expect(viewerTimeZone("America/New_York", "America/Chicago")).toBe("America/New_York");
  });
  it("falls back to the guild zone when none or an unknown one was sent", () => {
    expect(viewerTimeZone(null, "America/Chicago")).toBe("America/Chicago");
    expect(viewerTimeZone("", "America/Chicago")).toBe("America/Chicago");
    expect(viewerTimeZone("Not/AZone", "America/Chicago")).toBe("America/Chicago");
  });
  it("reads 8 PM Eastern as 7 PM Central", () => {
    const at = parseZonedDateTime("2026-12-22", "20:00", viewerTimeZone("America/New_York", "America/Chicago"))!;
    expect(at.toISOString()).toBe("2026-12-23T01:00:00.000Z");
  });
});
