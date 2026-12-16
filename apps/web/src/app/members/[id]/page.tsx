import { notFound } from "next/navigation";
import { desc, eq } from "drizzle-orm";
import { computeAccess, durationSince, formatDate, levelLabel, listCatalog, listMembers, memberSummary, timeAgo } from "@tn/core";
import { roleHistory } from "@tn/db";
import { scoped } from "@/lib/site";
import { ActionForm, Submit } from "@/components/ActionForm";
import { AddCharacterForm, CharacterCards } from "@/components/CharacterCards";
import { requireMember } from "@/lib/viewer";
import { updateMemberAction } from "./actions";

export default async function MemberPage({ params }: { params: Promise<{ id: string }> }) {
  const viewer = await requireMember();
  const { id } = await params;
  const isOfficer = viewer.access.isOfficer;
  const data = await scoped(async (db) => {
    const summary = await memberSummary(db, id);
    if (!summary) return null;
    const [catalog, memberOptions, history] = await Promise.all([
      listCatalog(db),
      isOfficer ? listMembers(db, { includeDeparted: true }) : Promise.resolve([]),
      isOfficer ? db.select().from(roleHistory).where(eq(roleHistory.memberId, id)).orderBy(desc(roleHistory.id)).limit(50) : Promise.resolve([]),
    ]);
    return { summary, catalog, memberOptions, history };
  });
  if (!data) notFound();
  const { summary, catalog, memberOptions, history } = data;
  const { member, characters, guildStart } = summary;
  const tz = viewer.guild.timezone;
  const canEdit = isOfficer || viewer.discordId === id;
  const access = computeAccess(member.discordId, member.roles, viewer.guild.settings, { inServer: member.inServer });

  return (
    <>
      <h1>
        {member.displayName} <span className="muted small">@{member.username}</span>
      </h1>
      <div className="grid">
        <div className="panel">
          <div>
            <span className={`badge ${access.isOfficer ? "officer" : ""}`}>{levelLabel(access)}</span>
            {member.status === "departed" ? <span className="badge departed">departed</span> : null}
            {!member.inServer ? <span className="badge departed">left Discord</span> : null}
          </div>
          <p>
            In guild <strong>{durationSince(guildStart)}</strong>
            <span className="muted"> (since {formatDate(guildStart, tz)})</span>
            <br />
            Last seen in Discord: {timeAgo(member.lastMessageAt)}
          </p>
          <p className="muted small">DKP arrives in a later phase.</p>
        </div>
        {isOfficer ? (
          <ActionForm action={updateMemberAction} className="panel">
            <input type="hidden" name="discordId" value={member.discordId} />
            <div className="row">
              <label>
                Guild joined date
                <input type="date" name="guildJoinedAt" defaultValue={member.guildJoinedAt?.toISOString().slice(0, 10) ?? ""} />
              </label>
              <label>
                Status
                <select name="status" defaultValue={member.status}>
                  <option value="active">Active</option>
                  <option value="departed">Departed</option>
                </select>
              </label>
            </div>
            <label style={{ marginTop: "0.5rem" }}>
              Officer notes
              <textarea name="notes" defaultValue={member.notes ?? ""} />
            </label>
            <div className="row" style={{ marginTop: "0.5rem" }}>
              <Submit>Save member</Submit>
            </div>
          </ActionForm>
        ) : null}
      </div>

      <h2>Characters</h2>
      {isOfficer && viewer.discordId !== id ? <AddCharacterForm catalog={catalog} memberId={member.discordId} memberName={member.displayName} /> : null}
      <CharacterCards
        characters={characters}
        catalog={catalog}
        canEdit={canEdit}
        isOfficer={isOfficer}
        memberOptions={memberOptions.map((m) => ({ discordId: m.discordId, displayName: m.displayName }))}
      />

      {isOfficer && history.length ? (
        <>
          <h2>Role history</h2>
          <div className="panel" style={{ padding: 0 }}>
            <table>
              <thead>
                <tr>
                  <th>Role</th>
                  <th>Granted</th>
                  <th>Removed</th>
                  <th>Seen by</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td>{h.role}</td>
                    <td>{h.grantedAt ? formatDate(h.grantedAt, tz) : "before tracking began"}</td>
                    <td>{formatDate(h.removedAt, tz)}</td>
                    <td className="muted">{h.source.replace("_", " ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </>
  );
}
