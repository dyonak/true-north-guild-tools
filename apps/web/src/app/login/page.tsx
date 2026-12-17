import { cookies, headers } from "next/headers";
import { redirect, notFound } from "next/navigation";
import { loadConfig } from "@tn/config";
import { guildsForMember, normalizeHost, platformDb, platformUrl, publicHost, resolveHost } from "@tn/db";
import { signIn } from "@/auth";
import { getAccount } from "@/lib/account";
import { cleanSiteHost, safeNext } from "@/lib/handoff";
import { getSite } from "@/lib/site";

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** DKPHall site: the one Discord login for every guild. */
export default async function LoginPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  if ((await getSite()).kind !== "platform") {
    // A failed direct login on a guild's own domain.
    if (one(sp.error)) redirect("/?login=failed");
    notFound();
  }
  // Discord sends people back to platform.url, and the login cookies only exist
  // on the address the login started from, so start it there (e.g. not on www.).
  const home = platformUrl(loadConfig());
  const h = await headers();
  const host = normalizeHost(publicHost((name) => h.get(name)));
  if (home && host !== normalizeHost(new URL(home).host)) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (typeof one(v) === "string") qs.set(k, one(v)!);
    redirect(`${home}/login${qs.size ? `?${qs}` : ""}`);
  }
  // Auth.js sends failed logins here with ?error=... and no site, so fall back
  // to the guild this browser last started a login for.
  const error = one(sp.error);
  const last = error && !sp.site ? readLastLogin((await cookies()).get(LAST_LOGIN)?.value) : null;
  const site = cleanSiteHost(one(sp.site) ?? last?.site);
  const next = safeNext(one(sp.next) ?? last?.next);
  const target = site ? await resolveHost(platformDb(), site, loadConfig().platform) : null;
  const guildName = target?.kind === "guild" ? target.guild.name : null;
  const after = guildName ? `/api/handoff?${new URLSearchParams({ site: site!, next })}` : "/account";

  const account = await getAccount();
  if (account) {
    // A login that failed in this browser but found it already logged in here
    // (e.g. started in another browser): with only one guild, go straight to it.
    if (error && !guildName) {
      const mine = await guildsForMember(platformDb(), account.discordId, loadConfig());
      if (mine.length === 1) redirect(`/api/handoff?${new URLSearchParams({ site: new URL(mine[0]!.url).host, next })}`);
    }
    redirect(after);
  }
  const remember = JSON.stringify({ site: site ?? "", next });

  return (
    <div className="center">
      <h1>Log in to {guildName ?? "DKPHall"}</h1>
      {error && (
        <div className="panel">
          <p style={{ marginTop: 0 }}>
            <strong>That login didn&apos;t finish.</strong> Please try again.
          </p>
          <p className="muted small" style={{ marginBottom: 0 }}>
            This happens when Discord sends you back to a different browser than the one you started in, for
            example when a link opened inside the Discord app hands off to your phone&apos;s browser, or when the
            Discord page was left open for more than 15 minutes. Open this page in your normal browser and log in
            from there.
          </p>
        </div>
      )}
      <p className="muted">
        {guildName
          ? `You'll log in with Discord here once, then go straight back to ${guildName}.`
          : "Log in with Discord to see your guilds."}
      </p>
      <form
        action={async () => {
          "use server";
          (await cookies()).set(LAST_LOGIN, remember, { httpOnly: true, sameSite: "lax", secure: true, maxAge: 3600, path: "/login" });
          await signIn("discord", { redirectTo: after });
        }}
      >
        <button className="discord">Log in with Discord</button>
      </form>
    </div>
  );
}

const LAST_LOGIN = "dkp-last-login";

function readLastLogin(raw: string | undefined): { site?: string; next?: string } | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object") return null;
    const o = v as Record<string, unknown>;
    return {
      site: typeof o.site === "string" && o.site ? o.site : undefined,
      next: typeof o.next === "string" ? o.next : undefined,
    };
  } catch {
    return null;
  }
}
