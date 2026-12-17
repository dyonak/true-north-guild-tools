import { beforeEach, describe, expect, it } from "vitest";
import { DiscordCache, DiscordRateLimitError, discordGet, rateState, routeKey } from "../src/lib/discord-rest";

let clock = 0;
let calls: string[] = [];
let slept: number[] = [];
let replies: (() => Response)[] = [];

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

beforeEach(() => {
  clock = 1_000_000;
  calls = [];
  slept = [];
  replies = [];
  rateState.reset();
  rateState.now = () => clock;
  rateState.sleep = async (ms) => {
    slept.push(ms);
    clock += ms;
  };
  rateState.fetch = async (url) => {
    calls.push(url);
    const next = replies.shift();
    if (!next) throw new Error("no reply queued");
    return next();
  };
});

describe("routeKey", () => {
  it("keeps guild and channel ids and collapses others", () => {
    expect(routeKey("/guilds/123456789012345678/members/876543210987654321")).toBe("/guilds/123456789012345678/members/:id");
    expect(routeKey("/guilds/123456789012345678/roles")).toBe("/guilds/123456789012345678/roles");
    expect(routeKey("/users/@me/guilds/123456789012345678/member")).toBe("/users/@me/guilds/123456789012345678/member");
  });
});

describe("discordGet", () => {
  it("retries after a short 429 and succeeds", async () => {
    replies.push(json(429, { retry_after: 1.5, global: false }), json(200, [{ id: "1" }]));
    await expect(discordGet("Bot t", "/guilds/123456789012345678/roles")).resolves.toEqual([{ id: "1" }]);
    expect(calls).toHaveLength(2);
    expect(slept).toEqual([1500]);
  });

  it("gives up with a clear error when the wait is long, and doesn't call again until it passes", async () => {
    replies.push(json(429, { retry_after: 30 }));
    await expect(discordGet("Bot t", "/guilds/123456789012345678/scheduled-events")).rejects.toBeInstanceOf(DiscordRateLimitError);
    clock += 10_000;
    await expect(discordGet("Bot t", "/guilds/123456789012345678/scheduled-events")).rejects.toThrow(/try again in 20 seconds/);
    expect(calls).toHaveLength(1);
  });

  it("waits for an empty bucket to reset instead of sending a call that would be refused", async () => {
    replies.push(json(200, { ok: 1 }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset-after": "2" }), json(200, { ok: 2 }));
    await discordGet("Bot t", "/guilds/123456789012345678/members/111111111111111111", { notFoundNull: true });
    await discordGet("Bot t", "/guilds/123456789012345678/members/222222222222222222", { notFoundNull: true });
    expect(slept).toEqual([2000]);
  });

  it("a global 429 pauses other routes on the same token but not other tokens", async () => {
    replies.push(json(429, { retry_after: 60, global: true }));
    await expect(discordGet("Bot a", "/guilds/123456789012345678/roles")).rejects.toBeInstanceOf(DiscordRateLimitError);
    await expect(discordGet("Bot a", "/guilds/123456789012345678/channels")).rejects.toBeInstanceOf(DiscordRateLimitError);
    replies.push(json(200, []));
    await expect(discordGet("Bot b", "/guilds/123456789012345678/channels")).resolves.toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it("shares one request between identical GETs in flight", async () => {
    replies.push(json(200, { n: 1 }));
    const [a, b] = await Promise.all([discordGet("Bot t", "/guilds/123456789012345678/roles"), discordGet("Bot t", "/guilds/123456789012345678/roles")]);
    expect(a).toEqual(b);
    expect(calls).toHaveLength(1);
  });

  it("returns null on 404 when asked", async () => {
    replies.push(json(404, { message: "Unknown Member" }));
    await expect(discordGet("Bot t", "/guilds/123456789012345678/members/1", { notFoundNull: true })).resolves.toBeNull();
  });
});

describe("DiscordCache", () => {
  it("serves within the TTL, then serves the last value when a reload fails", async () => {
    const cache = new DiscordCache<number>(60_000);
    let n = 0;
    const ok = async () => ++n;
    expect(await cache.get(1, ok)).toBe(1);
    expect(await cache.get(1, ok)).toBe(1);
    clock += 61_000;
    expect(await cache.get(1, async () => Promise.reject(new DiscordRateLimitError(5000)))).toBe(1);
    expect(await cache.get(1, ok)).toBe(2);
  });

  it("throws when there is nothing to fall back to", async () => {
    const cache = new DiscordCache<number>(60_000);
    await expect(cache.get(1, async () => Promise.reject(new Error("down")))).rejects.toThrow("down");
  });
});
