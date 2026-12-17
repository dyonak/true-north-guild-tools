import Link from "next/link";
import { featureEnabled, listCatalog, listClassGroups, listEventTypes, listItems, listMobs, MAX_KEY_DESCRIPTION, type Item, type ClassGroup, type EventType, type LootItem, type Mob } from "@tn/core";
import { scoped } from "@/lib/site";
import { ActionForm, Submit } from "@/components/ActionForm";
import { requireOfficer } from "@/lib/viewer";
import { RaidIcon } from "@/components/RaidIcon";
import { RoleSlotsFields } from "@/components/RoleSlotsFields";
import {
  addClassGroupAction,
  addEntryAction,
  addKeyEntryAction,
  addMobAction,
  refreshMobLootAction,
  saveEventTypeAction,
  setClassGroupAction,
  updateClassGroupAction,
  updateEntryAction,
  updateKeyEntryAction,
  updateMobAction,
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
    <div className="grid-2">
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

type MobOption = Pick<Mob, "id" | "name" | "active">;

function MobSelect({ mobs, value }: { mobs: MobOption[]; value: number | null }) {
  return (
    <label>
      Mob (optional)
      <select name="mobId" defaultValue={value ?? ""}>
        <option value="">(none)</option>
        {mobs
          .filter((m) => m.active || m.id === value)
          .map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
      </select>
    </label>
  );
}

function EventTypeForm({ type, groups, mobs }: { type?: EventType; groups: ClassGroup[]; mobs: MobOption[] }) {
  return (
    <ActionForm action={saveEventTypeAction} resetOnSuccess={!type}>
      {type ? <input type="hidden" name="id" value={type.id} /> : null}
      <div className="row">
        <label>
          Name
          <input name="name" defaultValue={type?.name ?? ""} required maxLength={40} />
        </label>
        <MobSelect mobs={mobs} value={type?.mobId ?? null} />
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

function EventTypesSection({ types, groups, mobs }: { types: EventType[]; groups: ClassGroup[]; mobs: MobOption[] }) {
  return (
    <>
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>New event type</h3>
        <EventTypeForm groups={groups} mobs={mobs} />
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
            {t.mobId ? <span className="muted small"> · {mobs.find((m) => m.id === t.mobId)?.name ?? "?"}</span> : null}
            <span className="muted small"> · {t.roleSlots.length ? t.roleSlots.map((s) => `${groups.find((g) => g.id === s.groupId)?.name ?? "?"} ${s.required}${s.allowed !== null ? `-${s.allowed}` : "+"}`).join(", ") : "no role slots"}{t.signupCap ? ` · cap ${t.signupCap}` : ""}</span>
          </summary>
          <EventTypeForm type={t} groups={groups} mobs={mobs} />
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

/** One-line summary of an item's stats, for hover text. */
function statLine(item: Item | undefined) {
  if (!item) return undefined;
  if (!item.stats.length) return item.statsError ? `Stats couldn't be read: ${item.statsError}` : undefined;
  return [item.flags?.join(" "), ...item.stats.map((s) => `${s.label}: ${s.value}`)].filter(Boolean).join(" · ");
}

function LootList({ loot, itemMap }: { loot: LootItem[]; itemMap: Map<string, Item> }) {
  const bySection = new Map<string, LootItem[]>();
  for (const l of loot) bySection.set(l.section, [...(bySection.get(l.section) ?? []), l]);
  return (
    <>
      {[...bySection.entries()].map(([section, items]) => (
        <div key={section} className="loot-group">
          <span className="muted small">{section}</span>
          <ul className="skills">
            {items.map((l) => (
              <li key={l.url}>
                <a href={l.url} target="_blank" rel="noopener noreferrer" title={statLine(itemMap.get(l.name))}>
                  {l.name}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

function MobCard({ mob, itemMap }: { mob: Mob; itemMap: Map<string, Item> }) {
  return (
    <div className="panel mob">
      <div className="row" style={{ alignItems: "center" }}>
        <strong>
          {mob.wikiUrl ? (
            <a href={mob.wikiUrl} target="_blank" rel="noopener noreferrer">
              {mob.name}
            </a>
          ) : (
            mob.name
          )}
        </strong>
        {!mob.active ? <span className="badge">retired</span> : null}
        <span className="muted small">
          {mob.wikiUrl ? (mob.lootFetchedAt ? `${mob.loot.length} loot item${mob.loot.length === 1 ? "" : "s"} from the wiki` : "loot not read yet") : "no wiki link"}
        </span>
      </div>
      {mob.lootError ? <p className="msg error small">Couldn&apos;t read loot: {mob.lootError}</p> : null}
      {mob.loot.length ? <LootList loot={mob.loot} itemMap={itemMap} /> : mob.wikiUrl && mob.lootFetchedAt ? <p className="muted small">The wiki page lists no loot.</p> : null}
      <details>
        <summary>Edit</summary>
        <ActionForm action={updateMobAction}>
          <input type="hidden" name="id" value={mob.id} />
          <input type="hidden" name="fields" value="1" />
          <div className="row">
            <input name="name" defaultValue={mob.name} aria-label="Mob name" required maxLength={80} />
            <input name="wikiUrl" type="url" defaultValue={mob.wikiUrl ?? ""} aria-label="Wiki link" placeholder="Wiki link (optional)" className="wiki-url" />
            <Submit className="secondary small">Save</Submit>
          </div>
        </ActionForm>
        <div className="row" style={{ marginTop: "0.5rem" }}>
          {mob.wikiUrl ? (
            <ActionForm action={refreshMobLootAction}>
              <input type="hidden" name="id" value={mob.id} />
              <Submit className="secondary small">Refresh loot</Submit>
            </ActionForm>
          ) : null}
          <ActionForm action={updateMobAction}>
            <input type="hidden" name="id" value={mob.id} />
            <input type="hidden" name="active" value={mob.active ? "0" : "1"} />
            {mob.active ? <Submit className="secondary small">Retire</Submit> : <Submit className="small">Restore</Submit>}
          </ActionForm>
        </div>
      </details>
    </div>
  );
}

function MobsSection({ mobs, itemMap }: { mobs: Mob[]; itemMap: Map<string, Item> }) {
  return (
    <>
      <div className="panel">
        <ActionForm action={addMobAction} resetOnSuccess>
          <div className="row">
            <label>
              New mob
              <input name="name" required maxLength={80} />
            </label>
            <label className="grow">
              Wiki link (optional)
              <input name="wikiUrl" type="url" placeholder="https://monstersandmemories.wiki/npcs/..." />
            </label>
            <Submit>Add</Submit>
          </div>
        </ActionForm>
        <p className="muted small">
          Link a mob&apos;s page on monstersandmemories.wiki or monstersandmemories.miraheze.org and its loot is read from the
          page when you save. Use Refresh loot after the wiki changes. Events and event types can be tied to a mob.
        </p>
      </div>
      {mobs.length ? mobs.map((m) => <MobCard key={m.id} mob={m} itemMap={itemMap} />) : <p className="muted">No mobs yet.</p>}
    </>
  );
}

function ItemsSection({ items }: { items: Item[] }) {
  if (!items.length) return <p className="muted">No items yet. Items are added when a mob&apos;s loot is read from the wiki.</p>;
  return (
    <div className="panel">
      <table className="items">
        <thead>
          <tr>
            <th>Item</th>
            <th>Slot</th>
            <th>Stats</th>
            <th>Classes</th>
            <th>Dropped by</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id}>
              <td className="nowrap">
                {i.wikiUrl ? (
                  <a href={i.wikiUrl} target="_blank" rel="noopener noreferrer">
                    {i.name}
                  </a>
                ) : (
                  i.name
                )}
                {i.flags?.length ? <div className="muted small">{i.flags.join(" ")}</div> : null}
              </td>
              <td className="small">{i.slot ?? ""}</td>
              <td className="small">
                {i.stats.length ? (
                  i.stats
                    .filter((s) => !/^(slot|class|classes|race|races)$/i.test(s.label))
                    .map((s) => `${s.label}: ${s.value}`)
                    .join(" · ")
                ) : i.statsError ? (
                  <span className="msg error">Couldn&apos;t read: {i.statsError}</span>
                ) : (
                  <span className="muted">not read yet</span>
                )}
              </td>
              <td className="small">{i.usableClasses?.join(", ") ?? ""}</td>
              <td className="small">{i.dropSources?.join(", ") ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">
        Items come from mobs&apos; loot. Stats are read from each item&apos;s wiki page; use Refresh loot on a mob to read them
        again.
      </p>
    </div>
  );
}

/** A collapsible Taxonomy section, closed until opened. */
function Fold({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <details className="fold">
      <summary>
        <h2>
          {title}
          {count !== undefined ? <span className="muted small"> ({count})</span> : null}
        </h2>
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}

type Tab = "raids" | "general";

export default async function CatalogPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const viewer = await requireOfficer();
  const sp = await searchParams;
  const tab: Tab = sp.tab === "general" ? "general" : "raids";
  const events = featureEnabled(viewer.guild.settings, "events", viewer.access);
  const [catalog, groups, types, mobs, items] = await scoped((db) =>
    Promise.all([
      listCatalog(db, { includeInactive: true }),
      listClassGroups(db, { includeInactive: true }),
      listEventTypes(db, { includeInactive: true }),
      listMobs(db, { includeInactive: true }),
      listItems(db),
    ]),
  );
  const itemMap = new Map(items.map((i) => [i.name, i]));
  const activeGroups = groups.filter((g) => g.active);
  return (
    <>
      <h1>Taxonomy</h1>
      <nav className="subtabs inner" aria-label="Taxonomy">
        <Link href="/admin/taxonomy?tab=raids" className={tab === "raids" ? "active" : undefined} aria-current={tab === "raids" ? "page" : undefined}>
          Raids &amp; Events
        </Link>
        <Link href="/admin/taxonomy?tab=general" className={tab === "general" ? "active" : undefined} aria-current={tab === "general" ? "page" : undefined}>
          General
        </Link>
      </nav>
      {tab === "raids" ? (
        <>
          <Fold title="Mobs" count={mobs.filter((m) => m.active).length}>
            <MobsSection mobs={mobs} itemMap={itemMap} />
          </Fold>
          <Fold title="Items" count={items.length}>
            <ItemsSection items={items} />
          </Fold>
          {events ? (
            <>
              <Fold title="Event types" count={types.filter((t) => t.active).length}>
                <EventTypesSection types={types} groups={activeGroups} mobs={mobs} />
              </Fold>
              <Fold title="Event roles">
                <EventRolesSection groups={groups} classList={catalog.classes} />
              </Fold>
            </>
          ) : (
            <p className="muted small">Event types and event roles show here once events are turned on for you in Settings.</p>
          )}
        </>
      ) : (
        <>
          <Fold title="Classes & races">
            <div className="grid-2">
              <Section title="Classes" kind="class" entries={catalog.classes} />
              <Section title="Races" kind="race" entries={catalog.races} />
            </div>
          </Fold>
          <Fold title="Keys" count={catalog.keys.filter((k) => k.active).length}>
            <KeysSection entries={catalog.keys} />
          </Fold>
          <Fold title="Tradeskills">
            <Section kind="skill" entries={catalog.skills} />
          </Fold>
        </>
      )}
    </>
  );
}
