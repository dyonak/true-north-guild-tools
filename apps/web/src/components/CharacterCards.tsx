import { ActionForm, Submit } from "@/components/ActionForm";
import {
  AddSkillToggle,
  CharacterAutoSave,
  CharacterNameHeading,
  CharacterNameInput,
  OriginalOwnerField,
  SkillValueSelect,
} from "@/components/CharacterClient";
import { GearSetTags, NewGearSet } from "@/components/GearSetTags";
import { RaidIcon } from "@/components/RaidIcon";
import {
  addKeyAction,
  createCharacterAction,
  deleteCharacterAction,
  removeKeyAction,
  removeSkillAction,
  setSkillAction,
} from "@/lib/character-actions";
import { cleanOriginalOwner, type GearSetTag, type listCatalog, type listMemberCharacters } from "@tn/core";

type Catalog = Awaited<ReturnType<typeof listCatalog>>;
type Char = Awaited<ReturnType<typeof listMemberCharacters>>[number];
type MemberOption = { discordId: string; displayName: string };

const SKILL_CATEGORIES = ["crafting", "gathering", "refining", "utility"] as const;

export function AddCharacterForm({
  catalog,
  memberId,
  memberName,
}: {
  catalog: Catalog;
  /** Set when an officer adds a character for someone else. */
  memberId?: string;
  memberName?: string;
}) {
  return (
    <ActionForm action={createCharacterAction} resetOnSuccess className="panel">
      <h2 style={{ marginTop: 0 }}>Add a character</h2>
      {memberId ? <input type="hidden" name="memberId" value={memberId} /> : null}
      <div className="row">
        <CharacterNameInput />
        <label>
          Level
          <input name="level" type="number" min={1} max={60} defaultValue={1} required />
        </label>
        <label>
          Class
          <select name="classId" defaultValue="" required>
            <option value="" disabled>Pick a class</option>
            {catalog.classes.map((x) => (
              <option key={x.id} value={x.id}>{x.name}</option>
            ))}
          </select>
        </label>
        <label>
          Race
          <select name="raceId" defaultValue="" required>
            <option value="" disabled>Pick a race</option>
            {catalog.races.map((x) => (
              <option key={x.id} value={x.id}>{x.name}</option>
            ))}
          </select>
        </label>
        <OriginalOwnerField label={memberName ? `${memberName} is the original owner` : "I am the original owner"} />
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
  gearSets,
}: {
  characters: Char[];
  catalog: Catalog;
  canEdit: boolean;
  isOfficer: boolean;
  memberOptions?: MemberOption[];
  /** Each character's gear sets, when gear sets are on for the viewer. */
  gearSets?: Map<number, GearSetTag[]>;
}) {
  if (!characters.length) return <p className="muted">No characters yet.</p>;
  const classes = catalog.classes.map(({ id, name }) => ({ id, name }));
  const races = catalog.races.map(({ id, name }) => ({ id, name }));
  return (
    <div className="chars">
      {characters.map((c) => {
        const owner = cleanOriginalOwner(c.originalOwner);
        return (
          <div key={c.id} className="panel char">
            <div className="char-head">
              <CharacterNameHeading id={c.id} name={c.name} canEdit={canEdit} />
              {canEdit ? (
                <ActionForm action={deleteCharacterAction} confirm={`Remove ${c.name} from the roster?`}>
                  <input type="hidden" name="id" value={c.id} />
                  <button type="submit" className="link danger small" title={`Remove ${c.name} from the roster`}>
                    Remove
                  </button>
                </ActionForm>
              ) : null}
            </div>
            <div className="muted small">
              {[c.level ? `Level ${c.level}` : "Level ?", c.raceName, c.className].filter(Boolean).join(" · ")}
            </div>
            {owner ? <div className="muted small">Originally owned by {owner}</div> : null}

            {canEdit ? (
              <CharacterAutoSave
                key={c.id}
                id={c.id}
                level={c.level}
                classId={c.classId}
                raceId={c.raceId}
                classes={classes}
                races={races}
                officer={
                  isOfficer && memberOptions
                    ? { memberId: c.memberId, members: memberOptions, originalOwner: owner }
                    : undefined
                }
              />
            ) : null}

            <h4>Keys</h4>
            <ul className="skills">
              {c.keys.map((k) => (
                <li key={k.keyId} className={k.isRaid ? "raid" : undefined}>
                  {k.isRaid ? <RaidIcon /> : null}
                  {k.wikiUrl ? (
                    <a href={k.wikiUrl} target="_blank" rel="noopener noreferrer" title={k.description || `${k.keyName} on the wiki`}>
                      {k.keyName}
                    </a>
                  ) : (
                    <span title={k.description || undefined}>{k.keyName}</span>
                  )}
                  {canEdit ? (
                    <ActionForm action={removeKeyAction}>
                      <input type="hidden" name="id" value={c.id} />
                      <input type="hidden" name="keyId" value={k.keyId} />
                      <button title={`Remove ${k.keyName}`}>×</button>
                    </ActionForm>
                  ) : null}
                </li>
              ))}
              {!c.keys.length ? <li className="muted">No keys entered</li> : null}
            </ul>
            {canEdit && catalog.keys.some((k) => !c.keys.some((h) => h.keyId === k.id)) ? (
              <AddSkillToggle label="+ Add key">
                <ActionForm action={addKeyAction} resetOnSuccess>
                  <input type="hidden" name="id" value={c.id} />
                  <div className="row nowrap">
                    <select name="keyId" required defaultValue="" aria-label="Key">
                      <option value="" disabled>Pick a key</option>
                      {catalog.keys
                        .filter((k) => !c.keys.some((h) => h.keyId === k.id))
                        .map((k) => (
                          <option key={k.id} value={k.id} title={k.description || undefined}>{k.isRaid ? `⚔ ${k.name}` : k.name}</option>
                        ))}
                    </select>
                    <Submit className="secondary">Add</Submit>
                  </div>
                </ActionForm>
              </AddSkillToggle>
            ) : null}

            <h4>Tradeskills</h4>
            <ul className="skills">
              {c.skills.map((s) => (
                <li key={s.skillId}>
                  {s.skillName}{" "}
                  {canEdit ? (
                    <SkillValueSelect characterId={c.id} skillId={s.skillId} skillName={s.skillName} value={s.value} />
                  ) : (
                    <strong>{s.value}</strong>
                  )}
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
              <AddSkillToggle>
                <ActionForm action={setSkillAction} resetOnSuccess>
                  <input type="hidden" name="id" value={c.id} />
                  <div className="row nowrap">
                    <select name="skillId" required defaultValue="" aria-label="Skill">
                      <option value="" disabled>Pick a skill</option>
                      {SKILL_CATEGORIES.map((cat) => (
                        <optgroup key={cat} label={cat[0]!.toUpperCase() + cat.slice(1)}>
                          {catalog.skills
                            .filter((s) => s.category === cat)
                            .map((s) => (
                              <option key={s.id} value={s.id}>{s.name}</option>
                            ))}
                        </optgroup>
                      ))}
                    </select>
                    <input name="value" type="number" min={0} max={300} required placeholder="Value" aria-label="Skill value" />
                    <Submit className="secondary">Add</Submit>
                  </div>
                </ActionForm>
              </AddSkillToggle>
            ) : null}

            {gearSets ? (
              <>
                <h4>Gear Sets</h4>
                <GearSetTags characterId={c.id} sets={gearSets.get(c.id) ?? []} />
                {canEdit ? <NewGearSet characterId={c.id} /> : null}
              </>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
