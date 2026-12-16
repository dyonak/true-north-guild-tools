import type { Metadata } from "next";
import Link from "next/link";
import { getViewer } from "@/lib/viewer";
import { getSite } from "@/lib/site";
import { NavLink } from "@/components/NavLink";
import { adminHome } from "@/components/AdminTabs";
import { signOut } from "@/auth";
import "./globals.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const site = await getSite();
  if (site.kind === "guild") {
    return { title: `${site.guild.name} Guild`, description: `Roster, events, and DKP for ${site.guild.name}` };
  }
  return { title: "DKPHall", description: "Roster, events, and DKP for Monsters & Memories guilds" };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const site = await getSite();
  if (site.kind !== "guild") {
    // The DKPHall landing and account pages arrive in the next phase.
    return (
      <html lang="en">
        <body>
          <main>
            <div className="center">
              {site.kind === "platform" ? (
                <>
                  <h1>DKPHall</h1>
                  <p className="muted">Roster, events, and DKP for Monsters &amp; Memories guilds. Coming soon.</p>
                </>
              ) : (
                <>
                  <h1>No guild here</h1>
                  <p className="muted">There is no guild site at {site.host}.</p>
                </>
              )}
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
              </>
            ) : null}
            {viewer && a && (a.isOfficer || viewer.canManageBackups) ? (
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
