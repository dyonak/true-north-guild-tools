import { asc } from "drizzle-orm";
import { canAddLoot, canRemoveLoot, lootOpenFor, dkpVisible, itemCostRequired, MIN_ITEM_COST, formatDateTime, type EventRow, type LootRow } from "@tn/core";
import { characters } from "@tn/db";
import { ActionForm, Submit } from "@/components/ActionForm";
import { ItemNameInput } from "@/components/ItemNameInput";
import { MoreRows } from "@/components/MoreRows";
import { scoped } from "@/lib/site";
import type { Viewer } from "@/lib/viewer";
import { addItemAction, removeItemAction } from "./actions";

/** Items shown until someone asks for the rest. */
const RECENT_ITEMS = 10;

/**
 * The items recorded at an event, with a form to add one while it's active.
 * The latest are first. Only people who can edit the event get Remove buttons:
 * anyone else takes back an item they added in Discord (Dustin, 2026-12-22).
 */
export async function EventItems({ event: ev, loot, viewer }: { event: EventRow; loot: Pick<LootRow, "id" | "name" | "url" | "characterName" | "addedBy" | "createdAt" | "cost">[]; viewer: Viewer }) {
  const { access, discordId, guild } = viewer;
  const live = ev.status === "live";
  // Anyone while the event is active; officers until it is archived.
  const open = lootOpenFor(access, ev);
  const canAdd = open && canAddLoot(access, discordId, ev);
  const showCost = dkpVisible(guild, access);
  // With DKP open to everyone, no item goes in without its cost.
  const costRequired = itemCostRequired(guild, ev);
  const roster = canAdd ? await scoped((db) => db.select({ name: characters.name }).from(characters).orderBy(asc(characters.name))) : [];
  // Officers and the event's creator remove any item; everyone else, the ones they added themselves.
  const mayRemove = (l: (typeof loot)[number]) => open && canRemoveLoot(access, discordId, ev, l);
  const showRemove = loot.some(mayRemove);
  const rows = [...loot].reverse().map((l) => (
    <tr key={l.id}>
      <td>
        {l.url ? (
          <a href={l.url} target="_blank" rel="noreferrer">
            {l.name}
          </a>
        ) : (
          l.name
        )}
      </td>
      <td>{l.characterName ?? "—"}</td>
      {showCost ? <td className="dkp-amount nowrap">{l.cost !== null ? `${l.cost} DKP` : <span className="muted">—</span>}</td> : null}
      <td className="muted small">{formatDateTime(l.createdAt, guild.timezone)}</td>
      {showRemove ? (
        <td>
          {mayRemove(l) ? (
            <ActionForm action={removeItemAction} confirm={`Remove ${l.name}${l.characterName ? ` (${l.characterName})` : ""}?`}>
              <input type="hidden" name="lootId" value={l.id} />
              <Submit className="secondary small">Remove</Submit>
            </ActionForm>
          ) : null}
        </td>
      ) : null}
    </tr>
  ));
  return (
    <>
      <h2>Items</h2>
      <div className="panel">
        {loot.length ? (
          <table>
            <thead>
              <tr>
                <th>Item</th>
                <th>Won by</th>
                {showCost ? <th className="dkp-amount">Cost</th> : null}
                <th>Recorded</th>
                {showRemove ? <th></th> : null}
              </tr>
            </thead>
            <MoreRows limit={RECENT_ITEMS} columns={3 + (showCost ? 1 : 0) + (showRemove ? 1 : 0)} noun="items">
              {rows}
            </MoreRows>
          </table>
        ) : (
          <p className="muted">No items recorded.</p>
        )}
        {canAdd ? (
          <ActionForm action={addItemAction} keepValues resetOnSuccess>
            <input type="hidden" name="eventId" value={ev.id} />
            <div className="row" style={{ marginTop: "0.75rem" }}>
              <label className="grow">
                Item
                <ItemNameInput />
              </label>
              <label>
                Won by
                <input name="character" list="event-item-characters" placeholder="Character" required autoComplete="off" />
              </label>
              <datalist id="event-item-characters">
                {roster.map((c) => (
                  <option key={c.name} value={c.name} />
                ))}
              </datalist>
              {showCost ? (
                <label>
                  Cost
                  <input name="cost" type="number" step={1} min={costRequired ? MIN_ITEM_COST : 0} required={costRequired} placeholder={costRequired ? "Winning bid" : "Optional"} className="num-input" />
                </label>
              ) : null}
              <Submit className="secondary">Add item</Submit>
            </div>
          </ActionForm>
        ) : null}
        <p className="muted small">
          {ev.status === "archived"
            ? "The event is archived, so its items are locked."
            : ev.status === "closed"
              ? open
                ? "The event is closed, so its items are locked for members. As an officer you can still add and remove items until it's archived."
                : "The event is closed, so its items are locked. If something is wrong or missing, ask an officer before it's archived."
            : live
              ? "Applicants and up can add items for any winner while the event is active, here or in the event's Discord thread with /event item add. You can remove an item you added, here or with /event item delete there."
              : "Items can be added once the event has started."}
        </p>
      </div>
    </>
  );
}
