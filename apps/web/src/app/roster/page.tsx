import Link from "next/link";
import { listCatalog, searchRoster } from "@tn/core";
import { getDb } from "@tn/db";
import { requireMember } from "@/lib/viewer";

type SP = Record<string, string | string[] | undefined>;
const num = (v: string | string[] | undefined) => {
  const n = Number(Array.isArray(v) ? v[0] : v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};
const s = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function Roster({ searchParams }: { searchParams: Promise<SP> }) {
  await requireMember();
  const sp = await searchParams;
  const db = getDb();
  const filters = {
    q: s(sp.q) || undefined,
    classId: num(sp.classId),
    raceId: num(sp.raceId),
    minLevel: num(sp.minLevel),
    maxLevel: num(sp.maxLevel),
    skillId: num(sp.skillId),
    minSkill: num(sp.minSkill),
    includeDeparted: s(sp.departed) === "1",
  };
  const [catalog, rows] = await Promise.all([listCatalog(db), searchRoster(db, filters)]);
  const skillName = filters.skillId ? catalog.skills.find((x) => x.id === filters.skillId)?.name : undefined;

  return (
    <>
      <h1>Roster</h1>
      <form className="panel row" method="get">
        <label>
          Name
          <input name="q" defaultValue={filters.q ?? ""} placeholder="Character or player" />
        </label>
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
          <input name="minLevel" type="number" min={1} max={100} defaultValue={filters.minLevel ?? ""} />
        </label>
        <label>
          to
          <input name="maxLevel" type="number" min={1} max={100} defaultValue={filters.maxLevel ?? ""} />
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
          <input name="minSkill" type="number" min={0} max={1000} defaultValue={filters.minSkill ?? ""} />
        </label>
        <label style={{ flexDirection: "row", alignItems: "center" }}>
          <input type="checkbox" name="departed" value="1" defaultChecked={filters.includeDeparted} /> Include departed
        </label>
        <button>Filter</button>
        <Link href="/roster" className="small">Clear</Link>
      </form>
      <p className="muted small">
        {rows.length} character{rows.length === 1 ? "" : "s"}
        {rows.length === 1000 ? " (first 1000 shown)" : ""}
      </p>
      <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>Character</th>
              <th>Level</th>
              <th>Class</th>
              <th>Race</th>
              {skillName ? <th>{skillName}</th> : null}
              <th>Player</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  {r.name}
                  {r.originalOwner ? <span className="muted small"> · orig. {r.originalOwner}</span> : null}
                </td>
                <td>{r.level ?? "—"}</td>
                <td>{r.className ?? "—"}</td>
                <td>{r.raceName ?? "—"}</td>
                {skillName ? <td>{r.skillValue ?? "—"}</td> : null}
                <td>
                  <Link href={`/members/${r.memberId}`}>{r.memberName}</Link>
                  {r.memberStatus === "departed" ? <span className="badge departed">departed</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
