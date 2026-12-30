"use server";

import { DKP_DECAY_FLOOR_MAX, DKP_DECAY_PROTECT_MAX, FEATURES, WELCOME_MESSAGE_MAX, type FeatureLevel, type GuildSettings } from "@tn/config";
import { applyDkpStart, DEFAULT_WELCOME_MESSAGE, isFeatureLevel, MAX_LOGO_BYTES, removeGuildLogo, saveGuildLogo, requestWelcomeTest, parseIdList, saveGuildSettings, startItemImport, stopItemImport, UserError } from "@tn/core";
import { platformDb } from "@tn/db";
import { runAction, str, type ActionState } from "@/lib/action";
import { clearRoleCache } from "@/lib/discord";
import { requireSystemAdmin } from "@/lib/viewer";
import { clearSiteCache, scoped } from "@/lib/site";

const CHANNEL_KEYS = ["audit", "timers", "batphone", "jokerphone", "raidVoice", "eventCategory", "eventTestCategory", "eventArchive", "welcomeFallback"] as const;
const ROLE_KEYS = ["applicant", "member", "recruiter", "officer"] as const;

function int(fd: FormData, key: string, label: string): number {
  const n = Number(str(fd, key));
  if (!Number.isInteger(n)) throw new UserError(`${label} must be a whole number.`);
  return n;
}

function welcomeInput(fd: FormData): GuildSettings["welcome"] {
  const raw = String(fd.get("welcome.message") ?? "").replace(/\r\n/g, "\n").trim();
  if (raw.length > WELCOME_MESSAGE_MAX) throw new UserError(`The welcome message can be at most ${WELCOME_MESSAGE_MAX} characters (it has ${raw.length}).`);
  // Saving the built-in text unchanged keeps it on the built-in message, so later improvements reach it.
  const message = raw === DEFAULT_WELCOME_MESSAGE ? "" : raw;
  return { enabled: fd.get("welcome.enabled") === "on", message };
}

/** The DKP Decay sub section. A number box that is switched off isn't sent, so its saved value stays. */
function decayInput(fd: FormData, current: GuildSettings["dkp"]["decay"]): GuildSettings["dkp"]["decay"] {
  const num = (key: string, label: string, fallback: number, whole = true) => {
    const raw = str(fd, key);
    if (raw === undefined || raw === "") return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || (whole && !Number.isInteger(n))) throw new UserError(`${label} must be a ${whole ? "whole " : ""}number.`);
    return n;
  };
  const enabled = fd.get("dkp.decay.enabled") === "on";
  // Switched off, the options are greyed out and not sent: keep what was saved.
  if (!enabled) return { ...current, enabled: false };
  const percent = num("dkp.decay.percent", "The decay percent", current.percent, false);
  if (!(percent > 0 && percent <= 100)) throw new UserError("The decay percent must be more than 0 and at most 100.");
  if (Math.abs(percent * 100 - Math.round(percent * 100)) > 1e-6) throw new UserError("The decay percent can have at most two decimals.");
  const protectLength = num("dkp.decay.protectLength", "The protected time", current.protectLength);
  if (protectLength < 1 || protectLength > DKP_DECAY_PROTECT_MAX) throw new UserError(`The protected time must be from 1 to ${DKP_DECAY_PROTECT_MAX}.`);
  const floor = num("dkp.decay.floor", "The decay floor", current.floor);
  if (floor < 0 || floor > DKP_DECAY_FLOOR_MAX) throw new UserError(`The decay floor must be from 0 to ${DKP_DECAY_FLOOR_MAX.toLocaleString("en-US")}.`);
  const unit = str(fd, "dkp.decay.protectUnit");
  return {
    ...current,
    enabled,
    period: str(fd, "dkp.decay.period") === "weekly" ? "weekly" : "monthly",
    percent,
    protectRecent: fd.get("dkp.decay.protectRecent") === "on",
    protectLength,
    protectUnit: unit === undefined ? current.protectUnit : unit === "weeks" ? "weeks" : "months",
    floorEnabled: fd.get("dkp.decay.floorEnabled") === "on",
    floor,
  };
}

export async function saveSettingsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireSystemAdmin();
    const current = v.guild.settings;

    const roles = { ...current.roles };
    for (const k of ROLE_KEYS) {
      const val = str(fd, `role.${k}`);
      if (!val) throw new UserError(`Choose the ${k} role.`);
      roles[k] = val;
    }
    const channels: GuildSettings["channels"] = { ...current.channels };
    for (const k of CHANNEL_KEYS) {
      const val = str(fd, `channel.${k}`);
      if (val === undefined) continue;
      if (val && !/^\d{17,20}$/.test(val)) throw new UserError(`${k}: a channel is chosen by its Discord ID (17 to 20 digits).`);
      channels[k] = val || undefined;
    }
    const features = { ...current.features };
    for (const f of FEATURES) {
      const val = str(fd, `feature.${f}`) ?? "off";
      if (!isFeatureLevel(val)) throw new UserError("Unknown feature setting.");
      features[f] = val as FeatureLevel;
    }
    // Only Guild Admins see editable people lists; everyone else submits them unchanged.
    const leaders = str(fd, "guildLeaders");
    const admins = str(fd, "guildAdmins");

    const saved = await saveGuildSettings(platformDb(), v.actor, v.guild, {
      timezone: str(fd, "timezone") || v.guild.timezone,
      roles,
      channels,
      features,
      events: {
        archiveDays: int(fd, "events.archiveDays", "Days before archiving"),
        reminderMinutes: int(fd, "events.reminderMinutes", "Reminder lead time"),
        discordEvents: fd.get("events.discordEvents") === "on",
        discordEventsForTests: fd.get("events.discordEventsForTests") === "on",
      },
      welcome: welcomeInput(fd),
      dkp: { spending: str(fd, "dkp.spending") === "character" ? "character" : "pooled", decay: decayInput(fd, current.dkp.decay) },
      guildLeaders: leaders === undefined ? current.guildLeaders : parseIdList(leaders),
      guildAdmins: admins === undefined ? current.guildAdmins : parseIdList(admins),
    });
    clearRoleCache(v.guild.id);
    // DKP just opened to Everyone: balances and pending DKP go to zero now (the bot's next pass would do it too).
    const started = await scoped((db) => applyDkpStart(db, { settings: saved.settings, timezone: v.guild.timezone }));
    if (started) return `Settings saved. DKP has started: every balance is now zero and ${started.events === 1 ? "1 earlier event pays" : `${started.events} earlier events pay`} nothing. Events that start from now on pay as usual.`;
    return "Settings saved. The bot picks them up within a minute.";
  }, ["/"]);
}

export async function itemImportAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireSystemAdmin();
    const op = str(fd, "op");
    if (op === "stop") {
      await scoped((db) => stopItemImport(db, v.actor));
      return "Stopped the item import.";
    }
    if (op === "links") {
      await scoped((db) => startItemImport(db, v.actor, "links"));
      return "Started filling in game links. The bot reads the wiki's item list a page of 50 at a time; reload to see progress.";
    }
    if (op === "icons") {
      await scoped((db) => startItemImport(db, v.actor, "icons"));
      return "Started filling in item icons. The bot reads the wiki's item list a page of 50 at a time, then fetches the pictures a few a minute; reload to see progress.";
    }
    await scoped((db) => startItemImport(db, v.actor));
    return "Started. The bot reads the wiki's item list slowly, about one page of 50 items every 10 to 15 seconds; reload to see progress.";
  }, ["/"]);
}

/** The welcome panel's Test button (called directly, not as a form: it sits inside the Settings form). */
export async function welcomeTestAction(): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireSystemAdmin();
    await scoped((db) => requestWelcomeTest(db, v.actor));
    return "Test queued. The bot DMs you the saved welcome within about 20 seconds; the Audit log says whether it worked.";
  }, ["/"]);
}

/** The Branding panel's Save button (called directly, not as a form: it sits inside the Settings form). */
export async function saveLogoAction(fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireSystemAdmin();
    const file = fd.get("logo");
    if (!(file instanceof Blob) || file.size === 0) throw new UserError("Choose an image first.");
    if (file.size > MAX_LOGO_BYTES) throw new UserError("That logo is too large to store. Trim it closer or use a simpler image.");
    await saveGuildLogo(platformDb(), v.actor, v.guild, new Uint8Array(await file.arrayBuffer()));
    clearSiteCache();
    return "Logo saved. It now replaces the guild name at the top of the site.";
  }, ["/"]);
}

export async function removeLogoAction(): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireSystemAdmin();
    await removeGuildLogo(platformDb(), v.actor, v.guild);
    clearSiteCache();
    return "Logo removed. The top of the site shows the guild name again.";
  }, ["/"]);
}
