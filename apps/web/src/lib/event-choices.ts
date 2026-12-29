import { canCreateEventOf, canCreateEvents, canRemoveEventImage, listEventImages, dkpRaidWindows, featureInTesting, listEventTypes, noDkpEventStarts, SERIES_PREVIEW_WEEKS, type EventRow, type EventType } from "@tn/core";
import type { DraftGroupEvent, DraftRaid } from "@/components/EventDraft";
import type { PickerImage } from "@/components/EventImagePicker";
import { scoped } from "./site";
import type { Viewer } from "./viewer";

/**
 * What the event form offers this person. Types are filtered by their role, so
 * nobody sets an event up only to learn they can't create that type; when
 * editing, only types of the event's own kind (awards DKP or not), plus the
 * type it already has. With them, the DKP raids and no-DKP events coming up,
 * for the form's conflict warning, and the guild's image library.
 */
export async function eventFormChoices(viewer: Viewer, ev?: EventRow): Promise<{ types: EventType[]; allowNone: boolean; raids: DraftRaid[]; groupEvents: DraftGroupEvent[]; images: PickerImage[] }> {
  const { guild, access } = viewer;
  const now = new Date();
  const until = new Date(now.getTime() + SERIES_PREVIEW_WEEKS * 7 * 86_400_000);
  const opts = { testMode: ev ? ev.testMode : featureInTesting(guild.settings, "events"), exceptEventId: ev?.id, now };
  const [all, raids, groupEvents, images] = await Promise.all([
    scoped((db) => listEventTypes(db, { includeInactive: true })),
    scoped((db) => dkpRaidWindows(db, guild.timezone, now, until, opts)),
    scoped((db) => noDkpEventStarts(db, guild.timezone, now, until, opts)),
    scoped((db) => listEventImages(db)),
  ]);
  const types = all.filter((t) => t.id === ev?.templateId || (t.active && canCreateEventOf(access, t) && (!ev || t.awardsDkp === ev.awardsDkp)));
  return {
    types,
    allowNone: ev ? ev.templateId === null || (ev.awardsDkp && canCreateEvents(access)) : canCreateEvents(access),
    raids: raids.map((r) => ({ title: r.title, start: r.startAt.toISOString(), from: r.from.toISOString(), to: r.to.toISOString() })),
    groupEvents: groupEvents.map((g) => ({ title: g.title, start: g.startAt.toISOString() })),
    images: images.map((i) => ({ id: i.id, name: i.name, canRemove: canRemoveEventImage(access, viewer.actor.discordId, i) })),
  };
}
