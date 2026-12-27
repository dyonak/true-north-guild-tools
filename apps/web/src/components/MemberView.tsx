import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { computeAccess, dkpVisible, featureEnabled, memberDkp, memberActivity, memberTransactions, durationSince, formatDate, levelLabel, listCatalog, listGearSetTags, listMembers, memberSummary, timeAgo } from "@tn/core";
import { roleHistory } from "@tn/db";
import { scoped } from "@/lib/site";
import { ActionForm, Submit } from "@/components/ActionForm";
import { AddCharacterForm, CharacterCards } from "@/components/CharacterCards";
import { DkpTransactions, ItemName } from "@/components/DkpTransactions";
import { Lock } from "@/components/Lock";
import type { Viewer } from "@/lib/viewer";
import { updateMemberAction } from "@/app/members/[id]/actions";

/**
 * Everything about one member: guild info, characters, points, and history.
 * Shared by the roster's member page and My characters, so both always match.
 * What shows depends on the viewer's access. `missing` renders when the
 * member isn't on record.
 */
export async function MemberView({
  viewer,
  id,
  title,
  historyPage,
  missing,
}: {
  viewer: Viewer;
  id: string;
  /** Page heading, shown before the member's name. Defaults to the name itself. */
  title?: string;
  /** Page of the full DKP history to show; without it, the recent transactions. */
  historyPage?: number;
  missing: () => React.ReactNode;
}) {
  const isOfficer = viewer.access.isOfficer;
  const showDkp = dkpVisible(viewer.guild, viewer.access);
  const eventsOn = featureEnabled(viewer.guild.settings, "events", viewer.access);
  const itemsOn = featureEnabled(viewer.guild.settings, "items", viewer.access);
  const gearOn = featureEnabled(viewer.guild.settings, "gearSets", viewer.access);
  const data = await scoped(async (db) => {
    const summary = await memberSummary(db, id);
    if (!summary) return null;
    const [catalog, memberOptions, history, dkp, activity, transactions] = await Promise.all([
      listCatalog(db),
      isOfficer ? listMembers(db, { includeDeparted: true }) : Promise.resolve([]),
      isOfficer ? db.select().from(roleHistory).where(eq(roleHistory.memberId, id)).orderBy(desc(roleHistory.id)).limit(50) : Promise.resolve([]),
      showDkp ? memberDkp(db, id) : Promise.resolve(null),
      showDkp ? memberActivity(db, id) : Promise.resolve(null),
      showDkp ? memberTransactions(db, viewer.guild.settings, id, { page: historyPage }) : Promise.resolve(null),
    ]);
    const gearSets = gearOn ? await listGearSetTags(db, summary.characters.map((c) => c.id)) : undefined;
    return { summary, catalog, memberOptions, history, dkp, activity, transactions, gearSets };
  });
  if (!data) return missing();
  const { summary, catalog, memberOptions, history, dkp, activity, transactions, gearSets } = data;
  const pooled = viewer.guild.settings.dkp.spending === "pooled";
  const { member, characters, guildStart } = summary;
  const tz = viewer.guild.timezone;
  const isSelf = viewer.discordId === id;
  const canEdit = isOfficer || isSelf;
  const access = computeAccess(member.discordId, member.roles, viewer.guild.settings, { inServer: member.inServer });

  return (
    <>
      <h1>
        {title ?? member.displayName}{" "}
        <span className="muted small">
          {title ? `${member.displayName} ` : ""}@{member.username}
        </span>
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
        </div>
        {isOfficer ? (
          <ActionForm action={updateMemberAction} className="panel">
            <input type="hidden" name="discordId" value={member.discordId} />
            <h3 style={{ margin: 0 }}>
              Officer <Lock level="officer" />
            </h3>
            <p className="muted small" style={{ margin: "0 0 0.75rem" }}>
              Visible to Officers+ only
            </p>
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
      {isSelf ? (
        <AddCharacterForm catalog={catalog} />
      ) : isOfficer ? (
        <AddCharacterForm catalog={catalog} memberId={member.discordId} memberName={member.displayName} />
      ) : null}
      <CharacterCards
        characters={characters}
        catalog={catalog}
        canEdit={canEdit}
        isOfficer={isOfficer}
        memberOptions={memberOptions.map((m) => ({ discordId: m.discordId, displayName: m.displayName }))}
        gearSets={gearSets}
      />

      {dkp && activity && transactions ? (
        <>
          <h2>DKP</h2>
          <div className="grid-3">
            <div className="panel">
              <h3 style={{ marginTop: 0 }}>Total to spend</h3>
              <p>
                <span className="big-number">{dkp.total.balance}</span>{" "}
                <span className="muted">{pooled ? "pooled across all characters" : "in total across all characters"}</span>
              </p>
              <p className="muted small">
                Earned {dkp.total.earned} · Spent {dkp.total.spent}
              </p>
              {dkp.characters.length ? (
                <table>
                  <thead>
                    <tr>
                      <th>Character</th>
                      <th className="dkp-amount">Earned</th>
                      <th className="dkp-amount">Spent</th>
                      <th className="dkp-amount">{pooled ? "Net" : "Balance"}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dkp.characters.map((c) => (
                      <tr key={c.id}>
                        <td>{c.name}</td>
                        <td className="dkp-amount">{c.earned}</td>
                        <td className="dkp-amount">{c.spent}</td>
                        <td className={`dkp-amount${c.balance < 0 ? " dkp-neg" : ""}`}>{c.balance}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
              <p className="muted small">
                {pooled ? "Each character earns its own; spending comes from the member's total." : "Each character spends only what it earned."}
              </p>
            </div>
            <div className="panel">
              <h3 style={{ marginTop: 0 }}>Attendance</h3>
              <p>
                <span className="big-number">{activity.percent === null ? "—" : `${activity.percent}%`}</span>{" "}
                <span className="muted">
                  of events in the last {activity.days} days{activity.total ? ` (${activity.attended} of ${activity.total})` : ""}
                </span>
              </p>
              <h4>Recent events</h4>
              {activity.recentEvents.length ? (
                <table>
                  <tbody>
                    {activity.recentEvents.map((e) => (
                      <tr key={e.id}>
                        <td>
                          {eventsOn ? <Link href={`/schedule/${e.id}`}>{e.title}</Link> : e.title}
                          {e.typeName ? <div className="muted small">{e.typeName}</div> : null}
                        </td>
                        <td className="muted small nowrap">{formatDate(e.startAt, tz)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="muted">No events attended yet.</p>
              )}
            </div>
            <div className="panel">
              <h3 style={{ marginTop: 0 }}>Recent items</h3>
              {activity.recentLoot.length ? (
                <table>
                  <tbody>
                    {activity.recentLoot.map((l) => (
                      <tr key={l.id}>
                        <td>
                          <ItemName name={l.name} itemId={l.itemId} url={l.url} itemsOn={itemsOn} />
                          <div className="muted small">
                            {l.characterName ? `${l.characterName} · ` : ""}
                            {formatDate(l.createdAt, tz)}
                          </div>
                        </td>
                        <td className="dkp-amount nowrap">{l.cost !== null ? `${l.cost} DKP` : <span className="muted">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="muted">No items won yet.</p>
              )}
            </div>
          </div>
          <DkpTransactions data={transactions} viewer={viewer} />
        </>
      ) : null}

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
