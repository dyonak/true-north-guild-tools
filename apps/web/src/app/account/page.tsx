import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { asc } from "drizzle-orm";
import { loadConfig } from "@tn/config";
import { guilds, guildSiteUrl, guildsForMember, platformDb, toGuildContext } from "@tn/db";
import { getAccount } from "@/lib/account";
import { getSite } from "@/lib/site";

const PLAN_LABEL: Record<string, string> = { free: "Free", roster_unlimited: "Roster Unlimited", lifetime: "Lifetime" };

/** DKPHall site: your guilds, with a link to each guild's site. */
export default async function AccountPage() {
  if ((await getSite()).kind !== "platform") notFound();
  const account = await getAccount();
  if (!account) redirect("/login");
  const config = loadConfig();
  const db = platformDb();
  const mine = await guildsForMember(db, account.discordId, config);
  const all = account.isSuperAdmin
    ? await Promise.all(
        (await db.select().from(guilds).orderBy(asc(guilds.id))).map(async (row) => {
          const g = toGuildContext(row);
          return { g, url: await guildSiteUrl(db, g, config) };
        }),
      )
    : [];

  return (
    <>
      <h1>Your guilds</h1>
      {mine.length ? (
        <div className="grid">
          {mine.map(({ guild, url, active, roles }) => (
            <div key={guild.id} className="panel">
              <h2 style={{ marginTop: 0 }}>{guild.name}</h2>
              <p className="muted small">
                {active ? roles.map((r) => r.charAt(0).toUpperCase() + r.slice(1)).join(", ") : "Not an active member"} ·{" "}
                {PLAN_LABEL[guild.plan] ?? guild.plan}
              </p>
              <a className="button" href={`${url}/`}>Open {new URL(url).host}</a>
            </div>
          ))}
        </div>
      ) : (
        <div className="panel">
          <p>You aren&apos;t on any guild&apos;s roster yet.</p>
          <p className="muted small">
            When your guild uses DKPHall, log in on its site once and it shows up here. Setting up a new guild opens soon.
          </p>
        </div>
      )}

      {account.isSuperAdmin ? (
        <>
          <h2>All guilds</h2>
          <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
            <table>
              <thead>
                <tr>
                  <th>Guild</th>
                  <th>Site</th>
                  <th>Plan</th>
                  <th>Status</th>
                  <th>Discord server</th>
                </tr>
              </thead>
              <tbody>
                {all.map(({ g, url }) => (
                  <tr key={g.id}>
                    <td>{g.name}</td>
                    <td><a href={`${url}/`}>{new URL(url).host}</a></td>
                    <td>{PLAN_LABEL[g.plan] ?? g.plan}</td>
                    <td>{g.status}</td>
                    <td className="small">{g.discordGuildId ?? "not set"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
      <p className="muted small">
        <Link href="/">DKPHall home</Link>
      </p>
    </>
  );
}
