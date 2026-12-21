import type { Metadata } from "next";
import Link from "next/link";
import { getViewer } from "@/lib/viewer";
import { getSite } from "@/lib/site";
import { getAccount } from "@/lib/account";
import { endSession } from "@/lib/session";
import { redirect } from "next/navigation";
import { loadConfig } from "@tn/config";
import { isMultiGuild } from "@tn/db";
import { featureEnabled } from "@tn/core";
import { NavLink } from "@/components/NavLink";
import { adminHome } from "@/components/AdminTabs";
import { signOut } from "@/auth";
import "./globals.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const site = await getSite();
  if (site.kind === "guild") {
    return { title: `${site.guild.name} Guild`, description: `Roster and events for ${site.guild.name}` };
  }
  return { title: "DKPHall", description: "Roster, events, and DKP for multiplayer game guilds" };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const site = await getSite();
  // www./bare twin of a guild's registered domain: send visitors to the registered one.
  if (site.kind === "guild" && site.canonicalHost) redirect(`https://${site.canonicalHost}/`);
  if (site.kind === "platform") {
    const account = await getAccount();
    return (
      <html lang="en">
        <body>
          <header className="top">
            <Link href="/" className="brand">DKPHall</Link>
            <nav>
              <NavLink href="/#pricing">Pricing</NavLink>
              {account ? <NavLink href="/account">Your guilds</NavLink> : null}
            </nav>
            {account ? (
              <div className="me">
                {account.image ? <img src={account.image} alt="" /> : null}
                <span>{account.name}</span>
                <form
                  action={async () => {
                    "use server";
                    await signOut({ redirectTo: "/" });
                  }}
                >
                  <button className="secondary small">Log out</button>
                </form>
              </div>
            ) : (
              <Link href="/login" className="button small">Log in</Link>
            )}
          </header>
          <main>{children}</main>
        </body>
      </html>
    );
  }
  if (site.kind !== "guild") {
    return (
      <html lang="en">
        <body>
          <main>
            <div className="center">
              <h1>No guild here</h1>
              <p className="muted">There is no guild site at {site.host}.</p>
            </div>
          </main>
        </body>
      </html>
    );
  }
  const viewer = await getViewer();
  const a = viewer?.access;
  return (
    <html lang="en">
      <body>
        <header className="top">
          <Link href="/" className="brand">{site.guild.name}</Link>
          <nav>
            {a?.isGuildMember ? (
              <>
                <NavLink href="/characters">My characters</NavLink>
                <NavLink href="/roster" match={["/roster", "/members"]}>Roster</NavLink>
                {featureEnabled(site.guild.settings, "events", a) ? <NavLink href="/schedule">Events</NavLink> : null}
                {featureEnabled(site.guild.settings, "timers", a) ? <NavLink href="/timers">Timers</NavLink> : null}
                {featureEnabled(site.guild.settings, "items", a) ? <NavLink href="/items">Items</NavLink> : null}
              </>
            ) : null}
            {viewer && a && (a.isOfficer || a.canManageSystem || viewer.canManageBackups) ? (
              <NavLink href={adminHome(a, viewer.canManageBackups)} match={["/admin"]} lock={a.isOfficer ? "officer" : "leader"}>
                Admin
              </NavLink>
            ) : null}
          </nav>
          {viewer ? (
            <div className="me">
              {viewer.avatarUrl ? <img src={viewer.avatarUrl} alt="" /> : null}
              <span>
                {viewer.name} · {viewer.label}
              </span>
              <form
                action={async () => {
                  "use server";
                  // With many guilds, this site's session was set by the login handoff;
                  // clear it here. The DKPHall site login stays until you log out there.
                  if (isMultiGuild(loadConfig())) {
                    await endSession();
                    redirect("/");
                  }
                  await signOut({ redirectTo: "/" });
                }}
              >
                <button className="secondary small">Log out</button>
              </form>
            </div>
          ) : null}
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
