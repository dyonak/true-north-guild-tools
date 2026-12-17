import Link from "next/link";
import { listCatalog, listClassGroups, listEventTypes, listMobs, toZonedInputs } from "@tn/core";
import { EventForm } from "@/components/EventForm";
import { discordServerInfo } from "@/lib/discord-server";
import { scoped } from "@/lib/site";
import { requireEventCreator } from "@/lib/viewer";
import { createEventAction } from "../actions";

export default async function NewEventPage({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const viewer = await requireEventCreator();
  const { guild } = viewer;
  const sp = await searchParams;
  const [types, mobs, groups, catalog, discord] = await Promise.all([
    scoped((db) => listEventTypes(db)),
    scoped((db) => listMobs(db)),
    scoped((db) => listClassGroups(db)),
    scoped((db) => listCatalog(db)),
    discordServerInfo(guild),
  ]);
  const type = sp.type ? types.find((t) => t.id === Number(sp.type)) : undefined;
  const tomorrow = toZonedInputs(new Date(Date.now() + 86_400_000), guild.timezone);

  return (
    <>
      <p className="small">
        <Link href="/schedule">← Events</Link>
      </p>
      <h1>New event</h1>
      <form method="get" className="panel row">
        <label>
          Start from an event type
          <select name="type" defaultValue={type?.id ?? ""}>
            <option value="">(blank event)</option>
            {types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <button className="secondary">Use</button>
        <span className="muted small">Event types are managed in Admin &gt; Taxonomy.</span>
      </form>
      <EventForm
        key={type?.id ?? "blank"}
        action={createEventAction}
        mode="create"
        timezone={guild.timezone}
        types={types}
        mobs={mobs}
        groups={groups}
        classList={catalog.classes}
        voiceChannels={discord ? discord.channels.filter((c) => c.type === 2 || c.type === 13) : null}
        values={{
          typeId: type?.id ?? null,
          mobId: type?.mobId ?? null,
          title: type?.name ?? "",
          description: type?.description ?? "",
          date: tomorrow.date,
          time: "20:00",
          voiceChannelId: null,
          roleSlots: type?.roleSlots ?? [],
          signupCap: type?.signupCap ?? null,
          groupOverrides: {},
        }}
      />
    </>
  );
}
