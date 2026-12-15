import Link from "next/link";
import { loadConfig } from "@tn/config";
import { durationSince, listMembers, timeAgo } from "@tn/core";
import { getDb } from "@tn/db";
import { requireMember } from "@/lib/viewer";

type SP = Record<string, string | string[] | undefined>;

export default async function Members({ searchParams }: { searchParams: Promise<SP> }) {
  await requireMember();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : "";
  const includeDeparted = sp.departed === "1";
  const rows = await listMembers(getDb(), { q, includeDeparted });
  const config = loadConfig();
  return (
    <>
      <h1>Members</h1>
      <form className="panel row" method="get">
        <label>
          Name
          <input name="q" defaultValue={q} placeholder="Discord name or handle" />
        </label>
        <label style={{ flexDirection: "row", alignItems: "center" }}>
          <input type="checkbox" name="departed" value="1" defaultChecked={includeDeparted} /> Include departed
        </label>
        <button>Filter</button>
      </form>
      <p className="muted small">{rows.length} members</p>
      <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>Member</th>
              <th>Roles</th>
              <th>In guild</th>
              <th>Last seen</th>
              <th>Characters</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.discordId}>
                <td>
                  <Link href={`/members/${m.discordId}`}>{m.displayName}</Link>{" "}
                  <span className="muted small">@{m.username}</span>
                </td>
                <td>
                  {config.discord.guildLeaders.includes(m.discordId) ? <span className="badge officer">Guild Leader</span> : null}
                  {m.roles.map((r) => (
                    <span key={r} className={`badge ${r === "officer" ? "officer" : ""}`}>{r}</span>
                  ))}
                  {m.status === "departed" ? <span className="badge departed">departed</span> : null}
                </td>
                <td>{durationSince(m.guildJoinedAt ?? m.discordJoinedAt)}</td>
                <td>{timeAgo(m.lastMessageAt)}</td>
                <td>{m.characterCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
