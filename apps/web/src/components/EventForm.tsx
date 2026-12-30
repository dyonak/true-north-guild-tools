import { MIN_LEVEL_CHOICES, mobLinkOf, RAID_CONFLICT_AFTER_MINUTES, RAID_CONFLICT_BEFORE_MINUTES, type ClassGroup, type EventType, type Mob, type RoleSlot } from "@tn/core";
import { TypeMobFields } from "./TypeMobFields";
import { ActionForm, type ActionState } from "./ActionForm";
import { DkpOnly, DraftDateTime, DraftSubmit, EventDraftProvider, RaidConflictWarning, type DraftGroupEvent, type DraftRaid } from "./EventDraft";
import { EventRoles, type CustomRoleValue } from "./RoleBoard";
import { EventImagePicker, type PickerImage } from "./EventImagePicker";

export interface EventFormValues {
  id?: number;
  typeId: number | null;
  mobId: number | null;
  title: string;
  description: string;
  /** The start as an ISO instant, or null for a new event (tomorrow at 8 PM local). */
  startAt: string | null;
  voiceChannelId: string | null;
  roleSlots: RoleSlot[];
  signupCap: number | null;
  minLevel: number | null;
  /** No-DKP events: the top of the level range. */
  maxLevel: number | null;
  /** null = the server's setting. */
  reminderMinutes: number | null;
  customRoles: CustomRoleValue[];
  groupOverrides: Record<string, number>;
  imageId: number | null;
}

/** Create or edit an event. Times are entered in the person's own (browser) time zone. */
export function EventForm({
  action,
  values,
  types,
  mobs,
  groups,
  classList,
  voiceChannels,
  mode,
  inSeries = false,
  started = false,
  defaultReminder,
  allowNone,
  raids,
  groupEvents,
  images,
}: {
  /** The guild's image library. */
  images: PickerImage[];
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  values: EventFormValues;
  /** The event types this person may pick (see eventFormChoices): never one they'd be refused. */
  types: EventType[];
  /** Whether "(none)" is offered as the event type. */
  allowNone: boolean;
  /** DKP raids coming up, which no-DKP events must keep clear of. */
  raids: DraftRaid[];
  /** No-DKP events coming up, which a DKP raid is warned about. */
  groupEvents: DraftGroupEvent[];
  mobs: Pick<Mob, "id" | "name" | "active">[];
  groups: ClassGroup[];
  classList: { id: number; name: string; groupId?: number | null }[];
  voiceChannels: { id: string; name: string }[] | null;
  mode: "create" | "edit";
  inSeries?: boolean;
  started?: boolean;
  /** The server's reminder setting, in minutes. */
  defaultReminder: number;
}) {
  // With no "(none)" to fall back on, a new event starts on the first type they can create.
  const typeId = values.typeId ?? (allowNone ? null : (types[0]?.id ?? null));
  const window = { beforeMinutes: RAID_CONFLICT_BEFORE_MINUTES, afterMinutes: RAID_CONFLICT_AFTER_MINUTES };
  return (
    <ActionForm action={action} keepValues>
      <EventDraftProvider types={types.map((t) => ({ id: t.id, dkp: t.awardsDkp }))} typeId={typeId} originalStart={mode === "edit" ? values.startAt : null} raids={raids} groupEvents={groupEvents} {...window}>
      {values.id ? <input type="hidden" name="id" value={values.id} /> : null}
      <div className="panel">
        <div className="row">
          <TypeMobFields
            types={types.map((t) => ({ id: t.id, name: t.name, active: t.active, link: mobLinkOf(t), dkp: t.awardsDkp }))}
            mobs={mobs.map((m) => ({ id: m.id, name: m.name, active: m.active }))}
            typeId={typeId}
            mobId={values.mobId ?? null}
            allowNone={allowNone}
          >
            <label className="grow">
              Title
              <input
                name="title"
                defaultValue={values.title}
                maxLength={80}
                placeholder="Blank = the event type's name"
              />
            </label>
          </TypeMobFields>
        </div>
        <div className="row">
          <DraftDateTime startAt={values.startAt} readOnly={started} />
          <DkpOnly>
          <label>
            Voice channel (for attendance)
            {voiceChannels ? (
              <select
                name="voiceChannelId"
                defaultValue={values.voiceChannelId ?? ""}
              >
                <option value="">(raid voice from Settings)</option>
                {voiceChannels.map((c) => (
                  <option key={c.id} value={c.id}>
                    🔊 {c.name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                name="voiceChannelId"
                defaultValue={values.voiceChannelId ?? ""}
                placeholder="Channel ID (blank = raid voice)"
              />
            )}
          </label>
          </DkpOnly>
          <label title="Minutes before the start to ping everyone Going or Tentative. Blank = the server's setting; 0 = no reminder.">
            Reminder (minutes before)
            <input
              name="reminderMinutes"
              type="number"
              min={0}
              max={10080}
              defaultValue={values.reminderMinutes ?? ""}
              placeholder={`${defaultReminder} (server default)`}
            />
          </label>
          {mode === "create" ? (
            <label className="check">
              <input type="checkbox" name="repeatWeekly" /> Repeat weekly
            </label>
          ) : null}
        </div>
        <RaidConflictWarning {...window} />
        <DkpOnly
          otherwise={
            <p className="muted small">
              This event type doesn&apos;t award DKP: it&apos;s a signup list for a group. It gets a channel but no voice channel, attendance, items or
              Discord event, and the channel is removed a day after it starts.
            </p>
          }
        >
          {null}
        </DkpOnly>
        <label>
          Description
          <textarea
            name="description"
            rows={3}
            defaultValue={values.description}
            maxLength={1500}
          />
        </label>
        <DkpOnly>
        <EventImagePicker imageId={values.imageId} library={images} />
        <p className="muted small">
          The image is the cover of the event&apos;s Discord event. PNG, JPEG,
          GIF, or WebP up to 4 MB; Discord shows it at 800×320. Uploaded images
          are kept in the image library for everyone creating events.
        </p>
        </DkpOnly>
        <DkpOnly
          otherwise={
            <>
              <div className="row">
                <div className="level-range" role="group" aria-labelledby="level-range-label">
                  <span id="level-range-label">Level range</span>
                  <span className="level-range-inputs">
                    <input name="minLevel" type="number" min={1} max={60} step={1} inputMode="numeric" defaultValue={values.minLevel ?? ""} aria-label="Lowest level" />
                    <span> to </span>
                    <input name="maxLevel" type="number" min={1} max={60} step={1} inputMode="numeric" defaultValue={values.maxLevel ?? ""} aria-label="Highest level" />
                  </span>
                </div>
              </div>
              <p className="muted small">
                Levels 1 to 60. Leave both blank for no level range. Characters
                outside the range can still sign up; they get a private note to
                check their level on My characters.
              </p>
            </>
          }
        >
          <div className="row">
            <label>
              Minimum level
              <select name="minLevel" defaultValue={values.minLevel ?? ""}>
                <option value="">(none)</option>
                {MIN_LEVEL_CHOICES.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="muted small">
            Characters under the minimum level can still sign up; they get a
            private note to check their level on My characters.
          </p>
        </DkpOnly>
      </div>

      <div className="panel">
        <h3 style={{ marginTop: 0 }}>Roles and cap</h3>
        <EventRoles
          key={JSON.stringify([
            values.customRoles,
            values.groupOverrides,
            values.roleSlots,
          ])}
          groups={groups}
          slots={values.roleSlots}
          classList={classList}
          overrides={values.groupOverrides}
          customRoles={values.customRoles}
          max={6}
          side={
            <label>
              Signup cap (total Going)
              <input
                name="signupCap"
                type="number"
                min={1}
                max={500}
                defaultValue={values.signupCap ?? ""}
                placeholder="none"
              />
            </label>
          }
          help={
            <p className="muted small">
              Required is how many the event needs; Allowed is the most it takes
              (blank = no limit). Signups past a full role or the cap go on a
              waitlist, first come, first served.
            </p>
          }
        />
      </div>

      <div className="row">
        <DraftSubmit>{mode === "create" ? "Create event" : "Save changes"}</DraftSubmit>
        {inSeries ? (
          <label className="check">
            <input type="checkbox" name="applyToSeries" /> Also change future
            weeks
          </label>
        ) : null}
      </div>
      </EventDraftProvider>
    </ActionForm>
  );
}
