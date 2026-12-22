import { asc } from "drizzle-orm";
import { canAddLoot, canEditEvent, canRemoveLoot, dkpVisible, formatDateTime, type EventRow, type LootRow } from "@tn/core";
import { characters } from "@tn/db";
import { ActionForm, Submit } from "@/components/ActionForm";
import { ItemNameInput } from "@/components/ItemNameInput";
import { MoreRows } from "@/components/MoreRows";
import { scoped } from "@/lib/site";
import type { Viewer } from "@/lib/viewer";
import { addItemAction, removeItemAction } from "./actions";

/** Members see this many items until they ask for the rest. */
const RECENT_ITEMS = 10;

/**
 * The items recorded at an event, with a form to add one while it's active.
 * The member view lists the latest first and has no Remove buttons: whoever
 * added an item takes it back in Discord (Dustin, 2026-12-22).
 */
export async function EventItems({ event: ev, loot, viewer, memberView = false }: { event: EventRow; loot: Pick<LootRow, "id" | "name" | "url" | "characterName" | "addedBy" | "createdAt">[]; viewer: Viewer; memberView?: boolean }) {
  const { access, discordId, guild } = viewer;
  const live = ev.status === "live";
  const canAdd = live && canAddLoot(access, discordId, ev);
  const showCost = dkpVisible(guild, access);
  // Everyone else enters a cost only for their own characters (checked when it's saved).
  const anyCost = canEditEvent(access, discordId, ev);
  const roster = canAdd ? await scoped((db) => db.select({ name: characters.name }).from(characters).orderBy(asc(characters.name))) : [];
  const showRemove = live && !memberView && loot.some((l) => canRemoveLoot(access, discordId, ev, l));
  const rows = (memberView ? [...loot].reverse() : loot).map((l) => (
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
      <td className="muted small">{formatDateTime(l.createdAt, guild.timezone)}</td>
      {showRemove ? (
        <td>
          {canRemoveLoot(access, discordId, ev, l) ? (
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
                <th>Recorded</th>
                {showRemove ? <th></th> : null}
              </tr>
            </thead>
            {memberView ? (
              <MoreRows limit={RECENT_ITEMS} columns={3} noun="items">
                {rows}
              </MoreRows>
            ) : (
              <tbody>{rows}</tbody>
            )}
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
                  {anyCost ? "Cost" : "Your winning bid"}
                  <input name="cost" type="number" step={1} min={0} placeholder={anyCost ? "Optional" : "Your items only"} className="num-input" />
                </label>
              ) : null}
              <Submit className="secondary">Add item</Submit>
            </div>
          </ActionForm>
        ) : null}
        <p className="muted small">
          {ev.status === "closed" || ev.status === "archived"
            ? "The event is closed, so its items are locked."
            : live
              ? "Applicants and up can add items while the event is active, here or in the event's Discord channel with /event item add. To take back one you added, use /event item delete there."
              : "Items can be added once the event has started."}
        </p>
      </div>
    </>
  );
}
