"use server";

import { FEATURES, WELCOME_MESSAGE_MAX, type FeatureLevel, type GuildSettings } from "@tn/config";
import { DEFAULT_WELCOME_MESSAGE, isFeatureLevel, requestWelcomeTest, parseIdList, saveGuildSettings, startItemImport, stopItemImport, UserError } from "@tn/core";
import { platformDb } from "@tn/db";
import { runAction, str, type ActionState } from "@/lib/action";
import { clearRoleCache } from "@/lib/discord";
import { requireSystemAdmin } from "@/lib/viewer";
import { scoped } from "@/lib/site";

const CHANNEL_KEYS = ["audit", "timers", "batphone", "raidVoice", "eventCategory", "eventTestCategory", "eventArchive", "welcomeFallback"] as const;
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

    await saveGuildSettings(platformDb(), v.actor, v.guild, {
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
      dkp: { spending: str(fd, "dkp.spending") === "character" ? "character" : "pooled" },
      guildLeaders: leaders === undefined ? current.guildLeaders : parseIdList(leaders),
      guildAdmins: admins === undefined ? current.guildAdmins : parseIdList(admins),
    });
    clearRoleCache(v.guild.id);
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
