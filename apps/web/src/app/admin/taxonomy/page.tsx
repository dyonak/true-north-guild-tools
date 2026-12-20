import Link from "next/link";
import {
  featureEnabled,
  currentItemImport,
  gameLinkCounts,
  historyScanStatus,
  IMPORT_PAGE_SIZE,
  listCatalog,
  listClassGroups,
  listEventTypes,
  itemsByName,
  listItems,
  listMobs,
  mobDrops,
  mobTimerHours,
  scrapeQueueStatus,
  MAX_KEY_DESCRIPTION,
  type Item,
  type ClassGroup,
  type EventType,
  type LootItem,
  type Mob,
} from "@tn/core";
import { scoped } from "@/lib/site";
import { ActionForm, Submit } from "@/components/ActionForm";
import { requireOfficer } from "@/lib/viewer";
import { RaidIcon } from "@/components/RaidIcon";
import { ItemLink } from "@/components/ItemLink";
import { rescanItemAction } from "@/app/items/actions";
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
  upgradeMobAction,
  itemImportAction,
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


function EventTypeForm({ type }: { type?: EventType }) {
  return (
    <ActionForm action={saveEventTypeAction} resetOnSuccess={!type}>
      {type ? <input type="hidden" name="id" value={type.id} /> : null}
      <div className="row">
        <label>
          Name
          <input name="name" defaultValue={type?.name ?? ""} required maxLength={40} />
        </label>
        <label className="grow">
          Description
          <input name="description" defaultValue={type?.description ?? ""} maxLength={1000} />
        </label>
      </div>
      <label className="check">
        <input type="checkbox" name="requiresMob" defaultChecked={type?.requiresMob ?? false} /> Events of this type must pick a mob
      </label>
      <Submit className={type ? "secondary small" : undefined}>{type ? "Save" : "Add event type"}</Submit>
    </ActionForm>
  );
}

function EventTypesSection({ types }: { types: EventType[] }) {
  return (
    <>
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>New event type</h3>
        <EventTypeForm />
        <p className="muted small">
          Event types are kinds of events, like World Mob Raid, Dungeon Raid, Item Farming, or Guild Meeting. The mob, roles,
          and signup cap are set on each event when it&apos;s scheduled.
        </p>
      </div>
      {types.map((t) => (
        <details key={t.id} className="panel">
          <summary>
            <strong>{t.name}</strong>
            {!t.active ? <span className="badge">retired</span> : null}
            {t.requiresMob ? <span className="badge">needs a mob</span> : null}
            {t.description ? <span className="muted small"> · {t.description}</span> : null}
          </summary>
          <EventTypeForm type={t} />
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
                <ItemLink name={l.name} url={l.url} item={itemMap.get(l.name)} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

function TimerFields({ mob }: { mob?: Mob }) {
  const t = mob ? mobTimerHours(mob) : null;
  return (
    <>
      <label>
        Respawn (hours)
        <input name="respawnHours" type="number" min={0} step="any" defaultValue={t?.respawn ?? ""} placeholder="none" className="hours" />
      </label>
      <label>
        Variance ± (hours)
        <input name="varianceHours" type="number" min={0} step="any" defaultValue={t && t.variance ? t.variance : ""} placeholder="none" className="hours" />
      </label>
    </>
  );
}

function timerText(mob: Mob) {
  const t = mobTimerHours(mob);
  if (!t) return null;
  return `Respawn ${t.respawn}h${t.variance ? ` ± ${t.variance}h` : ""}`;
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
        {timerText(mob) ? <span className="badge">{timerText(mob)}</span> : null}
        <ZoneName mob={mob} />
        {mob.wikiUrl ? (
          <ActionForm action={refreshMobLootAction}>
            <input type="hidden" name="id" value={mob.id} />
            <Submit className="secondary small">Rescan</Submit>
          </ActionForm>
        ) : null}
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
          </div>
          <div className="row" style={{ marginTop: "0.5rem" }}>
            <TimerFields mob={mob} />
            <Submit className="secondary small">Save</Submit>
          </div>
        </ActionForm>
        <div className="row" style={{ marginTop: "0.5rem" }}>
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

function ZoneName({ mob }: { mob: Mob }) {
  if (!mob.zoneName) return mob.wikiUrl && mob.zoneCheckedAt ? <span className="muted small">no zone on the wiki</span> : null;
  return (
    <span className="muted small">
      {mob.zoneUrl ? (
        <a href={mob.zoneUrl} target="_blank" rel="noopener noreferrer">
          {mob.zoneName}
        </a>
      ) : (
        mob.zoneName
      )}
    </span>
  );
}

type Drops = Awaited<ReturnType<typeof mobDrops>>;
type ScrapeStatus = { queue: { waiting: number; failed: number }; history: Awaited<ReturnType<typeof historyScanStatus>>; level: string };

/** The general mobs on this page of the list (search by mob or zone name), sorted by zone then name. */
function generalMobsPage(mobs: Mob[], sp: SP) {
  const q = (sp.gq ?? "").trim().toLowerCase();
  const sorted = mobs
    .filter((m) => !q || m.name.toLowerCase().includes(q) || (m.zoneName ?? "").toLowerCase().includes(q))
    .sort((a, b) => (a.zoneName ?? "~").localeCompare(b.zoneName ?? "~") || a.name.localeCompare(b.name));
  const page = pageOf(sp.gp, sorted.length);
  return { total: sorted.length, page, shown: sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) };
}

function GeneralMobsSection({
  list,
  drops,
  itemMap,
  status,
  sp,
}: {
  list: ReturnType<typeof generalMobsPage>;
  drops: Drops;
  itemMap: Map<string, Item>;
  status: ScrapeStatus;
  sp: SP;
}) {
  const { total, page, shown } = list;
  return (
    <>
      <div className="panel">
        <p className="muted small" style={{ marginTop: 0 }}>
          General mobs are added when someone links an item in Discord and the item&apos;s wiki page names the mobs that drop
          it. They have no settings. Upgrade one to a raid mob to give it a timer and tie events to it.
        </p>
        <p className="small" style={{ marginBottom: 0 }}>
          {status.level === "off" ? (
            <span className="muted">Item link reading is off. Turn it on in Settings &gt; Features.</span>
          ) : (
            <>
              {status.queue.waiting ? `${status.queue.waiting} wiki page${status.queue.waiting === 1 ? "" : "s"} waiting to be read. ` : "No wiki pages waiting. "}
              {status.queue.failed ? `${status.queue.failed} couldn't be read. ` : ""}
              {status.history
                ? status.history.done >= status.history.channels
                  ? `Past messages read: ${status.history.messages} messages, ${status.history.links} item link${status.history.links === 1 ? "" : "s"} found.`
                  : `Reading past messages: ${status.history.done} of ${status.history.channels} channels done (${status.history.messages} messages, ${status.history.links} item links so far).`
                : "The last month of messages will be read once the bot starts with this on."}
            </>
          )}
        </p>
      </div>
      <form method="get" className="row" style={{ margin: "0.5rem 0" }} id="general-mobs">
        <input type="hidden" name="tab" value="general" />
        <input name="gq" defaultValue={sp.gq ?? ""} placeholder="Find a mob or zone" aria-label="Find a mob or zone" />
        <button type="submit" className="secondary small">Search</button>
        <span className="muted small">{`${total} mob${total === 1 ? "" : "s"}`}</span>
      </form>
      <Pager sp={sp} param="gp" page={page} total={total} anchor="general-mobs" />
      {shown.length ? (
        <div className="panel">
          <table className="items">
            <thead>
              <tr>
                <th>Mob</th>
                <th>Zone</th>
                <th>Drops</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((m) => (
                <tr key={m.id}>
                  <td className="nowrap">
                    {m.wikiUrl ? (
                      <a href={m.wikiUrl} target="_blank" rel="noopener noreferrer">
                        {m.name}
                      </a>
                    ) : (
                      m.name
                    )}
                    {!m.active ? <span className="badge">retired</span> : null}
                  </td>
                  <td className="small">
                    <ZoneName mob={m} />
                  </td>
                  <td className="small">
                    {(drops.get(m.id) ?? []).map((i, n) => (
                      <span key={i.id}>
                        {n ? ", " : ""}
                        <ItemLink name={i.name} url={i.wikiUrl} item={itemMap.get(i.name)} />
                      </span>
                    ))}
                  </td>
                  <td className="nowrap">
                    <div className="row">
                      {m.wikiUrl ? (
                        <ActionForm action={refreshMobLootAction}>
                          <input type="hidden" name="id" value={m.id} />
                          <Submit className="secondary small">Rescan</Submit>
                        </ActionForm>
                      ) : null}
                      <ActionForm action={upgradeMobAction}>
                        <input type="hidden" name="id" value={m.id} />
                        <Submit className="secondary small">Upgrade to raid mob</Submit>
                      </ActionForm>
                      <ActionForm action={updateMobAction}>
                        <input type="hidden" name="id" value={m.id} />
                        <input type="hidden" name="active" value={m.active ? "0" : "1"} />
                        {m.active ? <Submit className="secondary small">Retire</Submit> : <Submit className="small">Restore</Submit>}
                      </ActionForm>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager sp={sp} param="gp" page={page} total={total} anchor="general-mobs" />
        </div>
      ) : (
        <p className="muted">{sp.gq ? "No general mobs match." : "No general mobs yet."}</p>
      )}
    </>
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
            <TimerFields />
            <Submit>Add</Submit>
          </div>
        </ActionForm>
        <p className="muted small">
          Link a mob&apos;s page on monstersandmemories.wiki or monstersandmemories.miraheze.org and its loot is read from the
          page when you save, along with the zone it spawns in. Use Rescan after a game update changes the wiki. Respawn and variance are optional; mobs with a respawn time will
          appear on the timers page. Events can be tied to a mob.
        </p>
      </div>
      {mobs.length ? mobs.map((m) => <MobCard key={m.id} mob={m} itemMap={itemMap} />) : <p className="muted">No mobs yet.</p>}
    </>
  );
}

type ImportRow = Awaited<ReturnType<typeof currentItemImport>>;

function ItemImportPanel({ run, linkCounts }: { run: ImportRow; linkCounts: LinkCounts }) {
  const running = !!run && !run.doneAt;
  let status: string;
  if (!run) status = "Not run yet.";
  else if (run.phase === "links")
    status = running
      ? `Filling in game links: ${run.itemsRead} items read, ${run.itemsAdded} links added so far.`
      : run.lastError
        ? `Game link pass stopped after ${run.itemsRead} items. ${run.lastError}`
        : `Game links filled in: ${run.itemsRead} items read, ${run.itemsAdded} links added.`;
  else if (running)
    status =
      run.phase === "items"
        ? `Reading items: ${run.itemsRead} so far (${run.itemsAdded} new).`
        : `Items done (${run.itemsRead} read, ${run.itemsAdded} new). Reading drop sources: ${run.offset} drop rows so far (the wiki keeps more than one row for some items), ${run.mobsAdded} new general mobs.`;
  else if (run.phase === "done")
    status = `Finished: ${run.itemsRead} items read, ${run.itemsAdded} new, ${run.mobsAdded} new general mobs.`;
  else status = `Stopped after ${run.itemsRead} items. ${run.lastError ?? ""}`;
  return (
    <div className="panel">
      <div className="row" style={{ alignItems: "center" }}>
        <strong>Import from the Miraheze wiki</strong>
        <ActionForm action={itemImportAction}>
          <input type="hidden" name="op" value={running ? "stop" : "start"} />
          <Submit className="secondary small">{running ? "Stop" : run ? "Run again" : "Import all items"}</Submit>
        </ActionForm>
        {!running ? (
          <ActionForm action={itemImportAction}>
            <input type="hidden" name="op" value="links" />
            <Submit className="secondary small">Fill in game links</Submit>
          </ActionForm>
        ) : null}
      </div>
      <p className="small" style={{ marginBottom: 0 }}>
        {status}
        {running && run.lastError ? <span className="msg error"> Last try failed: {run.lastError} (trying again later)</span> : null}
      </p>
      <p className="muted small" style={{ marginBottom: 0 }}>
        Reads every item, its stats and who drops it from the wiki&apos;s item database, {IMPORT_PAGE_SIZE} at a time, one page every 10
        to 15 seconds, like someone paging through its ItemSearch. Takes about an hour. Stats already read from an item&apos;s page are
        kept; new drop sources are added as general mobs. Fill in game links reads only each item&apos;s in-game link ID (about 25 minutes), so the Copy to Game buttons
        work. {linkCounts.linked} of {linkCounts.total} items have a game link.
      </p>
    </div>
  );
}

const PAGE_SIZE = 100;

type SP = Record<string, string | undefined>;

/** Page number from the address (1-based), kept within range. */
function pageOf(raw: string | undefined, total: number) {
  const n = Math.floor(Number(raw));
  const last = Math.max(1, Math.ceil(total / PAGE_SIZE));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, last) : 1;
}

/** Previous / next page links that keep the rest of the address (tab, searches, the other list's page). */
function Pager({ sp, param, page, total, anchor }: { sp: SP; param: string; page: number; total: number; anchor: string }) {
  const last = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (last <= 1) return null;
  const href = (p: number) => {
    const q = new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => !!e[1]));
    if (p > 1) q.set(param, String(p));
    else q.delete(param);
    return `?${q.toString()}#${anchor}`;
  };
  return (
    <div className="row pager" style={{ alignItems: "center", margin: "0.5rem 0" }}>
      {page > 1 ? <Link href={href(page - 1)} className="button secondary small">← Previous</Link> : <span className="button secondary small disabled">← Previous</span>}
      <span className="muted small">
        Page {page} of {last} · {(page - 1) * PAGE_SIZE + 1}–{Math.min(total, page * PAGE_SIZE)} of {total}
      </span>
      {page < last ? <Link href={href(page + 1)} className="button secondary small">Next →</Link> : <span className="button secondary small disabled">Next →</span>}
    </div>
  );
}

type LinkCounts = { total: number; linked: number };

function ItemsSection({ items, importRun, linkCounts, sp }: { items: Item[]; importRun: ImportRow; linkCounts: LinkCounts; sp: SP }) {
  const query = sp.items ?? "";
  if (!items.length)
    return (
      <>
        <ItemImportPanel run={importRun} linkCounts={linkCounts} />
        <p className="muted">No items yet. Items are added when a mob&apos;s loot is read from the wiki or someone links an item in Discord.</p>
      </>
    );
  const q = query.trim().toLowerCase();
  const matching = q ? items.filter((i) => i.name.toLowerCase().includes(q)) : items;
  const page = pageOf(sp.ip, matching.length);
  const shown = matching.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  return (
    <>
    <ItemImportPanel run={importRun} linkCounts={linkCounts} />
    <form method="get" className="row" style={{ margin: "0.5rem 0" }} id="items-list">
      <input type="hidden" name="tab" value="raids" />
      <input name="items" defaultValue={query} placeholder="Find an item" aria-label="Find an item" />
      <button type="submit" className="secondary small">Search</button>
      <span className="muted small">{`${matching.length} item${matching.length === 1 ? "" : "s"}`}</span>
    </form>
    <Pager sp={sp} param="ip" page={page} total={matching.length} anchor="items-list" />
    <div className="panel">
      <table className="items">
        <thead>
          <tr>
            <th>Item</th>
            <th>Slot</th>
            <th>Stats</th>
            <th>Classes</th>
            <th>Dropped by</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {shown.map((i) => (
            <tr key={i.id}>
              <td className="nowrap">
                <ItemLink name={i.name} url={i.wikiUrl} item={i} />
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
              <td className="nowrap">
                <ActionForm action={rescanItemAction}>
                  <input type="hidden" name="itemId" value={i.id} />
                  <Submit className="secondary small">Rescan</Submit>
                </ActionForm>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Pager sp={sp} param="ip" page={page} total={matching.length} anchor="items-list" />
      <p className="muted small">
        Items come from raid mobs&apos; loot, item links posted in Discord, and the Miraheze import. Rescan reads an item&apos;s wiki page again
        (stats, game link and who drops it) after a game update.
      </p>
    </div>
    </>
  );
}

/** A collapsible Taxonomy section, closed until opened. */
function Fold({ title, count, open, children }: { title: string; count?: number; open?: boolean; children: React.ReactNode }) {
  return (
    <details className="fold" open={open}>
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

export default async function CatalogPage({ searchParams }: { searchParams: Promise<SP> }) {
  const viewer = await requireOfficer();
  const sp = await searchParams;
  const tab: Tab = sp.tab === "general" ? "general" : "raids";
  const events = featureEnabled(viewer.guild.settings, "events", viewer.access);
  const [catalog, groups, types, allMobs] = await scoped((db) =>
    Promise.all([
      listCatalog(db, { includeInactive: true }),
      listClassGroups(db, { includeInactive: true }),
      listEventTypes(db, { includeInactive: true }),
      listMobs(db, { includeInactive: true }),
    ]),
  );
  const mobs = allMobs.filter((m) => m.kind === "raid");
  const generalMobs = allMobs.filter((m) => m.kind === "general");
  // Each tab reads only what it shows: the whole item list is only needed on Raids & Events.
  const raids =
    tab === "raids"
      ? await scoped((db) => Promise.all([listItems(db), currentItemImport(db), gameLinkCounts(db)]))
      : null;
  const items = raids?.[0] ?? [];
  const general = tab === "general" ? generalMobsPage(generalMobs, sp) : null;
  const [drops, queue, history, pageItems] =
    tab === "general" && general
      ? await scoped(async (db) => {
          const d = await mobDrops(db);
          const names = [...new Set(general.shown.flatMap((m) => (d.get(m.id) ?? []).map((i) => i.name)))];
          return Promise.all([d, scrapeQueueStatus(db), historyScanStatus(db), itemsByName(db, names)]);
        })
      : [new Map() as Drops, null, null, new Map<string, Item>()];
  const scrapeStatus: ScrapeStatus | null = queue && { queue, history, level: viewer.guild.settings.features.itemScraping };
  const itemMap = tab === "raids" ? new Map(items.map((i) => [i.name, i])) : pageItems;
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
          <Fold title="Raid mobs" count={mobs.filter((m) => m.active).length}>
            <MobsSection mobs={mobs} itemMap={itemMap} />
          </Fold>
          <Fold title="Items" count={items.length} open={!!sp.items || !!sp.ip}>
            <ItemsSection items={items} importRun={raids![1]} linkCounts={raids![2]} sp={sp} />
          </Fold>
          {events ? (
            <>
              <Fold title="Event types" count={types.filter((t) => t.active).length}>
                <EventTypesSection types={types} />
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
          <Fold title="General mobs" count={generalMobs.filter((m) => m.active).length} open={!!sp.gq || !!sp.gp}>
            <GeneralMobsSection list={general!} drops={drops} itemMap={itemMap} status={scrapeStatus!} sp={sp} />
          </Fold>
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
