import { loadConfig } from "@tn/config";
import { createLoginTicket, normalizeHost, platformDb, platformUrl, resolveHost } from "@tn/db";
import { getAccount } from "@/lib/account";
import { cleanSiteHost, redirectTo, safeNext } from "@/lib/handoff";
import { getSite } from "@/lib/site";

/**
 * DKPHall site: sends someone who is logged in here to a guild site with a
 * one-time ticket. Not logged in yet: to the login page first.
 */
export async function GET(req: Request) {
  if ((await getSite()).kind !== "platform") return new Response("Not found", { status: 404 });
  const config = loadConfig();
  const params = new URL(req.url).searchParams;
  const site = cleanSiteHost(params.get("site"));
  const next = safeNext(params.get("next"));
  if (!site) return redirectTo("/account");
  const target = await resolveHost(platformDb(), site, config.platform);
  if (target.kind !== "guild") return redirectTo("/account");

  const account = await getAccount();
  if (!account) return redirectTo(`/login?${new URLSearchParams({ site, next })}`);

  const ticket = createLoginTicket(
    { discordId: account.discordId, name: account.name, image: account.image, guildId: target.guild.id, host: normalizeHost(site) },
    config.web.authSecret,
  );
  const protocol = new URL(platformUrl(config)!).protocol;
  return redirectTo(`${protocol}//${site}/api/session/handoff?${new URLSearchParams({ ticket, next })}`);
}
