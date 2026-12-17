import { featureEnabled, listCatalog, listClassGroups, listEventTypes, MAX_KEY_DESCRIPTION, type ClassGroup, type EventType } from "@tn/core";
import { scoped } from "@/lib/site";
import { ActionForm, Submit } from "@/components/ActionForm";
import { requireOfficer } from "@/lib/viewer";
import { RaidIcon } from "@/components/RaidIcon";
import { RoleSlotsFields } from "@/components/RoleSlotsFields";
import {
  addClassGroupAction,
  addEntryAction,
  addKeyEntryAction,
  saveEventTypeAction,
  setClassGroupAction,
  updateClassGroupAction,
  updateEntryAction,
  updateKeyEntryAction,
} from "./actions";

const CATS = ["crafting", "gathering", "refining", "utility"] as const;

type Entry = { id: number; name: string; active: boolean; category?: string };
type KeyEntry = { id: number; name: string; wikiUrl: string; description: string; isRaid: boolean; active: boolean };

function RetireButton({ action, id, active, kind }: { action: typeof updateEntryAction; id: number; active: boolean; kind?: string }) {
  return (
    <ActionForm action={action}>
      {kind ? <input type="hidden" name="kind" value={kind} /> : null}
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="active" value={active ? "0" : "1"} />
      {active ? <Submit className="secondary small">Retire</Submit> : <Submit className="small">Restore</Submit>}
    </ActionForm>
  );
}

function EntryRow({ kind, e }: { kind: string; e: Entry }) {
  return (
    <tr>
      <td>
        <ActionForm action={updateEntryAction}>
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="id" value={e.id} />
          <div className="row">
            <input name="name" defaultValue={e.name} aria-label="Name" />
            {kind === "skill" ? (
              <select name="category" defaultValue={e.category}>
                {CATS.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            ) : null}
            <Submit className="secondary small">Save</Submit>
          </div>
        </ActionForm>
      </td>
      <td>
        <RetireButton action={updateEntryAction} id={e.id} active={e.active} kind={kind} />
      </td>
    </tr>
  );
}

function Section({ title, kind, entries }: { title?: string; kind: string; entries: Entry[] }) {
  return (
    <div className="panel">
      {title ? <h3 style={{ marginTop: 0 }}>{title}</h3> : null}
      <ActionForm action={addEntryAction} resetOnSuccess>
        <input type="hidden" name="kind" value={kind} />
        <div className="row">
          <label>
            New {kind === "skill" ? "tradeskill" : kind}
            <input name="name" required maxLength={60} />
          </label>
          {kind === "skill" ? (
            <label>
              Category
              <select name="category" required defaultValue="crafting">
                {CATS.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </label>
          ) : null}
          <Submit>Add</Submit>
        </div>
      </ActionForm>
      <table style={{ marginTop: "0.75rem" }}>
        <tbody>
          {entries.map((e) => (
            <EntryRow key={e.id} kind={kind} e={e} />
          ))}
        </tbody>
      </table>
      <p className="muted small">Retired entries stay on existing characters but can&apos;t be picked for new ones.</p>
    </div>
  );
}

function KeyRow({ k }: { k: KeyEntry }) {
  return (
    <tr>
      <td>
        <ActionForm action={updateKeyEntryAction}>
          <input type="hidden" name="id" value={k.id} />
          <input type="hidden" name="fields" value="1" />
          <div className="row">
            <input name="name" defaultValue={k.name} aria-label="Key name" required maxLength={60} />
            <input name="wikiUrl" type="url" defaultValue={k.wikiUrl} aria-label="Wiki link" required className="wiki-url" />
            <label className="check">
              <input type="checkbox" name="isRaid" defaultChecked={k.isRaid} /> Raid key
            </label>
            <Submit className="secondary small">Save</Submit>
          </div>
          <input
            name="description"
            defaultValue={k.description}
            aria-label="Description"
            placeholder="Description (shown when hovering the key)"
            required
            maxLength={MAX_KEY_DESCRIPTION}
            className="key-desc"
          />
        </ActionForm>
      </td>
      <td className="nowrap">
        {k.isRaid ? <RaidIcon /> : null}{" "}
        <a href={k.wikiUrl} target="_blank" rel="noopener noreferrer" title={k.description || undefined}>{k.name}</a>
      </td>
      <td>
        <RetireButton action={updateKeyEntryAction} id={k.id} active={k.active} />
      </td>
    </tr>
  );
}

function KeysSection({ entries }: { entries: KeyEntry[] }) {
  return (
    <div className="panel">
      <ActionForm action={addKeyEntryAction} resetOnSuccess>
        <div className="row">
          <label>
            New key
            <input name="name" required maxLength={60} />
          </label>
          <label className="grow">
            Wiki link
            <input name="wikiUrl" type="url" required placeholder="https://monstersandmemories.wiki/..." />
          </label>
          <label className="check">
            <input type="checkbox" name="isRaid" /> Raid key
          </label>
          <Submit>Add</Submit>
        </div>
        <label className="key-desc">
          Description (shown when hovering the key)
          <input name="description" required maxLength={MAX_KEY_DESCRIPTION} />
        </label>
      </ActionForm>
      {entries.length ? (
        <table style={{ marginTop: "0.75rem" }}>
          <tbody>
            {entries.map((k) => (
              <KeyRow key={k.id} k={k} />
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">No keys yet.</p>
      )}
      <p className="muted small">
        Members add keys to their characters from My Characters. Raid keys show crossed swords. Retired keys stay on
        existing characters but can&apos;t be added to new ones.
      </p>
    </div>
  );
}

function GroupOp({ id, op, label, className = "secondary small" }: { id: number; op: string; label: string; className?: string }) {
  return (
    <ActionForm action={updateClassGroupAction}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="op" value={op} />
      <Submit className={className}>{label}</Submit>
    </ActionForm>
  );
}

function EventRolesSection({ groups, classList }: { groups: ClassGroup[]; classList: { id: number; name: string; groupId: number | null; active: boolean }[] }) {
  const active = groups.filter((g) => g.active);
  const fallback = groups.find((g) => g.isDefault);
  return (
    <div className="grid">
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>Roles</h3>
        <ActionForm action={addClassGroupAction} resetOnSuccess>
          <div className="row">
            <label>
              New role
              <input name="name" required maxLength={40} />
            </label>
            <Submit>Add</Submit>
          </div>
        </ActionForm>
        <table style={{ marginTop: "0.75rem" }}>
          <tbody>
            {groups.map((g) => (
              <tr key={g.id}>
                <td>
                  <ActionForm action={updateClassGroupAction}>
                    <input type="hidden" name="id" value={g.id} />
                    <div className="row">
                      <input name="name" defaultValue={g.name} aria-label="Role name" required maxLength={40} />
                      <Submit className="secondary small">Save</Submit>
                    </div>
                  </ActionForm>
                </td>
                <td className="nowrap small">
                  {g.isDefault ? <span className="badge">default</span> : g.active ? <GroupOp id={g.id} op="default" label="Make default" /> : null}
                </td>
                <td>
                  {g.isDefault ? null : g.active ? <GroupOp id={g.id} op="retire" label="Retire" /> : <GroupOp id={g.id} op="restore" label="Restore" className="small" />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">
          A signup&apos;s role comes from its character&apos;s class. Classes not moved to a role count as the default role
          {fallback ? ` (${fallback.name})` : ""}. Events can override this in their advanced settings.
        </p>
      </div>
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>Classes by role</h3>
        <table>
          <tbody>
            {classList
              .filter((c) => c.active)
              .map((c) => {
                const current = c.groupId && active.some((g) => g.id === c.groupId) ? c.groupId : fallback?.id;
                return (
                  <tr key={c.id}>
                    <td>{c.name}</td>
                    <td>
                      <ActionForm action={setClassGroupAction}>
                        <input type="hidden" name="classId" value={c.id} />
                        <div className="row nowrap">
                          <select name="groupId" defaultValue={current ?? ""} aria-label={`${c.name} role`}>
                            {active.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.name}
                              </option>
                            ))}
                          </select>
                          <Submit className="secondary small">Save</Submit>
                        </div>
                      </ActionForm>
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function EventTypeForm({ type, groups }: { type?: EventType; groups: ClassGroup[] }) {
  return (
    <ActionForm action={saveEventTypeAction} resetOnSuccess={!type}>
      {type ? <input type="hidden" name="id" value={type.id} /> : null}
      <div className="row">
        <label>
          Name
          <input name="name" defaultValue={type?.name ?? ""} required maxLength={40} />
        </label>
        <label>
          Signup cap
          <input name="signupCap" type="number" min={1} max={500} defaultValue={type?.signupCap ?? ""} placeholder="none" />
        </label>
        <label className="grow">
          Description
          <input name="description" defaultValue={type?.description ?? ""} maxLength={1000} />
        </label>
      </div>
      <RoleSlotsFields groups={groups} slots={type?.roleSlots ?? []} />
      <Submit className={type ? "secondary small" : undefined}>{type ? "Save" : "Add event type"}</Submit>
    </ActionForm>
  );
}

function EventTypesSection({ types, groups }: { types: EventType[]; groups: ClassGroup[] }) {
  return (
    <>
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>New event type</h3>
        <EventTypeForm groups={groups} />
        <p className="muted small">
          An event type is a starting point: creating an event from it copies its roles and cap, which can then be changed for
          that event. Leave Allowed blank for no limit.
        </p>
      </div>
      {types.map((t) => (
        <details key={t.id} className="panel">
          <summary>
            <strong>{t.name}</strong>
            {!t.active ? <span className="badge">retired</span> : null}
            <span className="muted small"> · {t.roleSlots.length ? t.roleSlots.map((s) => `${groups.find((g) => g.id === s.groupId)?.name ?? "?"} ${s.required}${s.allowed !== null ? `-${s.allowed}` : "+"}`).join(", ") : "no role slots"}{t.signupCap ? ` · cap ${t.signupCap}` : ""}</span>
          </summary>
          <EventTypeForm type={t} groups={groups} />
          <ActionForm action={saveEventTypeAction}>
            <input type="hidden" name="id" value={t.id} />
            <input type="hidden" name="op" value={t.active ? "retire" : "restore"} />
            <Submit className="secondary small">{t.active ? "Retire" : "Restore"}</Submit>
          </ActionForm>
        </details>
      ))}
    </>
  );
}

export default async function CatalogPage() {
  const viewer = await requireOfficer();
  const events = featureEnabled(viewer.guild.settings, "events", viewer.access);
  const [catalog, groups, types] = await scoped((db) =>
    Promise.all([listCatalog(db, { includeInactive: true }), listClassGroups(db, { includeInactive: true }), listEventTypes(db, { includeInactive: true })]),
  );
  const activeGroups = groups.filter((g) => g.active);
  return (
    <>
      <h1>Taxonomy</h1>
      <h2>Keys</h2>
      <KeysSection entries={catalog.keys} />
      {events ? (
        <>
          <h2>Event roles</h2>
          <EventRolesSection groups={groups} classList={catalog.classes} />
          <h2>Event types</h2>
          <EventTypesSection types={types} groups={activeGroups} />
        </>
      ) : null}
      <h2>Classes &amp; races</h2>
      <div className="grid">
        <Section title="Classes" kind="class" entries={catalog.classes} />
        <Section title="Races" kind="race" entries={catalog.races} />
      </div>
      <h2>Tradeskills</h2>
      <Section kind="skill" entries={catalog.skills} />
    </>
  );
}
