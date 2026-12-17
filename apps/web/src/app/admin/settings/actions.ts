"use server";

import { FEATURES, type FeatureLevel, type GuildSettings } from "@tn/config";
import { isFeatureLevel, parseIdList, saveGuildSettings, UserError } from "@tn/core";
import { platformDb } from "@tn/db";
import { runAction, str, type ActionState } from "@/lib/action";
import { clearRoleCache } from "@/lib/discord";
import { requireSystemAdmin } from "@/lib/viewer";

const CHANNEL_KEYS = ["audit", "timers", "batphone", "raidVoice", "eventCategory", "eventTestCategory", "eventArchive"] as const;
const ROLE_KEYS = ["applicant", "member", "recruiter", "officer"] as const;

function int(fd: FormData, key: string, label: string): number {
  const n = Number(str(fd, key));
  if (!Number.isInteger(n)) throw new UserError(`${label} must be a whole number.`);
  return n;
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
      guildLeaders: leaders === undefined ? current.guildLeaders : parseIdList(leaders),
      guildAdmins: admins === undefined ? current.guildAdmins : parseIdList(admins),
    });
    clearRoleCache(v.guild.id);
    return "Settings saved. The bot picks them up within a minute.";
  }, ["/"]);
}
