import type { Metadata } from "next";
import Link from "next/link";
import { getViewer } from "@/lib/viewer";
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
                <Link href="/characters">My characters</Link>
                <Link href="/roster">Roster</Link>
                <Link href="/members">Members</Link>
              </>
            ) : null}
            {a?.isOfficer ? (
              <>
                <Link href="/admin/catalog">Classes &amp; skills</Link>
                <Link href="/admin/import">Import</Link>
                <Link href="/admin/audit">Audit log</Link>
              </>
            ) : null}
            {a?.canManageSystem ? <Link href="/admin/system">Backups &amp; settings</Link> : null}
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
