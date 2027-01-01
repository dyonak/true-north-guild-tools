import Link from "next/link";
import {
  allAttendance,
  allBalances,
  cleanOriginalOwner,
  computeAccess,
  dkpVisible,
  featureEnabled,
  formatDate,
  isMissing,
  lastSeenAt,
  levelLabel,
  listCatalog,
  listGearSetTags,
  MISSING_MONTHS,
  missingCutoff,
  rosterCharacterDetails,
  rosterMembers,
  rosterTrackingStart,
  searchRoster,
  type Access,
} from "@tn/core";
import { RosterTable } from "@/components/RosterTable";
import { scoped } from "@/lib/site";
import { requireMember } from "@/lib/viewer";

type SP = Record<string, string | string[] | undefined>;
const num = (v: string | string[] | undefined) => {
  const n = Number(Array.isArray(v) ? v[0] : v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};
const s = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** Seniority for sorting the Role column: Guild Leader first, then Guild Admin, Officer, Recruiter, Member, Applicant. */
function roleRank(access: Access) {
  if (access.isGuildLeader) return 6;
  if (access.isGuildAdmin) return 5;
  return { officer: 4, recruiter: 3, member: 2, applicant: 1 }[access.level as string] ?? 0;
}

export default async function Roster({ searchParams }: { searchParams: Promise<SP> }) {
  const viewer = await requireMember();
  const settings = viewer.guild.settings;
  const showDkp = dkpVisible(viewer.guild, viewer.access);
  const itemsOn = featureEnabled(settings, "items", viewer.access);
  const gearOn = featureEnabled(settings, "gearSets", viewer.access);
  const tz = viewer.guild.timezone;
  // Officer Roster Reports: officers and up (a lowered "view as" role hides them).
  const officer = viewer.access.isOfficer;
  const now = new Date();
  const sp = await searchParams;
  const filters = {
    classId: num(sp.classId),
    raceId: num(sp.raceId),
    minLevel: num(sp.minLevel),
    maxLevel: num(sp.maxLevel),
    skillId: num(sp.skillId),
    minSkill: num(sp.minSkill),
    includeDeparted: s(sp.departed) === "1",
  };
  // Filters that are about characters: they open the Characters view, and the Members view lists only their players.
  const filtered = !!(filters.classId || filters.raceId || filters.minLevel || filters.maxLevel || filters.skillId);
  const view = s(sp.view) === "characters" ? "characters" : s(sp.view) === "members" ? "members" : filtered ? "characters" : "members";
  const { catalog, rows, memberRows, balances, attendance, details, gearSets, trackingStart } = await scoped(async (db) => {
    const [catalog, found, memberRows, balances, attendance, trackingStart] = await Promise.all([
      listCatalog(db),
      searchRoster(db, filters),
      rosterMembers(db, { includeDeparted: filters.includeDeparted }),
      showDkp ? allBalances(db) : null,
      showDkp ? allAttendance(db) : null,
      officer ? rosterTrackingStart(db) : null,
    ]);
    // By character name, unless a tradeskill filter put the highest values first.
    const rows = filters.skillId ? found : [...found].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    const ids = rows.map((r) => r.id);
    const [details, gearSets] = await Promise.all([rosterCharacterDetails(db, ids), gearOn ? listGearSetTags(db, ids) : null]);
    return { catalog, rows, memberRows, balances, attendance, details, gearSets, trackingStart };
  });
  const namesByMember = new Map<string, string[]>();
  for (const r of rows) namesByMember.set(r.memberId, [...(namesByMember.get(r.memberId) ?? []), r.name]);

  // The reports: active members holding Applicant or a higher guild role.
  const ranked = memberRows
    .filter((m) => m.status === "active")
    .map((m) => ({ m, rank: roleRank(computeAccess(m.discordId, m.roles, settings, { inServer: m.inServer })) }))
    .filter((x) => x.rank > 0)
    .map((x) => x.m);
  const cutoff = missingCutoff(now);
  // Until the bot has been recording for the whole period, it can't know about anything earlier.
  const coveredFrom = trackingStart ? new Date(trackingStart.getTime() + (now.getTime() - cutoff.getTime())) : null;
  const reports = officer
    ? {
        zero: {
          ids: ranked.filter((m) => m.characterCount === 0).map((m) => m.discordId),
          description: "Active members who hold the Applicant role or higher in Discord and have no characters on the roster.",
        },
        missing: {
          ids: ranked.filter((m) => isMissing(m, now)).map((m) => m.discordId),
          description:
            `Active members who hold the Applicant role or higher in Discord and have not been seen in ${MISSING_MONTHS} months, since ${formatDate(cutoff, tz)}. ` +
            "Seen means a message in Discord that the bot can read, or being on an attendance check at a raid. Either one counts. " +
            `A member the bot has never seen is listed once it has tracked them for ${MISSING_MONTHS} months.` +
            (trackingStart && coveredFrom && coveredFrom > now
              ? ` The bot only started recording on ${formatDate(trackingStart, tz)}, so expect this report to be empty until ${formatDate(coveredFrom, tz)}.`
              : ""),
        },
      }
    : undefined;

  const reportIds = new Set(reports ? [...reports.zero.ids, ...reports.missing.ids] : []);

  return (
    <>
      <h1>Roster</h1>
      <form id="roster-filters" className="panel row" method="get">
        <label>
          Class
          <select name="classId" defaultValue={filters.classId ?? ""}>
            <option value="">Any</option>
            {catalog.classes.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </label>
        <label>
          Race
          <select name="raceId" defaultValue={filters.raceId ?? ""}>
            <option value="">Any</option>
            {catalog.races.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </label>
        <label>
          Level from
          <input name="minLevel" type="number" min={1} max={60} defaultValue={filters.minLevel ?? ""} />
        </label>
        <label>
          to
          <input name="maxLevel" type="number" min={1} max={60} defaultValue={filters.maxLevel ?? ""} />
        </label>
        <label>
          Skill
          <select name="skillId" defaultValue={filters.skillId ?? ""}>
            <option value="">Any</option>
            {catalog.skills.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </label>
        <label>
          at least
          <input name="minSkill" type="number" min={0} max={300} defaultValue={filters.minSkill ?? ""} />
        </label>
        <label style={{ flexDirection: "row", alignItems: "center" }}>
          <input type="checkbox" name="departed" value="1" defaultChecked={filters.includeDeparted} /> Include departed
        </label>
        <button>Filter</button>
        <Link href="/roster" className="small">Clear</Link>
      </form>
      <RosterTable
        formId="roster-filters"
        initialView={view}
        initialQuery={s(sp.q)}
        truncated={rows.length === 1000}
        showDkp={showDkp}
        attendanceEvents={attendance?.total}
        skillId={filters.skillId}
        reports={reports}
        initialReport={officer && (s(sp.report) === "zero" || s(sp.report) === "missing") ? (s(sp.report) as "zero" | "missing") : null}
        members={memberRows
          .filter((m) => !filtered || namesByMember.has(m.discordId) || reportIds.has(m.discordId))
          .map((m) => {
            const access = computeAccess(m.discordId, m.roles, settings, { inServer: m.inServer });
            const rank = roleRank(access);
            const p = m.lastPurchase;
            return {
              id: m.discordId,
              name: m.displayName,
              username: m.username,
              departed: m.status === "departed",
              role: rank ? levelLabel(access) : null,
              roleRank: rank,
              characterNames: namesByMember.get(m.discordId) ?? [],
              reportOnly: filtered && !namesByMember.has(m.discordId),
              ...(officer ? { lastSeen: { label: lastSeenAt(m) ? formatDate(lastSeenAt(m), tz) : "Never", at: lastSeenAt(m)?.getTime() ?? null } } : {}),
              ...(balances && attendance
                ? {
                    dkp: balances.byMember.get(m.discordId)?.balance ?? 0,
                    attended: attendance.byMember.get(m.discordId)?.attended ?? 0,
                    attendance: attendance.byMember.get(m.discordId)?.percent ?? (attendance.total ? 0 : null),
                    lastPurchase: p
                      ? {
                          name: p.name,
                          href: p.itemId !== null && itemsOn ? `/items/${p.itemId}` : p.url,
                          external: !(p.itemId !== null && itemsOn),
                          cost: p.cost,
                          date: formatDate(p.at, tz),
                          at: p.at.getTime(),
                        }
                      : null,
                  }
                : {}),
            };
          })}
        characters={rows.map((r) => {
          const owner = cleanOriginalOwner(r.originalOwner);
          const isCurrentPlayer = !!owner && [r.memberUsername, r.memberName].some((n) => n?.toLowerCase() === owner.toLowerCase());
          return {
            id: r.id,
            name: r.name,
            originalOwner: isCurrentPlayer ? null : owner,
            level: r.level,
            raceName: r.raceName,
            className: r.className,
            memberId: r.memberId,
            memberName: r.memberName,
            memberUsername: r.memberUsername,
            memberDeparted: r.memberStatus === "departed",
            keys: details.get(r.id)?.keys ?? [],
            skills: details.get(r.id)?.skills ?? [],
            ...(gearSets ? { gearSets: gearSets.get(r.id) ?? [] } : {}),
          };
        })}
      />
    </>
  );
}
