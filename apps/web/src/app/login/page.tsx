import { redirect, notFound } from "next/navigation";
import { loadConfig } from "@tn/config";
import { platformDb, resolveHost } from "@tn/db";
import { signIn } from "@/auth";
import { getAccount } from "@/lib/account";
import { cleanSiteHost, safeNext } from "@/lib/handoff";
import { getSite } from "@/lib/site";

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** DKPHall site: the one Discord login for every guild. */
export default async function LoginPage({ searchParams }: { searchParams: Promise<SP> }) {
  if ((await getSite()).kind !== "platform") notFound();
  const sp = await searchParams;
  const site = cleanSiteHost(one(sp.site));
  const next = safeNext(one(sp.next));
  const target = site ? await resolveHost(platformDb(), site, loadConfig().platform) : null;
  const guildName = target?.kind === "guild" ? target.guild.name : null;
  const after = guildName ? `/api/handoff?${new URLSearchParams({ site: site!, next })}` : "/account";

  if (await getAccount()) redirect(after);

  return (
    <div className="center">
      <h1>Log in to {guildName ?? "DKPHall"}</h1>
      <p className="muted">
        {guildName
          ? `You'll log in with Discord here once, then go straight back to ${guildName}.`
          : "Log in with Discord to see your guilds."}
      </p>
      <form
        action={async () => {
          "use server";
          await signIn("discord", { redirectTo: after });
        }}
      >
        <button className="discord">Log in with Discord</button>
      </form>
    </div>
  );
}
