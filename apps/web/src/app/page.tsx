import Link from "next/link";
import { count, eq, and } from "drizzle-orm";
import { characters, getDb, members } from "@tn/db";
import { signIn } from "@/auth";
import { getViewer } from "@/lib/viewer";

export default async function Home() {
  const viewer = await getViewer();
  if (!viewer) {
    return (
      <div className="center">
        <h1>True North Guild Tools</h1>
        <p className="muted">Roster, events, and DKP for True North in Monsters &amp; Memories.</p>
        <form
          action={async () => {
            "use server";
            await signIn("discord", { redirectTo: "/" });
          }}
        >
          <button className="discord">Log in with Discord</button>
        </form>
      </div>
    );
  }
  if (!viewer.access.isGuildMember) {
    return (
      <div className="center">
        <h1>Not a guild member</h1>
        <p className="muted">
          You&apos;re logged in as {viewer.name}, but you don&apos;t have the Applicant or Member role in the True North
          Discord server.
        </p>
        <p className="muted">If you just got a role, log out and back in.</p>
        {viewer.access.canManageSystem ? (
          <p>
            You&apos;re a Guild Admin: <Link href="/admin/system">open backups and settings</Link>.
          </p>
        ) : null}
      </div>
    );
  }

  const db = getDb();
  const [[mine], [activeMembers], [allChars]] = await Promise.all([
    db.select({ n: count() }).from(characters).where(eq(characters.memberId, viewer.discordId)),
    db.select({ n: count() }).from(members).where(eq(members.status, "active")),
    db
      .select({ n: count() })
      .from(characters)
      .innerJoin(members, eq(members.discordId, characters.memberId))
      .where(and(eq(members.status, "active"))),
  ]);

  return (
    <>
      <h1>Welcome, {viewer.name}</h1>
      <div className="grid">
        <div className="panel">
          <div className="stat">{mine?.n ?? 0}</div>
          <div className="muted">
            of your characters on the roster · <Link href="/characters">manage</Link>
          </div>
          {!mine?.n ? <p>Add your characters so officers know who you play.</p> : null}
        </div>
        <div className="panel">
          <div className="stat">{activeMembers?.n ?? 0}</div>
          <div className="muted">
            active members · <Link href="/members">browse</Link>
          </div>
        </div>
        <div className="panel">
          <div className="stat">{allChars?.n ?? 0}</div>
          <div className="muted">
            characters on the roster · <Link href="/roster">search</Link>
          </div>
        </div>
      </div>
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>In Discord</h2>
        <p className="muted">
          <code>/character add</code>, <code>/character edit</code>, <code>/character skill set</code>, and{" "}
          <code>/who name</code> work in any channel.
        </p>
      </div>
    </>
  );
}
