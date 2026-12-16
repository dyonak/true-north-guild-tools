import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { loadConfig } from "@tn/config";
import { platformDb, resolveHost, withGuild, type GuildContext, type HostTarget, type Tx } from "@tn/db";

/**
 * What this request's address serves: a guild's site, the DKPHall site, or
 * nothing. Without platform.baseDomain in config.yml it is always the home guild.
 */
export const getSite = cache(async (): Promise<HostTarget> => {
  const h = await headers();
  return resolveHost(platformDb(), h.get("host") ?? "", loadConfig().platform);
});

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
