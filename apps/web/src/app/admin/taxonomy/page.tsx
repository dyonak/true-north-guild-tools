import { listCatalog, MAX_KEY_DESCRIPTION } from "@tn/core";
import { scoped } from "@/lib/site";
import { ActionForm, Submit } from "@/components/ActionForm";
import { requireOfficer } from "@/lib/viewer";
import { RaidIcon } from "@/components/RaidIcon";
import { addEntryAction, addKeyEntryAction, updateEntryAction, updateKeyEntryAction } from "./actions";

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

export default async function CatalogPage() {
  await requireOfficer();
  const catalog = await scoped((db) => listCatalog(db, { includeInactive: true }));
  return (
    <>
      <h1>Taxonomy</h1>
      <h2>Keys</h2>
      <KeysSection entries={catalog.keys} />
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
