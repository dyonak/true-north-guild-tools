import Link from "next/link";
import { listCatalog, listClassGroups, listEventTypes, listMobs, toZonedInputs } from "@tn/core";
import { EventForm } from "@/components/EventForm";
import { discordServerInfo } from "@/lib/discord-server";
import { scoped } from "@/lib/site";
import { requireEventCreator } from "@/lib/viewer";
import { createEventAction } from "../actions";

export default async function NewEventPage() {
  const viewer = await requireEventCreator();
  const { guild } = viewer;
  const [types, mobs, groups, catalog, discord] = await Promise.all([
    scoped((db) => listEventTypes(db)),
    scoped((db) => listMobs(db, { kind: "raid" })),
    scoped((db) => listClassGroups(db)),
    scoped((db) => listCatalog(db)),
    discordServerInfo(guild),
  ]);
  const tomorrow = toZonedInputs(new Date(Date.now() + 86_400_000), guild.timezone);

  return (
    <>
      <p className="small">
        <Link href="/schedule">← Schedule</Link>
      </p>
      <h1>New event</h1>
      <p className="muted small">Event types are managed in Admin &gt; Taxonomy.</p>
      <EventForm
        action={createEventAction}
        mode="create"
        timezone={guild.timezone}
        types={types}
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
          date: tomorrow.date,
          time: "20:00",
          voiceChannelId: null,
          roleSlots: [],
          signupCap: null,
          minLevel: null,
          reminderMinutes: null,
          customRoles: [],
          groupOverrides: {},
          imageId: null,
        }}
      />
    </>
  );
}
