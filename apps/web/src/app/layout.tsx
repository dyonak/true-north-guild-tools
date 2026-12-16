import type { Metadata } from "next";
import Link from "next/link";
import { getViewer } from "@/lib/viewer";
import { NavLink } from "@/components/NavLink";
import { adminHome } from "@/components/AdminTabs";
import { signOut } from "@/auth";
import "./globals.css";

export const metadata: Metadata = { title: "True North Guild", description: "Roster, events, and DKP for True North" };
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const viewer = await getViewer();
  const a = viewer?.access;
  return (
    <html lang="en">
      <body>
        <header className="top">
          <Link href="/" className="brand">True North</Link>
          <nav>
            {a?.isGuildMember ? (
              <>
                <NavLink href="/characters">My characters</NavLink>
                <NavLink href="/roster" match={["/roster", "/members"]}>Roster</NavLink>
              </>
            ) : null}
            {a?.isOfficer ? (
              <NavLink href="/audit" lock="officer">Audit log</NavLink>
            ) : null}
            {a && (a.isOfficer || a.canManageSystem) ? (
              <NavLink href={adminHome(a)} match={["/admin"]} lock={a.isOfficer ? "officer" : "leader"}>Admin</NavLink>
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
