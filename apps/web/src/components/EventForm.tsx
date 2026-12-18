import type { ClassGroup, EventType, Mob, RoleSlot } from "@tn/core";
import { ActionForm, Submit, type ActionState } from "./ActionForm";
import { RoleSlotsFields } from "./RoleSlotsFields";

export interface EventFormValues {
  id?: number;
  typeId: number | null;
  mobId: number | null;
  title: string;
  description: string;
  date: string;
  time: string;
  voiceChannelId: string | null;
  roleSlots: RoleSlot[];
  signupCap: number | null;
  minLevel: number | null;
  groupOverrides: Record<string, number>;
  imageId: number | null;
}

/** Create or edit an event. Times are entered in the guild's time zone. */
export function EventForm({
  action,
  values,
  types,
  mobs,
  groups,
  classList,
  voiceChannels,
  timezone,
  mode,
  inSeries = false,
  started = false,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  values: EventFormValues;
  types: EventType[];
  mobs: Pick<Mob, "id" | "name" | "active">[];
  groups: ClassGroup[];
  classList: { id: number; name: string; groupId?: number | null }[];
  voiceChannels: { id: string; name: string }[] | null;
  timezone: string;
  mode: "create" | "edit";
  inSeries?: boolean;
  started?: boolean;
}) {
  const overridden = Object.keys(values.groupOverrides).length > 0;
  // The role a class fills when not overridden: its Taxonomy group, or the default group if it has none.
  const fallback = groups.find((g) => g.isDefault);
  const defaultGroupName = (groupId: number | null | undefined) =>
    (groups.find((g) => g.id === groupId) ?? fallback)?.name ?? "No role";
  return (
    <ActionForm action={action} keepValues>
      {values.id ? <input type="hidden" name="id" value={values.id} /> : null}
      <div className="panel">
        <div className="row">
          <label>
            Event type
            <select name="typeId" defaultValue={values.typeId ?? ""}>
              <option value="">(none)</option>
              {types
                .filter((t) => t.active || t.id === values.typeId)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
            </select>
          </label>
          <label className="grow">
            Title
            <input name="title" defaultValue={values.title} maxLength={80} placeholder="Blank = the event type's name" />
          </label>
          <label>
            {types.some((t) => t.requiresMob && t.active) ? `Mob (needed for ${types.filter((t) => t.requiresMob && t.active).map((t) => t.name).join(", ")})` : "Mob (optional)"}
            <select name="mobId" defaultValue={values.mobId ?? ""}>
              <option value="">(none)</option>
              {mobs
                .filter((m) => m.active || m.id === values.mobId)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <div className="row">
          <label>
            Date
            <input name="date" type="date" defaultValue={values.date} required readOnly={started} />
          </label>
          <label>
            Start time ({timezone})
            <input name="time" type="time" defaultValue={values.time} required readOnly={started} />
          </label>
          <label>
            Voice channel (for attendance)
            {voiceChannels ? (
              <select name="voiceChannelId" defaultValue={values.voiceChannelId ?? ""}>
                <option value="">(raid voice from Settings)</option>
                {voiceChannels.map((c) => (
                  <option key={c.id} value={c.id}>
                    🔊 {c.name}
                  </option>
                ))}
              </select>
            ) : (
              <input name="voiceChannelId" defaultValue={values.voiceChannelId ?? ""} placeholder="Channel ID (blank = raid voice)" />
            )}
          </label>
          {mode === "create" ? (
            <label className="check">
              <input type="checkbox" name="repeatWeekly" /> Repeat weekly
            </label>
          ) : null}
        </div>
        <label>
          Description
          <textarea name="description" rows={3} defaultValue={values.description} maxLength={1500} />
        </label>
        <div className="row">
          {values.imageId ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={`/api/event-image/${values.imageId}`} alt="Event image" className="event-image" />
          ) : null}
          <label>
            {values.imageId ? "Replace image" : "Image (optional)"}
            <input type="file" name="image" accept="image/png,image/jpeg,image/gif,image/webp" />
          </label>
          {values.imageId ? (
            <label className="check">
              <input type="checkbox" name="removeImage" /> Remove image
            </label>
          ) : null}
        </div>
        <p className="muted small">
          The image is the cover of the event&apos;s Discord event. PNG, JPEG, GIF, or WebP up to 4 MB; Discord shows it at 800×320.
        </p>
      </div>

      <div className="panel">
        <h3 style={{ marginTop: 0 }}>Roles and cap</h3>
        <div className="row">
          <RoleSlotsFields groups={groups} slots={values.roleSlots} />
          <label>
            Signup cap (total Going)
            <input name="signupCap" type="number" min={1} max={500} defaultValue={values.signupCap ?? ""} placeholder="none" />
          </label>
          <label>
            Minimum level
            <select name="minLevel" defaultValue={values.minLevel ?? ""}>
              <option value="">(none)</option>
              {Array.from({ length: 21 }, (_, i) => 40 + i).map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="muted small">
          Required is how many the event needs; Allowed is the most it takes (blank = no limit). Signups past a full role or the cap
          go on a waitlist, first come, first served. Characters under the minimum level can still sign up; they get a private note to
          check their level on My characters.
        </p>
        <details open={overridden}>
          <summary>Advanced: change which role a class fills for this event</summary>
          <div className="grid" style={{ marginTop: "0.5rem" }}>
            {classList.map((c) => (
              <label key={c.id} className="row nowrap">
                <span style={{ minWidth: "8rem" }}>{c.name}</span>
                <select name={`override.${c.id}`} defaultValue={values.groupOverrides[String(c.id)] ?? ""}>
                  <option value="">{defaultGroupName(c.groupId)} (default)</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </details>
      </div>

      <div className="row">
        <Submit>{mode === "create" ? "Create event" : "Save changes"}</Submit>
        {inSeries ? (
          <label className="check">
            <input type="checkbox" name="applyToSeries" /> Also change future weeks
          </label>
        ) : null}
      </div>
    </ActionForm>
  );
}
