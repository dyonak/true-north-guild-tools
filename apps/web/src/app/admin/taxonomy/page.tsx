import { listCatalog } from "@tn/core";
import { scoped } from "@/lib/site";
import { ActionForm, Submit } from "@/components/ActionForm";
import { requireOfficer } from "@/lib/viewer";
import { addEntryAction, updateEntryAction } from "./actions";

const CATS = ["crafting", "gathering", "refining", "utility"] as const;

type Entry = { id: number; name: string; active: boolean; category?: string };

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
        <ActionForm action={updateEntryAction}>
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="id" value={e.id} />
          <input type="hidden" name="active" value={e.active ? "0" : "1"} />
          {e.active ? <Submit className="secondary small">Retire</Submit> : <Submit className="small">Restore</Submit>}
        </ActionForm>
      </td>
    </tr>
  );
}

function Section({ title, kind, entries }: { title: string; kind: string; entries: Entry[] }) {
  return (
    <div className="panel">
      <h2 style={{ marginTop: 0 }}>{title}</h2>
      <ActionForm action={addEntryAction} resetOnSuccess>
        <input type="hidden" name="kind" value={kind} />
        <div className="row">
          <label>
            New {kind}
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

export default async function CatalogPage() {
  await requireOfficer();
  const catalog = await scoped((db) => listCatalog(db, { includeInactive: true }));
  return (
    <>
      <h1>Classes, races, and skills</h1>
      <div className="grid">
        <Section title="Classes" kind="class" entries={catalog.classes} />
        <Section title="Races" kind="race" entries={catalog.races} />
      </div>
      <Section title="Skills" kind="skill" entries={catalog.skills} />
    </>
  );
}
