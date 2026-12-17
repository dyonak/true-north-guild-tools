/**
 * One way for the web app to call Discord's REST API without tripping its rate
 * limits. Every call with the same token shares what Discord told us:
 *
 * - Per-route buckets: Discord sends how many calls are left and when the
 *   bucket resets. When it's empty we wait for the reset (if short) instead of
 *   sending a call that would be refused.
 * - 429s: we wait the Retry-After Discord gives and try once more when that
 *   wait is short; a global 429 pauses every call with that token.
 * - Identical GETs that are already on their way share one request.
 *
 * Refused calls (401, 403, 429) also count toward Discord's invalid-request
 * limit, which bans the server's IP for a while when crossed, so not sending
 * calls we know will be refused matters as much as retrying.
 *
 * No "server-only" import here so tests can load it; callers are server code.
 */

const API = "https://discord.com/api/v10";

/** Discord refused the call for rate limiting and the wait was too long to sit through. */
export class DiscordRateLimitError extends Error {
  constructor(readonly retryAfterMs: number) {
    super(`Discord is rate-limiting requests; try again in ${Math.max(1, Math.ceil(retryAfterMs / 1000))} seconds.`);
    this.name = "DiscordRateLimitError";
  }
}

export class DiscordHttpError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    body: string,
  ) {
    super(`Discord ${path} answered ${status}${body ? `: ${body.slice(0, 200)}` : ""}`);
    this.name = "DiscordHttpError";
  }
}

export interface DiscordRequestOptions {
  /** Return null on 404 instead of throwing. */
  notFoundNull?: boolean;
  /** Longest we'll wait for a rate limit to clear before giving up. Default 5 seconds. */
  maxWaitMs?: number;
  /** Per-attempt timeout. Default 8 seconds. */
  timeoutMs?: number;
}

interface Bucket {
  remaining: number;
  resetAt: number;
}

/** Shared state, per process. Exposed for tests. */
export const rateState = {
  buckets: new Map<string, Bucket>(),
  globalUntil: new Map<string, number>(),
  inFlight: new Map<string, Promise<unknown>>(),
  fetch: (input: string, init: RequestInit): Promise<Response> => fetch(input, init),
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  now: () => Date.now(),
  reset() {
    this.buckets.clear();
    this.globalUntil.clear();
    this.inFlight.clear();
  },
};

/**
 * The rate-limit route for a path: guild and channel ids stay (Discord keys
 * buckets on them), other ids collapse so e.g. every member lookup in a server
 * shares one bucket, as it does on Discord's side.
 */
export function routeKey(path: string): string {
  return (path.split("?")[0] ?? path).replace(/(?<!\/(?:guilds|channels|webhooks))\/\d{15,21}/g, "/:id");
}

/** Short stable label for a token, so tokens aren't kept as map keys. */
function authKey(authorization: string): string {
  let h = 0;
  for (let i = 0; i < authorization.length; i++) h = (Math.imul(h, 31) + authorization.charCodeAt(i)) | 0;
  return `${authorization.slice(0, 4)}:${h >>> 0}:${authorization.length}`;
}

/** Calls GET path with the given Authorization header ("Bot …" or "Bearer …"). */
export async function discordGet<T>(authorization: string, path: string, opts: DiscordRequestOptions & { notFoundNull: true }): Promise<T | null>;
export async function discordGet<T>(authorization: string, path: string, opts?: DiscordRequestOptions): Promise<T>;
export async function discordGet<T>(authorization: string, path: string, opts: DiscordRequestOptions = {}): Promise<T | null> {
  const key = `${authKey(authorization)} GET ${path}`;
  const pending = rateState.inFlight.get(key);
  if (pending) return pending as Promise<T | null>;
  const call = request<T>(authorization, path, opts).finally(() => rateState.inFlight.delete(key));
  rateState.inFlight.set(key, call);
  return call;
}

async function request<T>(authorization: string, path: string, opts: DiscordRequestOptions): Promise<T | null> {
  const maxWait = opts.maxWaitMs ?? 5000;
  const auth = authKey(authorization);
  const bucketKey = `${auth} ${routeKey(path)}`;

  for (let attempt = 0; ; attempt++) {
    // Don't send what Discord would refuse: wait out a known limit, or give up if it's long.
    const now = rateState.now();
    const globalUntil = rateState.globalUntil.get(auth) ?? 0;
    const bucket = rateState.buckets.get(bucketKey);
    const bucketUntil = bucket && bucket.remaining <= 0 ? bucket.resetAt : 0;
    const waitMs = Math.max(globalUntil, bucketUntil) - now;
    if (waitMs > 0) {
      if (waitMs > maxWait) throw new DiscordRateLimitError(waitMs);
      await rateState.sleep(waitMs);
    }
    if (bucket && bucket.remaining > 0) bucket.remaining--; // count our own call until the headers come back

    const res = await rateState.fetch(`${API}${path}`, {
      headers: { Authorization: authorization },
      cache: "no-store",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 8000),
    });
    noteBucket(bucketKey, res);

    if (res.status === 429) {
      const body = (await res.json().catch(() => ({}))) as { retry_after?: number; global?: boolean };
      const retryMs = Math.ceil(1000 * Number(body.retry_after ?? res.headers.get("retry-after") ?? 1));
      const until = rateState.now() + retryMs;
      if (body.global || res.headers.get("x-ratelimit-global") === "true") rateState.globalUntil.set(auth, until);
      else rateState.buckets.set(bucketKey, { remaining: 0, resetAt: until });
      if (attempt < 2 && retryMs <= maxWait) continue;
      throw new DiscordRateLimitError(retryMs);
    }
    if (res.status >= 500 && attempt < 1) {
      await rateState.sleep(500);
      continue;
    }
    if (res.status === 404 && opts.notFoundNull) return null;
    if (!res.ok) throw new DiscordHttpError(res.status, path, await res.text().catch(() => ""));
    return (await res.json()) as T;
  }
}

function noteBucket(key: string, res: Response) {
  const remaining = res.headers.get("x-ratelimit-remaining");
  const resetAfter = res.headers.get("x-ratelimit-reset-after");
  if (remaining === null || resetAfter === null) return;
  rateState.buckets.set(key, { remaining: Number(remaining), resetAt: rateState.now() + Math.ceil(Number(resetAfter) * 1000) });
}

/**
 * A small per-process cache for Discord reads that many page views share.
 * Within ttlMs the cached value is served; one load at a time per key; when a
 * reload fails (rate limited, Discord down) the last good value is served for
 * up to staleMs more.
 */
export class DiscordCache<T> {
  private entries = new Map<string | number, { at: number; value: T }>();
  private loading = new Map<string | number, Promise<T>>();

  constructor(
    private ttlMs: number,
    private staleMs = 30 * 60_000,
  ) {}

  async get(key: string | number, load: () => Promise<T>): Promise<T> {
    const hit = this.entries.get(key);
    const now = rateState.now();
    if (hit && now - hit.at < this.ttlMs) return hit.value;
    const pending = this.loading.get(key);
    if (pending) return pending;
    const run = (async () => {
      try {
        const value = await load();
        this.entries.set(key, { at: rateState.now(), value });
        return value;
      } catch (err) {
        if (hit && rateState.now() - hit.at < this.ttlMs + this.staleMs) return hit.value;
        throw err;
      } finally {
        this.loading.delete(key);
      }
    })();
    this.loading.set(key, run);
    return run;
  }

  delete(key: string | number) {
    this.entries.delete(key);
  }
}
