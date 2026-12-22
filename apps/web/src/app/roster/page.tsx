import Link from "next/link";
import { allAttendance, allBalances, cleanOriginalOwner, dkpVisible, listCatalog, searchRoster } from "@tn/core";
import { RosterTable } from "@/components/RosterTable";
import { scoped } from "@/lib/site";
import { requireMember } from "@/lib/viewer";

type SP = Record<string, string | string[] | undefined>;
const num = (v: string | string[] | undefined) => {
  const n = Number(Array.isArray(v) ? v[0] : v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};
const s = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function Roster({ searchParams }: { searchParams: Promise<SP> }) {
  const viewer = await requireMember();
  const dkpMode = dkpVisible(viewer.guild, viewer.access) ? viewer.guild.settings.dkp.spending : null;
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
  const [catalog, rows, balances, attendance] = await scoped((db) => Promise.all([listCatalog(db), searchRoster(db, filters), dkpMode ? allBalances(db) : null, dkpMode === "pooled" ? allAttendance(db) : null]));
  const skillName = filters.skillId ? catalog.skills.find((x) => x.id === filters.skillId)?.name : undefined;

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
          skillName={skillName}
          formId="roster-filters"
          initialQuery={s(sp.q)}
          truncated={rows.length === 1000}
          dkpMode={dkpMode}
          attendanceEvents={attendance?.total}
          filtered={!!(filters.classId || filters.raceId || filters.minLevel || filters.maxLevel || filters.skillId)}
          rows={rows.map((r) => {
            const owner = cleanOriginalOwner(r.originalOwner);
            const isCurrentPlayer =
              !!owner && [r.memberUsername, r.memberName].some((n) => n?.toLowerCase() === owner.toLowerCase());
            return {
              id: r.id,
              name: r.name,
              level: r.level,
              className: r.className,
              raceName: r.raceName,
              skillValue: r.skillValue ?? null,
              memberId: r.memberId,
              memberName: r.memberName,
              memberUsername: r.memberUsername,
              memberDeparted: r.memberStatus === "departed",
              originalOwner: isCurrentPlayer ? null : owner,
              ...(attendance
                ? {
                    attended: attendance.byMember.get(r.memberId)?.attended ?? 0,
                    attendance: attendance.byMember.get(r.memberId)?.percent ?? (attendance.total ? 0 : null),
                  }
                : {}),
              ...(balances
                ? (() => {
                    const dkp = balances.byCharacter.get(r.id)?.balance ?? 0;
                    const memberDkp = balances.byMember.get(r.memberId)?.balance ?? 0;
                    return { dkp, memberDkp, dkpShown: dkpMode === "pooled" ? memberDkp : dkp };
                  })()
                : {}),
            };
          })}
        />
    </>
  );
}
