import { ActionForm, Submit } from "@/components/ActionForm";
import {
  createCharacterAction,
  deleteCharacterAction,
  removeSkillAction,
  setSkillAction,
  updateCharacterAction,
} from "@/lib/character-actions";
import type { listCatalog, listMemberCharacters } from "@tn/core";

type Catalog = Awaited<ReturnType<typeof listCatalog>>;
type Char = Awaited<ReturnType<typeof listMemberCharacters>>[number];
type MemberOption = { discordId: string; displayName: string };

function ClassRaceLevel({ catalog, c }: { catalog: Catalog; c?: Partial<Char> }) {
  return (
    <>
      <label>
        Level
        <input name="level" type="number" min={1} max={100} defaultValue={c?.level ?? ""} />
      </label>
      <label>
        Class
        <select name="classId" defaultValue={c?.classId ?? ""}>
          <option value="">—</option>
          {catalog.classes.map((x) => (
            <option key={x.id} value={x.id}>{x.name}</option>
          ))}
        </select>
      </label>
      <label>
        Race
        <select name="raceId" defaultValue={c?.raceId ?? ""}>
          <option value="">—</option>
          {catalog.races.map((x) => (
            <option key={x.id} value={x.id}>{x.name}</option>
          ))}
        </select>
      </label>
    </>
  );
}

export function AddCharacterForm({ catalog, memberId }: { catalog: Catalog; memberId?: string }) {
  return (
    <ActionForm action={createCharacterAction} resetOnSuccess className="panel">
      <h2 style={{ marginTop: 0 }}>Add a character</h2>
      {memberId ? <input type="hidden" name="memberId" value={memberId} /> : null}
      <div className="row">
        <label>
          Name
          <input name="name" required maxLength={32} />
        </label>
        <ClassRaceLevel catalog={catalog} />
        <Submit>Add</Submit>
      </div>
    </ActionForm>
  );
}

export function CharacterCards({
  characters,
  catalog,
  canEdit,
  isOfficer,
  memberOptions,
}: {
  characters: Char[];
  catalog: Catalog;
  canEdit: boolean;
  isOfficer: boolean;
  memberOptions?: MemberOption[];
}) {
  if (!characters.length) return <p className="muted">No characters yet.</p>;
  return (
    <div className="chars">
      {characters.map((c) => (
        <div key={c.id} className="panel char">
          <h3>{c.name}</h3>
          <div className="muted small">
            {[c.level ? `Level ${c.level}` : "Level ?", c.raceName, c.className].filter(Boolean).join(" · ")}
            {c.originalOwner ? <> · originally {c.originalOwner}</> : null}
          </div>
          <ul className="skills">
            {c.skills.map((s) => (
              <li key={s.skillId}>
                {s.skillName} <strong>{s.value}</strong>
                {canEdit ? (
                  <ActionForm action={removeSkillAction}>
                    <input type="hidden" name="id" value={c.id} />
                    <input type="hidden" name="skillId" value={s.skillId} />
                    <button title={`Remove ${s.skillName}`}>×</button>
                  </ActionForm>
                ) : null}
              </li>
            ))}
            {!c.skills.length ? <li className="muted">No skills entered</li> : null}
          </ul>
          {canEdit ? (
            <>
              <ActionForm action={setSkillAction} resetOnSuccess>
                <input type="hidden" name="id" value={c.id} />
                <div className="row">
                  <label>
                    Skill
                    <select name="skillId" required defaultValue="">
                      <option value="" disabled>Pick a skill</option>
                      {(["crafting", "gathering", "refining", "utility"] as const).map((cat) => (
                        <optgroup key={cat} label={cat[0]!.toUpperCase() + cat.slice(1)}>
                          {catalog.skills
                            .filter((s) => s.category === cat)
                            .map((s) => (
                              <option key={s.id} value={s.id}>{s.name}</option>
                            ))}
                        </optgroup>
                      ))}
                    </select>
                  </label>
                  <label>
                    Value
                    <input name="value" type="number" min={0} max={1000} required />
                  </label>
                  <Submit className="secondary">Set skill</Submit>
                </div>
              </ActionForm>
              <details>
                <summary>Edit character</summary>
                <ActionForm action={updateCharacterAction}>
                  <input type="hidden" name="id" value={c.id} />
                  <div className="row">
                    <label>
                      Name
                      <input name="name" defaultValue={c.name} required maxLength={32} />
                    </label>
                    <ClassRaceLevel catalog={catalog} c={c} />
                  </div>
                  {isOfficer && memberOptions ? (
                    <div className="row" style={{ marginTop: "0.5rem" }}>
                      <label>
                        Current player
                        <select name="memberId" defaultValue={c.memberId}>
                          {memberOptions.map((m) => (
                            <option key={m.discordId} value={m.discordId}>{m.displayName}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Original owner (info only)
                        <input name="originalOwner" defaultValue={c.originalOwner ?? ""} />
                      </label>
                    </div>
                  ) : null}
                  <div className="row" style={{ marginTop: "0.5rem" }}>
                    <Submit>Save</Submit>
                  </div>
                </ActionForm>
                <ActionForm action={deleteCharacterAction} confirm={`Remove ${c.name} from the roster?`}>
                  <input type="hidden" name="id" value={c.id} />
                  <div className="row" style={{ marginTop: "0.5rem" }}>
                    <Submit className="danger small">Remove {c.name}</Submit>
                  </div>
                </ActionForm>
              </details>
            </>
          ) : null}
        </div>
      ))}
    </div>
  );
}
