import { inArray } from "drizzle-orm";
import { DKP_DECAY_FLOOR_MAX, DKP_DECAY_PROTECT_MAX, FEATURE_LEVELS, WELCOME_MESSAGE_MAX } from "@tn/config";
import Link from "next/link";
import { currentItemImport, decayStatus, DEFAULT_WELCOME_MESSAGE, LOGO_MAX_HEIGHT, LOGO_MAX_WIDTH, FEATURE_LEVEL_LABEL, gameLinkCounts, iconCounts, IMPORT_PAGE_SIZE } from "@tn/core";
import { members } from "@tn/db";
import { ActionForm, Submit } from "@/components/ActionForm";
import { LocalTime } from "@/components/LocalTime";
import { DkpDecayFields } from "@/components/DkpDecayFields";
import { BrandingLogo } from "@/components/BrandingLogo";
import { WelcomeTestButton } from "@/components/WelcomeTestButton";
import { discordServerInfo, type DiscordChannel, type DiscordRole } from "@/lib/discord-server";
import { scoped } from "@/lib/site";
import { requireSystemAdmin } from "@/lib/viewer";
import { itemImportAction, removeLogoAction, saveLogoAction, saveSettingsAction, welcomeTestAction } from "./actions";

const ROLE_LABELS = { applicant: "Applicant", member: "Member", recruiter: "Recruiter", officer: "Officer" } as const;

/** Discord channel types the pickers offer. */
const TEXT = [0, 5];
const VOICE = [2, 13];
const CATEGORY = [4];

function RolePicker({ name, value, roles }: { name: string; value: string; roles: DiscordRole[] | null }) {
  if (!roles) return <input name={name} defaultValue={value} required />;
  // Settings may hold a role ID or (older config.yml style) an exact role name.
  const match = roles.find((r) => r.id === value) ?? roles.find((r) => r.name === value);
  return (
    <select name={name} defaultValue={match?.id ?? value} required>
      {!match ? <option value={value}>{value} (not found in Discord)</option> : null}
      {roles.map((r) => (
        <option key={r.id} value={r.id}>
          @{r.name}
        </option>
      ))}
    </select>
  );
}

function ChannelPicker({
  name,
  value,
  channels,
  types,
}: {
  name: string;
  value: string | undefined;
  channels: DiscordChannel[] | null;
  types: number[];
}) {
  if (!channels) return <input name={name} defaultValue={value ?? ""} placeholder="Channel ID" pattern="\d{17,20}" />;
  const options = channels.filter((c) => types.includes(c.type));
  const parentName = (c: DiscordChannel) => channels.find((p) => p.id === c.parentId)?.name;
  const known = !value || options.some((c) => c.id === value);
  return (
    <select name={name} defaultValue={value ?? ""}>
      <option value="">(none)</option>
      {!known ? <option value={value}>{value} (not found in Discord)</option> : null}
      {options.map((c) => (
        <option key={c.id} value={c.id}>
          {c.type === 4 ? c.name : `${c.type === 2 || c.type === 13 ? "🔊" : "#"}${c.name}`}
          {parentName(c) ? ` (${parentName(c)})` : ""}
        </option>
      ))}
    </select>
  );
}

type LinkCounts = { total: number; linked: number };

type ImportRow = Awaited<ReturnType<typeof currentItemImport>>;

type IconCounts = Awaited<ReturnType<typeof iconCounts>>;

function WikiDataPanel({ run, linkCounts, icons }: { run: ImportRow; linkCounts: LinkCounts; icons: IconCounts }) {
  const running = !!run && !run.doneAt;
  let status: string;
  if (!run) status = "Not run yet.";
  else if (run.phase === "links")
    status = running
      ? `Filling in game links: ${run.itemsRead} items read, ${run.itemsAdded} links added so far.`
      : run.lastError
        ? `Game link pass stopped after ${run.itemsRead} items. ${run.lastError}`
        : `Game links filled in: ${run.itemsRead} items read, ${run.itemsAdded} links added.`;
  else if (run.phase === "icons")
    status = running
      ? `Filling in item icons: ${run.itemsRead} items read, ${run.itemsAdded} given an icon so far.`
      : run.lastError
        ? `Icon pass stopped after ${run.itemsRead} items. ${run.lastError}`
        : `Item icons filled in: ${run.itemsRead} items read, ${run.itemsAdded} given an icon.`;
  else if (running)
    status =
      run.phase === "items"
        ? `Reading items: ${run.itemsRead} so far (${run.itemsAdded} new).`
        : `Items done (${run.itemsRead} read, ${run.itemsAdded} new). Reading drop sources: ${run.offset} drop rows so far (the wiki keeps more than one row for some items), ${run.mobsAdded} new general mobs.`;
  else if (run.phase === "done")
    status = `Finished: ${run.itemsRead} items read, ${run.itemsAdded} new, ${run.mobsAdded} new general mobs.`;
  else status = `Stopped after ${run.itemsRead} items. ${run.lastError ?? ""}`;
  return (
    <div className="panel" style={{ marginTop: "2rem" }}>
      <h2 style={{ marginTop: 0 }}>Wiki data</h2>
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
        {!running ? (
          <ActionForm action={itemImportAction}>
            <input type="hidden" name="op" value="icons" />
            <Submit className="secondary small">Fill in item icons</Submit>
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
        work. {linkCounts.linked} of {linkCounts.total} items have a game link. Browse, search and rescan items on the{" "}
        <Link href="/items">Items tab</Link>.
      </p>
      <p className="muted small" style={{ marginBottom: 0 }}>
        Fill in item icons reads each item&apos;s icon name, plus its corruption, electric and holy resistances, for gear sets (about 25
        minutes). It runs by itself once when Gear sets is first switched on; run it again after new items are added. The icon pictures
        are then fetched one every 20 seconds or so, those used in a gear set first. {icons.named} of {icons.items} items have an icon
        name; {icons.fetched} of {icons.icons} icon pictures are in.
      </p>
    </div>
  );
}

export default async function SettingsPage() {
  const viewer = await requireSystemAdmin();
  const { guild, access } = viewer;
  const s = guild.settings;
  const discord = await discordServerInfo(guild);
  const people = [...new Set([...s.guildLeaders, ...s.guildAdmins])];
  const names = people.length
    ? await scoped((db) => db.select({ id: members.discordId, name: members.displayName }).from(members).where(inArray(members.discordId, people)))
    : [];
  const nameOf = (id: string) => names.find((n) => n.id === id)?.name ?? "not on the roster";
  const canEditPeople = access.isGuildAdmin || access.isSuperAdmin;
  const zones = Intl.supportedValuesOf("timeZone");
  const [importRun, linkCounts, decay, icons] = await scoped((db) => Promise.all([currentItemImport(db), gameLinkCounts(db), decayStatus(db, guild), iconCounts(db)]));

  const peopleList = (ids: string[]) =>
    ids.length ? (
      <ul className="small muted" style={{ margin: "4px 0 0" }}>
        {ids.map((id) => (
          <li key={id}>
            {nameOf(id)} <code>{id}</code>
          </li>
        ))}
      </ul>
    ) : (
      <p className="small muted">Nobody yet.</p>
    );

  return (
    <>
      <h1>Settings</h1>
      <p className="muted">
        {guild.name}&apos;s Discord roles, channels, people, and features. Changes take effect on the web right away and in the bot
        within a minute.
      </p>
      {!discord ? (
        <p className="panel small">
          Couldn&apos;t read the Discord server, so roles and channels are shown as IDs. Check that the bot is in the server.
        </p>
      ) : null}

      <ActionForm action={saveSettingsAction} keepValues>
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>General</h2>
          <div className="row">
            <label>
              Discord server
              <input value={guild.discordGuildId ?? "(not set)"} readOnly disabled />
            </label>
            <label>
              Time zone
              <input name="timezone" defaultValue={guild.timezone} list="tz-list" required />
              <datalist id="tz-list">
                {zones.map((z) => (
                  <option key={z} value={z} />
                ))}
              </datalist>
            </label>
          </div>
        </div>

        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Branding</h2>
          <p className="muted small" style={{ marginTop: 0 }}>
            Show your guild&apos;s logo at the top of every page instead of the name &quot;{guild.name}&quot;. Upload an image, drag the
            edges of the box to trim it, and save. The logo saves on its own, apart from the Save button at the bottom of this page.
          </p>
          <BrandingLogo
            guildName={guild.name}
            current={s.branding.logo ? { src: `/api/guild-logo?v=${s.branding.logo.version}`, width: s.branding.logo.width, height: s.branding.logo.height } : null}
            maxWidth={LOGO_MAX_WIDTH}
            maxHeight={LOGO_MAX_HEIGHT}
            save={saveLogoAction}
            remove={removeLogoAction}
          />
        </div>

        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Roles</h2>
          <p className="small muted">The Discord roles that make someone an applicant, member, recruiter, or officer here.</p>
          <div className="row">
            {(Object.keys(ROLE_LABELS) as (keyof typeof ROLE_LABELS)[]).map((k) => (
              <label key={k}>
                {ROLE_LABELS[k]}
                <RolePicker name={`role.${k}`} value={s.roles[k]} roles={discord?.roles ?? null} />
              </label>
            ))}
          </div>
        </div>

        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Guild Leaders and Guild Admins</h2>
          <p className="small muted">
            Discord user IDs, one per line. Guild Leaders and Guild Admins have officer rights plus Settings, Import, and Backups.
            {canEditPeople ? " You can't remove yourself from Guild Admins." : " Only Guild Admins can change these lists."}
          </p>
          <div className="grid">
            <label>
              Guild Leaders
              {canEditPeople ? <textarea name="guildLeaders" rows={4} defaultValue={s.guildLeaders.join("\n")} /> : null}
              {peopleList(s.guildLeaders)}
            </label>
            <label>
              Guild Admins
              {canEditPeople ? <textarea name="guildAdmins" rows={4} defaultValue={s.guildAdmins.join("\n")} /> : null}
              {peopleList(s.guildAdmins)}
            </label>
          </div>
        </div>

        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Channels</h2>
          <div className="row">
            <label>
              Audit feed
              <ChannelPicker name="channel.audit" value={s.channels.audit} channels={discord?.channels ?? null} types={TEXT} />
            </label>
            <label>
              Timers
              <ChannelPicker name="channel.timers" value={s.channels.timers} channels={discord?.channels ?? null} types={TEXT} />
            </label>
            <label>
              Batphone
              <ChannelPicker name="channel.batphone" value={s.channels.batphone} channels={discord?.channels ?? null} types={TEXT} />
            </label>
            <label>
              Jokerphone <span className="small muted">(non-raid content)</span>
              <ChannelPicker name="channel.jokerphone" value={s.channels.jokerphone} channels={discord?.channels ?? null} types={TEXT} />
            </label>
            <label>
              Raid voice
              <ChannelPicker name="channel.raidVoice" value={s.channels.raidVoice} channels={discord?.channels ?? null} types={VOICE} />
            </label>
          </div>
        </div>

        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Applicant welcome</h2>
          <p className="small muted">
            When someone gets the Applicant role, the bot DMs them this message once, with your roster site link and how to add
            their characters. People who already had a role when this was turned on don&apos;t get it. If their DMs are closed, the
            bot posts it in the channel chosen below with a ping instead (or, with no channel, the audit log says it couldn&apos;t be sent). <code>{"{name}"}</code> becomes their Discord name, <code>{"{guild}"}</code> the guild&apos;s name, and{" "}
            <code>{"{site}"}</code> this site&apos;s address.
          </p>
          <label className="check">
            <input type="checkbox" name="welcome.enabled" defaultChecked={s.welcome.enabled} /> Send the welcome DM to new applicants
          </label>
          <details>
            <summary>Message{s.welcome.message ? " (custom)" : " (built-in)"}: open to read or edit</summary>
            <label>
              Discord formatting works; clear it to go back to the built-in message
              <textarea name="welcome.message" rows={16} maxLength={WELCOME_MESSAGE_MAX} defaultValue={s.welcome.message || DEFAULT_WELCOME_MESSAGE} />
            </label>
          </details>
          <div className="row">
            <label>
              If their DMs are closed, post it here instead (with a ping)
              <ChannelPicker name="channel.welcomeFallback" value={s.channels.welcomeFallback} channels={discord?.channels ?? null} types={TEXT} />
            </label>
          </div>
          <p className="small muted">
            Test: the bot DMs you the saved welcome exactly the way it welcomes a new applicant (save changes first and allow a
            minute for the bot to pick them up). The result also shows in the Audit log.
          </p>
          <WelcomeTestButton action={welcomeTestAction} />
        </div>

        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Features</h2>
          <p className="small muted">
            New features start Off. Roll them out in steps: Guild Admins only, then Guild Leaders and Guild Admins, then Officers, then Everyone. Until Everyone, event
            channels go to the test category and are marked as test events. Item links from Discord: wiki item links posted by
            people in the chosen group are read into the item list, with the mobs that drop them; turning it on also reads the
            last month of messages once. Items tab: the searchable item list and item pages on this site. DKP: values, awards at events, item costs, and balances.
          </p>
          <div className="row">
            <label>
              Events and signups
              <select name="feature.events" defaultValue={s.features.events}>
                {FEATURE_LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {FEATURE_LEVEL_LABEL[l]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Item links from Discord
              <select name="feature.itemScraping" defaultValue={s.features.itemScraping}>
                {FEATURE_LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {FEATURE_LEVEL_LABEL[l]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Items tab
              <select name="feature.items" defaultValue={s.features.items}>
                {FEATURE_LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {FEATURE_LEVEL_LABEL[l]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              DKP
              <select name="feature.dkp" defaultValue={s.features.dkp}>
                {FEATURE_LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {FEATURE_LEVEL_LABEL[l]}
                  </option>
                ))}
              </select>
              <span className="muted small">
                {s.dkp.startAt ? (
                  <>
                    DKP started <LocalTime iso={s.dkp.startAt} />. Events that started before then pay nothing.
                  </>
                ) : (
                  "Choosing Everyone starts DKP: every balance and all pending DKP goes to zero when you save, and only events that start after that pay. This happens once."
                )}
              </span>
            </label>
            <label>
              Mob timers
              <select name="feature.timers" defaultValue={s.features.timers}>
                {FEATURE_LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {FEATURE_LEVEL_LABEL[l]}
                  </option>
                ))}
              </select>
              <span className="muted small">Timers on the Schedule tab, the timers channel board, and spawn window hourly roles like Tracking</span>
            </label>
            <label>
              Gear sets
              <select name="feature.gearSets" defaultValue={s.features.gearSets}>
                {FEATURE_LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {FEATURE_LEVEL_LABEL[l]}
                  </option>
                ))}
              </select>
              <span className="muted small">Gear sets on characters; while not Off, the bot slowly collects item icons</span>
            </label>
          </div>
        </div>

        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Events</h2>
          <div className="row">
            <label>
              Event category
              <ChannelPicker name="channel.eventCategory" value={s.channels.eventCategory} channels={discord?.channels ?? null} types={CATEGORY} />
            </label>
            <label>
              Test category (used until Everyone)
              <ChannelPicker
                name="channel.eventTestCategory"
                value={s.channels.eventTestCategory}
                channels={discord?.channels ?? null}
                types={CATEGORY}
              />
            </label>
            <label>
              Archive channel
              <ChannelPicker name="channel.eventArchive" value={s.channels.eventArchive} channels={discord?.channels ?? null} types={TEXT} />
            </label>
          </div>
          <div className="row">
            <label>
              Days until an event is archived
              <input name="events.archiveDays" type="number" min={1} max={45} defaultValue={s.events.archiveDays} required />
            </label>
            <label>
              Start reminder (minutes before, 0 = off)
              <input name="events.reminderMinutes" type="number" min={0} max={240} defaultValue={s.events.reminderMinutes} required />
            </label>
          </div>
          <div className="row">
            <label className="check">
              <input type="checkbox" name="events.discordEvents" defaultChecked={s.events.discordEvents} /> Also add each event to
              Discord&apos;s Events list
            </label>
            <label className="check">
              <input type="checkbox" name="events.discordEventsForTests" defaultChecked={s.events.discordEventsForTests} /> Do it for
              test events too (everyone in the server sees Discord events)
            </label>
          </div>
          <p className="small muted">
            The Discord event links to the event channel for signups. Discord can&apos;t turn off its Interested button, so anyone
            who clicks it without signing up gets a DM pointing them to the channel.
          </p>
          <p className="small muted">
            Archiving posts a summary to the archive channel, then deletes the event channel. If no archive channel is set, the bot
            creates one in the event category.
          </p>
        </div>

        <div className="panel">
          <h2 style={{ marginTop: 0 }}>DKP</h2>
          <div className="row">
            <label>
              Spending
              <select name="dkp.spending" defaultValue={s.dkp.spending}>
                <option value="pooled">Pooled across a member&apos;s characters</option>
                <option value="character">Per character</option>
              </select>
            </label>
          </div>
          <p className="small muted">
            DKP is always awarded to the character that attended. Pooled: a member spends from the total of all their characters. Per
            character: each character spends only what it earned. Values are set in Admin &gt; DKP Values (officers). Balances show on the
            roster and member pages to everyone the DKP feature is on for.
          </p>
          <DkpDecayFields decay={s.dkp.decay} last={decay.last?.toISOString() ?? null} next={decay.next.toISOString()} perCharacter={s.dkp.spending === "character"} protectMax={DKP_DECAY_PROTECT_MAX} floorMax={DKP_DECAY_FLOOR_MAX} />
        </div>

        <Submit>Save settings</Submit>
      </ActionForm>

      <WikiDataPanel run={importRun} linkCounts={linkCounts} icons={icons} />
    </>
  );
}
