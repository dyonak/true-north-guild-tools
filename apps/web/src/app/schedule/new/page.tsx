import Link from "next/link";
import { redirect } from "next/navigation";
import { listCatalog, listClassGroups, listMobs } from "@tn/core";
import { EventForm } from "@/components/EventForm";
import { discordServerInfo } from "@/lib/discord-server";
import { scoped } from "@/lib/site";
import { eventFormChoices } from "@/lib/event-choices";
import { requireEvents } from "@/lib/viewer";
import { createEventAction } from "../actions";

export default async function NewEventPage() {
  const viewer = await requireEvents();
  const { guild } = viewer;
  const [choices, mobs, groups, catalog, discord] = await Promise.all([
    eventFormChoices(viewer),
    scoped((db) => listMobs(db, { kind: "raid" })),
    scoped((db) => listClassGroups(db)),
    scoped((db) => listCatalog(db)),
    discordServerInfo(guild),
  ]);
  // Nothing this person's role may create.
  if (!choices.allowNone && !choices.types.length) redirect("/schedule");
  return (
    <>
      <p className="small">
        <Link href="/schedule">← Schedule</Link>
      </p>
      <h1>New event</h1>
      <p className="muted small">
        {viewer.access.isOfficer ? "Event types are managed in Admin > Taxonomy." : "These are the event types your role can create."}
      </p>
      <EventForm
        action={createEventAction}
        mode="create"
        {...choices}
        mobs={mobs}
        groups={groups}
        classList={catalog.classes}
        defaultReminder={guild.settings.events.reminderMinutes}
        voiceChannels={discord ? discord.channels.filter((c) => c.type === 2 || c.type === 13) : null}
        values={{
          typeId: null,
          mobId: null,
          title: "",
          description: "",
          startAt: null,
          voiceChannelId: null,
          roleSlots: [],
          signupCap: null,
          minLevel: null,
          maxLevel: null,
          reminderMinutes: null,
          customRoles: [],
          groupOverrides: {},
          imageId: null,
        }}
      />
    </>
  );
}
