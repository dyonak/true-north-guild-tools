import Link from "next/link";
import { count, eq, and, isNull } from "drizzle-orm";
import { characters, classes, members, races } from "@tn/db";
import { PieChart } from "@/components/PieChart";
import { signIn } from "@/auth";
import { getViewer, systemHome } from "@/lib/viewer";
import { requireGuild, scoped } from "@/lib/site";

export default async function Home() {
  const guild = await requireGuild();
  const viewer = await getViewer();
  if (!viewer) {
    return (
      <div className="center">
        <h1>{guild.name} Guild Tools</h1>
        <p className="muted">Roster, events, and DKP for {guild.name} in Monsters &amp; Memories.</p>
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
          You&apos;re logged in as {viewer.name}, but you don&apos;t have the Applicant or Member role in the {guild.name}{" "}
          Discord server.
        </p>
        <p className="muted">If you just got a role, log out and back in.</p>
        {viewer.canManageBackups ? (
          <p>
            You&apos;re a Guild Admin: <Link href={systemHome(viewer)}>open Admin</Link>.
          </p>
        ) : null}
      </div>
    );
  }

  // Characters of active members, the same set the "characters on the roster" count uses.
  const [[mine], [activeMembers], [allChars], byClass, byRace, [noClass], [noRace]] = await scoped(async (db) => {
  const countActive = () =>
    db.select({ value: count() }).from(characters).innerJoin(members, eq(members.discordId, characters.memberId));
  return Promise.all([
    db.select({ n: count() }).from(characters).where(eq(characters.memberId, viewer.discordId)),
    db.select({ n: count() }).from(members).where(eq(members.status, "active")),
    db
      .select({ n: count() })
      .from(characters)
      .innerJoin(members, eq(members.discordId, characters.memberId))
      .where(and(eq(members.status, "active"))),
    db
      .select({ label: classes.name, value: count() })
      .from(characters)
      .innerJoin(members, eq(members.discordId, characters.memberId))
      .innerJoin(classes, eq(classes.id, characters.classId))
      .where(eq(members.status, "active"))
      .groupBy(classes.name),
    db
      .select({ label: races.name, value: count() })
      .from(characters)
      .innerJoin(members, eq(members.discordId, characters.memberId))
      .innerJoin(races, eq(races.id, characters.raceId))
      .where(eq(members.status, "active"))
      .groupBy(races.name),
    countActive().where(and(eq(members.status, "active"), isNull(characters.classId))),
    countActive().where(and(eq(members.status, "active"), isNull(characters.raceId))),
  ]);
  });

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
            active members · <Link href="/roster">roster</Link>
          </div>
        </div>
        <div className="panel">
          <div className="stat">{allChars?.n ?? 0}</div>
          <div className="muted">
            characters on the roster · <Link href="/roster">search</Link>
          </div>
        </div>
      </div>
      <div className="pie-grid">
        <div className="panel">
          <PieChart title="Classes" data={byClass} emptyText="No characters have a class yet." />
          {noClass?.value ? <p className="muted small pie-note">{noClass.value} without a class not shown.</p> : null}
        </div>
        <div className="panel">
          <PieChart title="Races" data={byRace} emptyText="No characters have a race yet." />
          {noRace?.value ? <p className="muted small pie-note">{noRace.value} without a race not shown.</p> : null}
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
