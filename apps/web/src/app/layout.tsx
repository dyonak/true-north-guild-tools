import type { Metadata } from "next";
import Link from "next/link";
import { getViewer } from "@/lib/viewer";
import { getSite } from "@/lib/site";
import { getAccount } from "@/lib/account";
import { endSession } from "@/lib/session";
import { clearViewAs } from "@/lib/view-as";
import { redirect } from "next/navigation";
import { loadConfig } from "@tn/config";
import { isMultiGuild } from "@tn/db";
import { featureEnabled, VIEW_AS_LABEL } from "@tn/core";
import { NavLink } from "@/components/NavLink";
import { ViewAsBar, ViewAsMenu } from "@/components/ViewAs";
import { adminHome } from "@/components/AdminTabs";
import { SiteFooter } from "@/components/Legal";
import { signOut } from "@/auth";
import "./globals.css";

export const dynamic = "force-dynamic";

/** How tall the header draws a guild's logo, in pixels (globals.css .brand-logo matches). */
const BRAND_LOGO_HEIGHT = 44;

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
  // Settings > Branding: a logo replaces the guild's name in the header.
  const logo = site.guild.settings.branding.logo;
  return (
    <html lang="en">
      <body>
        {viewer?.viewingAs ? <ViewAsBar label={VIEW_AS_LABEL[viewer.viewingAs]} /> : null}
        <header className="top">
          <Link href="/" className="brand">
            {logo ? (
              // Sized here so the header doesn't jump while the picture loads.
              <img
                className="brand-logo"
                src={`/api/guild-logo?v=${logo.version}`}
                alt={site.guild.name}
                width={Math.max(1, Math.round((BRAND_LOGO_HEIGHT * logo.width) / logo.height))}
                height={BRAND_LOGO_HEIGHT}
              />
            ) : (
              site.guild.name
            )}
          </Link>
          <nav>
            {a?.isGuildMember ? (
              <>
                <NavLink href="/characters">My characters</NavLink>
                <NavLink href="/roster" match={["/roster", "/members"]}>Roster</NavLink>
                {featureEnabled(site.guild.settings, "events", a) ? <NavLink href="/schedule">Schedule</NavLink> : null}
                {featureEnabled(site.guild.settings, "items", a) ? <NavLink href="/items">Items</NavLink> : null}
                {featureEnabled(site.guild.settings, "dkp", a) ? <NavLink href="/dkp">DKP Guide</NavLink> : null}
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
              {viewer.viewAsOptions.length ? (
                <ViewAsMenu options={viewer.viewAsOptions.map((r) => ({ value: r, label: VIEW_AS_LABEL[r] }))} current={viewer.viewingAs} />
              ) : null}
              <form
                action={async () => {
                  "use server";
                  await clearViewAs();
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
        <SiteFooter />
      </body>
    </html>
  );
}
