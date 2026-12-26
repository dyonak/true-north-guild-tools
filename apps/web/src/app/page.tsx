import Link from "next/link";
import { count, eq, and, isNull } from "drizzle-orm";
import { characters, classes, members, races } from "@tn/db";
import { PieChart } from "@/components/PieChart";
import { DiscordGuide } from "@/components/DiscordGuide";
import { featureEnabled } from "@tn/core";
import { signIn } from "@/auth";
import { headers } from "next/headers";
import { loadConfig } from "@tn/config";
import { platformUrl, publicHost } from "@tn/db";
import { Landing } from "@/components/Landing";
import { getAccount } from "@/lib/account";
import { getViewer, systemHome } from "@/lib/viewer";
import { getSite, scoped } from "@/lib/site";

type SP = Record<string, string | string[] | undefined>;

export default async function Home({ searchParams }: { searchParams: Promise<SP> }) {
  const site = await getSite();
  if (site.kind === "platform") return <Landing loggedIn={!!(await getAccount())} />;
  if (site.kind !== "guild") return null;
  const guild = site.guild;
  const viewer = await getViewer();
  if (!viewer) {
    const central = platformUrl(loadConfig());
    const h = await headers();
    const host = publicHost((name) => h.get(name));
    const loginState = (await searchParams).login;
    return (
      <div className="center">
        <h1>{guild.name} Guild Tools</h1>
        <p className="muted">Roster and events for {guild.name} in Monsters &amp; Memories.</p>
        <p className="muted home-about">
          The private site of the {guild.name} guild. Members log in with Discord to keep their characters on the guild
          roster, sign up for raids and events, and follow raid attendance, DKP and loot history. Officers use it to
          run events and keep the guild&apos;s records, which are backed up every night.
        </p>
        {loginState === "expired" ? <p className="msg error">That login link expired. Try again.</p> : null}
        {loginState === "failed" ? (
          <p className="msg error">
            That login didn&apos;t finish. Try again, and finish it in the same browser you started in.
          </p>
        ) : null}
        {central && !site.directLogin ? (
          // Many guilds: log in once on the DKPHall site, which sends you back here.
          // Custom domains with direct login run the Discord login themselves.
          <a className="button discord" href={`${central}/login?${new URLSearchParams({ site: host, next: "/" })}`}>
            Log in with Discord
          </a>
        ) : (
          <form
            action={async () => {
              "use server";
              await signIn("discord", { redirectTo: "/" });
            }}
          >
            <button className="discord">Log in with Discord</button>
          </form>
        )}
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
      <DiscordGuide showEvents={featureEnabled(guild.settings, "events", viewer.access)} showDkp={featureEnabled(guild.settings, "dkp", viewer.access)} showTimers={featureEnabled(guild.settings, "timers", viewer.access)} />
    </>
  );
}
