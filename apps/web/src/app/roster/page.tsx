import Link from "next/link";
import {
  allAttendance,
  allBalances,
  cleanOriginalOwner,
  computeAccess,
  dkpVisible,
  featureEnabled,
  formatDate,
  levelLabel,
  listCatalog,
  listGearSetTags,
  rosterCharacterDetails,
  rosterMembers,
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
  const { catalog, rows, memberRows, balances, attendance, details, gearSets } = await scoped(async (db) => {
    const [catalog, found, memberRows, balances, attendance] = await Promise.all([
      listCatalog(db),
      searchRoster(db, filters),
      rosterMembers(db, { includeDeparted: filters.includeDeparted }),
      showDkp ? allBalances(db) : null,
      showDkp ? allAttendance(db) : null,
    ]);
    // By character name, unless a tradeskill filter put the highest values first.
    const rows = filters.skillId ? found : [...found].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    const ids = rows.map((r) => r.id);
    const [details, gearSets] = await Promise.all([rosterCharacterDetails(db, ids), gearOn ? listGearSetTags(db, ids) : null]);
    return { catalog, rows, memberRows, balances, attendance, details, gearSets };
  });
  const namesByMember = new Map<string, string[]>();
  for (const r of rows) namesByMember.set(r.memberId, [...(namesByMember.get(r.memberId) ?? []), r.name]);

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
        members={memberRows
          .filter((m) => !filtered || namesByMember.has(m.discordId))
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
