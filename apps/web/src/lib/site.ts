import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { loadConfig } from "@tn/config";
import { platformDb, publicHost, resolveHost, withGuild, type GuildContext, type HostTarget, type Tx } from "@tn/db";

/**
 * What this request's address serves: a guild's site, the DKPHall site, or
 * nothing. Without platform.baseDomain in config.yml it is always the home guild.
 */
export const getSite = cache(async (): Promise<HostTarget> => {
  const h = await headers();
  const host = publicHost((name) => h.get(name));
  const hit = hostCache.get(host);
  if (hit && Date.now() - hit.at < HOST_TTL_MS) return hit.target;
  const target = await resolveHost(platformDb(), host, loadConfig().platform);
  if (hostCache.size > 1000) hostCache.clear();
  hostCache.set(host, { target, at: Date.now() });
  return target;
});

/** Guild lookups are reused for a few seconds; settings changes show up within that time. */
const HOST_TTL_MS = 15_000;
const hostCache = new Map<string, { target: HostTarget; at: number }>();

/** After a change the very next page must show (the header logo): forget the reused guild lookups. */
export function clearSiteCache() {
  hostCache.clear();
}

export const getGuild = cache(async (): Promise<GuildContext | null> => {
  const site = await getSite();
  return site.kind === "guild" ? site.guild : null;
});

export async function requireGuild(): Promise<GuildContext> {
  const guild = await getGuild();
  if (!guild) notFound();
  return guild;
}

/** Runs database work for this site's guild (row-level security on). */
export async function scoped<T>(fn: (db: Tx) => Promise<T>): Promise<T> {
  const guild = await requireGuild();
  return withGuild(guild.id, fn);
}
