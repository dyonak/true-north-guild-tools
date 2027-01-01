import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  DiscordAPIError,
  EmbedBuilder,
  GuildScheduledEventEntityType,
  GuildScheduledEventPrivacyLevel,
  GuildScheduledEventStatus,
  MessageFlags,
  StringSelectMenuBuilder,
  type ButtonInteraction,
  type Guild,
  type ModalSubmitInteraction,
  type GuildTextBasedChannel,
  type StringSelectMenuInteraction,
  type TextChannel,
  type User,
} from "discord.js";
import {
  archiveTime,
  listEventLoot,
  queueAttendanceReviews,
  sendsAttendanceReviews,
  inferTod,
  autoCloseEvent,
  AUTO_CLOSE_HOURS,
  markEventNotice,
  noShowMemberIds,
  claimInterestNudge,
  clearPanelDirty,
  DISCORD_EVENT_STATUS,
  findEventByDiscordEvent,
  getEventImage,
  markDiscordEvent,
  memberSignupStatus,
  type DiscordEventAction,
  eventSynopsis,
  eventsNeedingWork,
  eventView,
  featureEnabled,
  getEvent,
  liveChannelName,
  channelOrderMoves,
  listTicks,
  timedTickCount,
  tickLabel,
  checkpointLabel,
  pendingKills,
  recordKillVoice,
  archiveWithAwards,
  clearRaidConflict,
  KILL_VOICE_GRACE_MINUTES,
  purgeDeletedEvent,
  markPanelDirty,
  clearReminderMessage,
  markReminderSent,
  markSynopsisPosted,
  releaseInterestNudge,
  myTickIds,
  nextEventStep,
  beganMessage,
  recordTick,
  reminderMemberIds,
  setEventDiscord,
  setSignup,
  setRollingAttendance,
  setSingleOutcome,
  recordKill,
  recordNoKill,
  PermissionError,
  rollingAttendance,
  setTickAttendance,
  signupCharacters,
  signupLabel,
  signupsByRole,
  signupsOpen,
  controlRaid,
  FINAL_CHECK_MINUTES,
  takesFinalCheck,
  nextCheck,
  requireRaidControl,
  startEvent,
  STATUS_LABEL,
  toZonedInputs,
  UserError,
  type Actor,
  type EventRow,
  type EventView,
  levelRangeLabel,
  levelRangeText,
  type SignupResult,
  type SignupStatus,
} from "@tn/core";
import { guildSiteUrl, platformDb } from "@tn/db";
import type { BotContext } from "./context";
import { log } from "./log";
import { announceSiteItems, handleItemButtons, ITEM_ACTIONS, ITEM_ID } from "./event-items";
import { sendAttendanceReviews } from "./attendance-review";

/** The My attendance button's id: also under the attendance overview DM, where it works the same. */
export const attendanceButtonId = (eventId: number) => ID.attendance(eventId);

/** What works from a DM with the bot (the attendance overview's buttons): your own attendance and your own items. */
const DM_ACTIONS = new Set(["att", "ticks", "roll"]);

/** Custom ids: ev:<action>:<eventId>[:<extra>] */
const ID = {
  signup: (id: number, s: SignupStatus) => `ev:signup:${id}:${s}`,
  pick: (id: number, s: SignupStatus) => `ev:pick:${id}:${s}`,
  attendance: (id: number) => `ev:att:${id}`,
  ticks: (id: number) => `ev:ticks:${id}`,
  /** A single award raid's My attendance: on or off its one attendance list. */
  rolling: (id: number, on: boolean) => `ev:roll:${id}:${on ? "on" : "off"}`,
  pause: (id: number) => `ev:pause:${id}`,
  resume: (id: number) => `ev:resume:${id}`,
  stop: (id: number) => `ev:stop:${id}`,
  stopConfirmed: (id: number) => `ev:stopyes:${id}`,
  /** Single award raid: mark it Kill / No Kill. Hourly raid: Add Kill / Add No-Kill (officers). */
  kill: (id: number) => `ev:kill:${id}`,
  noKill: (id: number) => `ev:nokill:${id}`,
};

const STATUS_WORD: Record<SignupStatus, string> = { going: "Going", tentative: "Tentative", declined: "Can't make it" };

/** Discord events need an end time; ours end this long after the start. */
const DISCORD_EVENT_HOURS = 4;

const unix = (d: Date) => Math.floor(d.getTime() / 1000);
const clip = (s: string, n = 1024) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** How to record a time of death, for batphone events. */
/** Who the loot lock warning pings: the event's creator and each marked item winner, once each (at most 50, to stay in one message). */
export function closeWarningUsers(createdBy: string | null, winners: string[]) {
  return [...new Set([...(createdBy ? [createdBy] : []), ...winners])].slice(0, 50);
}

/** The heads-up posted three hours before an event closes and its items lock. */
export function closeWarningText(title: string, closeAtUnix: number, users: string[], reviews: boolean) {
  const who = users.map((u) => `<@${u}>`).join(" ");
  return `⏳ ${who ? `${who} ` : ""}**${title}** closes <t:${closeAtUnix}:R>. Creator and item winners: check that every item is recorded with the right winner and cost. Add what's missing with \`/event item add\` in the discussion thread before then. Once it's closed, items are locked and only an officer can fix them, until the event is archived.${reviews ? " Everyone on its attendance is being sent a DM with their attendance, DKP and items to check." : ""}`;
}

export function todInstructions(mob: string) {
  return `☠️ When **${mob}** dies, record the time of death: \`/tod mob:${mob}\` (add \`minutes_ago:5\` if it died a few minutes ago). If an item is recorded with \`/event item add\` first, that time is used.`;
}

// ---------------------------------------------------------------------------
// The pinned panel
// ---------------------------------------------------------------------------

/** "39 minutes": how long until a check, rounded up so it never says 0. */
function untilCheck(at: Date, now: Date) {
  const m = Math.max(1, Math.ceil((at.getTime() - now.getTime()) / 60_000));
  return `${m} minute${m === 1 ? "" : "s"}`;
}

/** What everyone reads in the channel when a raid is paused, resumed or ended. */
export function raidControlMessage(op: "pause" | "resume" | "end", r: Pick<Awaited<ReturnType<typeof controlRaid>>, "event" | "next"> & Partial<Pick<Awaited<ReturnType<typeof controlRaid>>, "final">>, by: string, now = new Date()) {
  const { event: ev, next } = r;
  if (op === "end") return `⏹️ **${ev.title}** was ended by ${by}. ${r.final ? `Taking a final attendance (${r.final.label}) from voice now; none after that.` : ev.singleAward ? "No more attendance is read from voice." : "No more hourly attendance."} Items and **My attendance** stay open until it closes <t:${unix(new Date(ev.startAt.getTime() + AUTO_CLOSE_HOURS * 3_600_000))}:R>.`;
  if (op === "pause") return `⏸️ **${ev.title}** was paused by ${by}.${next ? ` ${next.label} attendance is taken ${untilCheck(next.at, now)} after it resumes.` : ""}`;
  return `▶️ **${ev.title}** was resumed by ${by}.${next ? ` ${next.label} attendance is in ${untilCheck(next.at, now)}, <t:${unix(next.at)}:t>.` : ""}`;
}

/** Whether a message's components are this event's panel buttons (the signup ones are gone once it starts). */
export function isPanelOf(components: unknown, eventId: number) {
  return new RegExp(`"ev:(signup:${eventId}:|att:${eventId}")`).test(JSON.stringify(components));
}

export function renderPanel(view: EventView, ctx: BotContext, now = new Date()) {
  const ev = view.event;
  const by = signupsByRole(view);
  // A no-DKP event: signups only. No voice channel, attendance, items or raid controls.
  const dkp = ev.awardsDkp !== false;
  const voice = dkp ? (ev.voiceChannelId ?? ctx.guild.settings.channels.raidVoice) : null;
  const lines = [`🗓️ <t:${unix(ev.startAt)}:F> (<t:${unix(ev.startAt)}:R>)`];
  if (view.typeName) lines.unshift(`🏷️ ${view.typeName}`);
  if (voice) lines.push(`🔊 <#${voice}>`);
  const levels = levelRangeLabel(ev);
  if (levels) lines.push(`⭐ Level ${levels}`);
  if (!dkp) {
    if (ev.status === "live") lines.push(`**Active** · this channel is removed <t:${unix(archiveTime(ev, ctx.guild.settings))}:R>.`);
  } else if (ev.status === "closed") lines.push(`**Closed** · 🔒 Items are locked (officers can still fix them). Fix your attendance with **My attendance** until it's archived <t:${unix(archiveTime(ev, ctx.guild.settings))}:R>.`);
  else if (ev.status === "live") lines.push(`**${ev.endedAt ? "Raid ended" : ev.checksPausedAt ? "Paused" : "Active"}** · closes on its own <t:${unix(new Date(ev.startAt.getTime() + AUTO_CLOSE_HOURS * 3_600_000))}:R>. Record drops with \`/event item add\` in the discussion thread: **Add Item** below shows how.`);
  else if (ev.status !== "scheduled") lines.push(`**${STATUS_LABEL[ev.status]}**`);
  const next = dkp ? nextCheck(ev, timedTickCount(view.ticks, ev), now) : null;
  if (next && ev.checksPausedAt) lines.push(`⏸️ Paused <t:${unix(ev.checksPausedAt)}:R>. ${next.label} attendance is taken ${untilCheck(next.at, now)} after the raid resumes.`);
  // A single award raid has one attendance list: no hourly checks to announce.
  else if (next && next.idx > 0 && !ev.singleAward) lines.push(`⏱️ ${next.label} attendance <t:${unix(next.at)}:t>`);
  if (dkp && ev.mobId && view.mobTimed) {
    lines.push(
      ev.todAt
        ? `☠️ Time of death <t:${unix(ev.todAt)}:f>${ev.todSource === "item" ? " (from the first item)" : ev.todSource === "close" ? " (rough, from the close)" : ""}`
        : `☠️ No time of death yet: \`/tod mob:${view.mobName ?? ev.title}\``,
    );
  }
  if (ev.description) lines.push("", ev.description);

  const embed = new EmbedBuilder()
    .setTitle(ev.title)
    .setDescription(clip(lines.join("\n"), 4000))
    .setColor(ev.status === "closed" ? 0x718096 : ev.status === "live" ? 0x38a169 : 0x2b6cb0);

  for (const r of by.roles) {
    if (!r.slot && !r.signups.length) continue;
    const count = r.slot ? `${r.signups.length}/${r.slot.allowed ?? `${r.slot.required}+`}` : `${r.signups.length}`;
    const need = r.slot && r.signups.length < r.slot.required ? ` · need ${r.slot.required - r.signups.length}` : "";
    const list = r.signups.map((s) => `${signupLabel(s)} <@${s.memberId}>`).join("\n") || "—";
    embed.addFields({ name: `${r.group.name} ${count}${need}`, value: clip(list), inline: true });
  }
  if (by.other.length) embed.addFields({ name: `No role ${by.other.length}`, value: clip(by.other.map((s) => `${signupLabel(s)} <@${s.memberId}>`).join("\n")), inline: true });
  if (by.waitlist.length) embed.addFields({ name: `Waitlist ${by.waitlist.length}`, value: clip(by.waitlist.map((s, i) => `${i + 1}. ${signupLabel(s)} <@${s.memberId}>`).join("\n")) });
  if (by.tentative.length) embed.addFields({ name: `Tentative ${by.tentative.length}`, value: clip(by.tentative.map((s) => `${signupLabel(s)} <@${s.memberId}>`).join(", ")) });
  if (by.declined.length) embed.addFields({ name: "Can't make it", value: String(by.declined.length), inline: true });
  if (view.loot.length) {
    embed.addFields({ name: `Items ${view.loot.length}`, value: clip(view.loot.map((l) => `${l.url ? `[${l.name}](<${l.url}>)` : l.name}${l.characterName ? ` → ${l.characterName}` : ""}`).join("\n")) });
  }
  if (view.ticks.length) {
    embed.addFields({ name: "Attendance", value: ev.singleAward ? `${rollingAttendance(view.ticks).length} at the raid` : clip(view.ticks.map((t) => `${t.label}: ${t.attendees.length}`).join(" · ")) });
  }
  if (ev.threadId) embed.addFields({ name: "Discussion", value: `<#${ev.threadId}>` });
  const footer = [`${by.going.length} going${ev.signupCap ? ` of ${ev.signupCap}` : ""}`];
  if (ev.seriesId && view.seriesActive) footer.push("repeats weekly");
  embed.setFooter({ text: footer.join(" · ") });

  const attendanceRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(ID.attendance(ev.id)).setLabel("My attendance").setStyle(ButtonStyle.Primary).setDisabled(!view.ticks.length),
  );
  // Once the event has begun there's nothing left to answer: only attendance stays.
  const signupRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(ID.signup(ev.id, "going")).setLabel("Going").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(ID.signup(ev.id, "tentative")).setLabel("Tentative").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(ID.signup(ev.id, "declined")).setLabel("Can't make it").setStyle(ButtonStyle.Danger),
  );
  // While the raid runs, its controls take the signup buttons' place. Everyone sees them (Discord can't hide a button); only officers and the creator can use them.
  const controlRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    ev.checksPausedAt
      ? new ButtonBuilder().setCustomId(ID.resume(ev.id)).setLabel("Resume Raid").setStyle(ButtonStyle.Success)
      : new ButtonBuilder().setCustomId(ID.pause(ev.id)).setLabel("Pause Event").setStyle(ButtonStyle.Secondary),
    // A batphone raid's channel says "Stop Raid", so nobody takes it for the hourly raid's button.
    new ButtonBuilder().setCustomId(ID.stop(ev.id)).setLabel(ev.batphone ? "Stop Raid" : "Stop Hourly Raid").setStyle(ButtonStyle.Danger),
  );
  // A single award raid: Kill and No Kill mark its one award, and can be pressed again to switch it until it's archived.
  // The first press ends the raid, so it has no Pause or Stop button (Dustin, 2026-12-27).
  const outcomeRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(ID.kill(ev.id)).setLabel(ev.outcome === "kill" ? "✓ Kill" : "Kill").setStyle(ev.outcome === "kill" ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(ID.noKill(ev.id)).setLabel(ev.outcome === "no_kill" ? "✓ No Kill" : "No Kill").setStyle(ev.outcome === "no_kill" ? ButtonStyle.Danger : ButtonStyle.Secondary),
  );
  // An hourly raid: each press records one kill or one failed attempt, like /event kill and /event nokill. Officers only.
  const attemptRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(ID.kill(ev.id)).setLabel("Add Kill").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(ID.noKill(ev.id)).setLabel("Add No-Kill").setStyle(ButtonStyle.Secondary),
  );
  // Items can be recorded while the raid is live, on every raid type. Each button explains its /event item command and links the thread to type it in.
  const itemRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(ITEM_ID.add(ev.id)).setLabel("Add Item").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(ITEM_ID.remove(ev.id)).setLabel("Delete Item").setStyle(ButtonStyle.Danger).setDisabled(!view.loot.length),
  );
  const items = ev.status === "live" ? [itemRow] : [];
  const started = ev.status === "live" || ev.status === "closed";
  const components = !dkp
    ? signupsOpen(ev, now)
      ? [signupRow]
      : []
    : signupsOpen(ev, now)
      ? [signupRow, ...items, attendanceRow]
      : ev.singleAward
        ? started
          ? [outcomeRow, ...items, attendanceRow]
          : [attendanceRow]
        : [...(next ? [controlRow] : []), ...(ev.status === "live" ? [attemptRow] : []), ...items, attendanceRow];
  return { embeds: [embed], components, allowedMentions: { parse: [] as never[] } };
}

// ---------------------------------------------------------------------------
// The timed work, run every 30 seconds per guild
// ---------------------------------------------------------------------------

async function fetchText(guild: Guild, id: string | null | undefined): Promise<TextChannel | null> {
  if (!id) return null;
  try {
    const ch = await guild.channels.fetch(id);
    return ch && ch.type === ChannelType.GuildText ? ch : null;
  } catch (err) {
    if ((err as { code?: number }).code === 10003) return null; // Unknown Channel
    throw err;
  }
}

/**
 * A nonce for a message the bot may have to retry. Discord drops a second
 * message with the same nonce from the same bot for a few minutes and returns
 * the first, so a send that timed out (but went through) or a restart right
 * after a send doesn't leave a duplicate. Discord allows up to 25 characters.
 */
export function messageNonce(kind: string, ...parts: (number | string)[]): string {
  const b36 = (p: number | string) => (typeof p === "number" ? p.toString(36) : /^\d+$/.test(p) ? BigInt(p).toString(36) : p);
  return [kind, ...parts.map(b36)].join(".").slice(0, 25);
}

async function post(channel: GuildTextBasedChannel | null, content: string, userIds: string[] = [], nonce?: string) {
  if (!channel) return null;
  return channel.send({ content, allowedMentions: { users: userIds }, ...(nonce ? { nonce, enforceNonce: true } : {}) });
}

/** Marker in an event channel's topic, so a channel made just before a restart is found again instead of made twice. */
export const channelMarker = (eventId: number) => `tn-event:${eventId}`;

/**
 * Discord allows two renames of one channel per ten minutes. The bot keeps to that itself (with a little slack), because
 * a third rename would otherwise wait in line for minutes and hold up the whole pass.
 */
const RENAME_WINDOW_MS = 10 * 60_000 + 30_000;
const RENAMES_PER_WINDOW = 2;
/** Wait this long before repeating the same re-sort. */
const RESORT_GAP_MS = 10 * 60_000;

export class EventRunner {
  private busy: Promise<void> | null = null;
  private stopping = false;
  private warned = new Set<string>();

  constructor(private readonly ctx: BotContext) {}

  private warnOnce(key: string, msg: string) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    log.warn(`[${this.ctx.guild.slug}] ${msg}`);
  }

  /** Runs a pass now (after the one in progress), e.g. so a /pop event's channel exists before the batphone goes out. */
  async runNow() {
    if (this.busy) await this.busy;
    await this.tick();
  }

  async tick() {
    if (this.busy || this.stopping || this.ctx.guild.settings.features.events === "off") return;
    const run = (async () => {
      const list = await this.ctx.run((db) => eventsNeedingWork(db));
      for (const ev of list) {
        if (this.stopping) return;
        try {
          await this.work(ev);
        } catch (err) {
          log.error(`[${this.ctx.guild.slug}] event ${ev.id} step failed`, err);
        }
      }
      if (this.stopping) return;
      // Items added on the site since the last pass.
      await announceSiteItems(this.ctx, (id) => messageNonce("li", id)).catch((err) => log.error(`[${this.ctx.guild.slug}] couldn't announce site items`, err));
      if (this.stopping) return;
      // Attendance overviews queued by a close warning.
      await sendAttendanceReviews(this.ctx, () => this.stopping).catch((err) => log.error(`[${this.ctx.guild.slug}] couldn't send attendance overviews`, err));
      if (this.stopping) return;
      await this.tidyChannels().catch((err) => log.error(`[${this.ctx.guild.slug}] couldn't tidy event channels`, err));
    })();
    this.busy = run.catch((err) => log.error(`[${this.ctx.guild.slug}] event pass failed`, err)).finally(() => {
      this.busy = null;
    });
    await this.busy;
  }

  /** What was last asked of Discord for each channel or category, so a request that didn't take isn't repeated every pass. */
  private renamed = new Map<string, { name: string; at: number[] }>();
  private sorted = new Map<string, { plan: string; at: number }>();

  /**
   * Keeps event channels easy to scan: named for the event's current date and
   * title, and in date order within their category, soonest at the top. Reads
   * only the gateway cache, and calls Discord only when something is off.
   */
  private async tidyChannels() {
    const guild = await this.ctx.discordGuild();
    const open = (await this.ctx.run((db) => eventsNeedingWork(db))).filter((e) => e.status !== "cancelled" && e.channelId);
    const byCategory = new Map<string, { id: string; position: number; startAt: Date; eventId: number }[]>();
    const now = Date.now();
    for (const ev of open) {
      const channel = guild.channels.cache.get(ev.channelId!);
      if (!channel || channel.type !== ChannelType.GuildText) continue;
      if (channel.parentId) {
        const list = byCategory.get(channel.parentId) ?? [];
        list.push({ id: channel.id, position: channel.rawPosition, startAt: ev.startAt, eventId: ev.id });
        byCategory.set(channel.parentId, list);
      }
      // The date, title or running state (🟢 active, 🟡 paused) changed: rename. Ask at most once per name, and no more
      // often than Discord allows; a change that has to wait is picked up by a later pass, with the state as it is then.
      const name = liveChannelName(ev, this.ctx.guild.timezone);
      const last = this.renamed.get(channel.id);
      const recent = (last?.at ?? []).filter((t) => now - t < RENAME_WINDOW_MS);
      if (channel.name !== name && last?.name !== name && recent.length < RENAMES_PER_WINDOW) {
        this.renamed.set(channel.id, { name, at: [...recent, now] });
        await channel.setName(name, `Event ${ev.id} changed`).catch((err) => log.warn(`[${this.ctx.guild.slug}] event ${ev.id}: couldn't rename its channel: ${(err as Error).message}`));
      }
    }
    for (const [category, channels] of byCategory) {
      const moves = channelOrderMoves(channels);
      if (!moves.length) {
        this.sorted.delete(category);
        continue;
      }
      // The same move asked a moment ago: give Discord's update time to arrive before asking again.
      const plan = JSON.stringify(moves);
      const last = this.sorted.get(category);
      if (last?.plan === plan && now - last.at < RESORT_GAP_MS) continue;
      this.sorted.set(category, { plan, at: now });
      await guild.channels.setPositions(moves.map((m) => ({ channel: m.id, position: m.position })));
    }
  }

  /** Stop starting new steps and wait for the one in progress, so a shutdown doesn't cut a step in half. */
  async stop() {
    this.stopping = true;
    await this.busy;
  }

  /** Does every step that is due for one event, in order. Awards are written when it is archived. */
  private async work(initial: EventRow) {
    await this.steps(initial);
  }

  /** Reads voice for kills (/event kill or the web), the time of death checkpoint (/tod or the first item) and an ended raid's final check recorded since the last pass. */
  private async killVoice(ev: EventRow) {
    const pending = await this.ctx.run((db) => pendingKills(db, ev.id));
    for (const k of pending) {
      const missed = Date.now() - k.takenAt.getTime() > KILL_VOICE_GRACE_MINUTES * 60_000;
      const ids = missed ? [] : await this.voiceMembers(ev);
      const r = await this.ctx.run((db) => recordKillVoice(db, k.id, ids, missed));
      if (!r) continue;
      const view = await this.ctx.run((db) => eventView(db, ev.id));
      const label = view?.ticks.find((t) => t.id === k.id)?.label ?? checkpointLabel(k);
      // An hourly raid's final check that was read is like any hourly check: shown in the panel, not posted.
      if (k.kind === "tick" && !missed && !ev.singleAward) continue;
      const channel = await this.channelOf(ev);
      const icon = k.kind === "tick" ? "📋 Final attendance:" : k.kind === "nokill" ? "🚫" : "☠️";
      // A single award raid: the read joined its one attendance list.
      const rolling = ev.singleAward && view ? rollingAttendance(view.ticks).length : null;
      await post(
        channel,
        rolling !== null
          ? missed
            ? `📋 Attendance for **${ev.title}** couldn't be read from voice because the bot was offline. If you were at the raid, add yourself with **My attendance** in the panel above.`
            : `📋 Attendance for **${ev.title}** updated from voice: ${rolling} at the raid. Missed? Use **My attendance** in the panel above.`
          : missed
          ? `${icon} **${label}** was recorded while the bot was offline, so voice wasn't read. If you were there, add yourself with **My attendance** in the panel above.`
          : `${icon} **${label}** recorded: ${r.recorded} in voice. Missed it? Use **My attendance** in the panel above.`,
        [],
        messageNonce("x", ev.id, k.id),
      );
    }
  }

  /** Discord user ids in the event's voice channel (the event's own, else the raid voice channel). */
  private async voiceMembers(ev: EventRow): Promise<string[]> {
    const voiceId = ev.voiceChannelId ?? this.ctx.guild.settings.channels.raidVoice;
    if (!voiceId) {
      this.warnOnce("voice", "No raid voice channel set in Settings and the event has none; attendance checkpoints will be empty.");
      return [];
    }
    const guild = await this.ctx.discordGuild();
    const voice = guild.channels.cache.get(voiceId) ?? (await guild.channels.fetch(voiceId).catch(() => null));
    return voice && voice.isVoiceBased() ? [...voice.members.filter((m) => !m.user.bot).keys()] : [];
  }

  private async steps(initial: EventRow) {
    let ev = initial;
    const done = new Set<string>();
    if (ev.status === "live" && ev.channelId) await this.killVoice(ev);
    for (let i = 0; i < 8; i++) {
      const ticks = await this.ctx.run((db) => listTicks(db, ev.id));
      const step = nextEventStep(ev, this.ctx.guild.settings, timedTickCount(ticks, ev));
      if (!step) return;
      // A step that comes back again made no progress (Discord error, missing channel): retry next pass.
      const key = step.kind === "tick" ? `tick:${step.idx}` : step.kind === "discord_event" ? `discord:${step.action}` : step.kind;
      if (this.stopping) return;
      if (done.has(key)) return;
      done.add(key);
      const seen = new Date();
      if (step.kind === "channel") await this.createChannel(ev);
      else if (step.kind === "reminder") await this.remind(ev);
      else if (step.kind === "clear_reminder") await this.clearReminder(ev);
      else if (step.kind === "start") await this.start(ev);
      else if (step.kind === "tick") await this.takeTick(ev, step.idx, step.missed);
      else if (step.kind === "archive") await this.archive(ev);
      else if (step.kind === "remove_cancelled") await this.removeCancelled(ev);
      else if (step.kind === "panel") await this.refreshPanel(ev, seen);
      else if (step.kind === "discord_event") await this.syncDiscordEvent(ev, step.action);
      else if (step.kind === "auto_close") await this.ctx.run((db) => autoCloseEvent(db, ev.id));
      else if (step.kind === "close_warning") await this.warnClose(ev);
      else if (step.kind === "close_notice") await this.closeNotice(ev);
      else if (step.kind === "no_show_ping") await this.pingNoShows(ev);
      else if (step.kind === "tod_note") await this.todNote(ev);
      else if (step.kind === "began_note") await this.beganNote(ev);
      else if (step.kind === "raid_conflict") await this.raidConflict(ev);
      const next = await this.ctx.run((db) => getEvent(db, ev.id));
      if (!next) return;
      // Stop if a step couldn't make progress (missing category, Discord error).
      if (step.kind === "channel" && (!next.channelId || !next.panelMessageId || !next.threadId)) return;
      ev = next;
    }
  }

  private categoryFor(ev: EventRow) {
    const ch = this.ctx.guild.settings.channels;
    return ev.testMode ? ch.eventTestCategory : ch.eventCategory;
  }

  /**
   * Makes the event channel, its pinned panel and its discussion thread. Each
   * piece is saved the moment it exists and the next pass carries on from
   * there, so a crash, restart or Discord error part way through never leaves
   * a second channel, panel or thread behind.
   */
  private async createChannel(ev: EventRow) {
    let channel = ev.channelId ? await this.channelOf(ev) : null;
    if (!channel) {
      channel = await this.findOrMakeChannel(ev);
      if (!channel) return;
      const saved = await this.ctx.run((db) => getEvent(db, ev.id));
      if (!saved) return;
      ev = saved;
    }
    if (!ev.panelMessageId) {
      await this.lockChannel(channel);
      const view = (await this.ctx.run((db) => eventView(db, ev.id)))!;
      const panel = await channel.send({ ...renderPanel(view, this.ctx), nonce: messageNonce("p", ev.id, channel.id), enforceNonce: true });
      await this.ctx.run((db) => setEventDiscord(db, ev.id, { panelMessageId: panel.id }));
      if (!panel.pinned) await panel.pin().catch(() => {});
    }
    if (!ev.threadId) {
      const name = `💬 ${ev.title}`.slice(0, 100);
      const me = this.ctx.client.user?.id;
      // A thread made just before a restart is still there: use it. The gateway
      // hands over active threads at login, so the cache has it without a request.
      let thread = channel.threads.cache.find((t) => t.ownerId === me && t.name === name && !t.archived);
      if (!thread) {
        thread = await channel.threads.create({ name, autoArchiveDuration: 10080, reason: "Event discussion" });
        await this.ctx.run((db) => setEventDiscord(db, ev.id, { threadId: thread!.id }));
        await thread.send({
          content: `Chat about **${ev.title}** here.${signupsOpen(ev) ? ` Sign up with the buttons in <#${channel.id}>.` : ""}`,
          allowedMentions: { parse: [] },
          nonce: messageNonce("t", ev.id, thread.id),
          enforceNonce: true,
        });
      } else {
        await this.ctx.run((db) => setEventDiscord(db, ev.id, { threadId: thread!.id }));
      }
      // Redraw so the panel links the thread.
      await this.ctx.run((db) => markPanelDirty(db, ev.id));
    }
  }

  /** The event's channel: one already made for it (found by the topic marker), or a new one. */
  private async findOrMakeChannel(ev: EventRow): Promise<TextChannel | null> {
    const parent = this.categoryFor(ev);
    if (!parent) {
      // Never put a test event in a public place: wait for the category to be set.
      this.warnOnce(`cat:${ev.testMode}`, `No ${ev.testMode ? "test " : ""}event category set in Settings; event channels wait until it is.`);
      return null;
    }
    const guild = await this.ctx.discordGuild();
    const marker = channelMarker(ev.id);
    const existing = guild.channels.cache.find((c) => c.type === ChannelType.GuildText && c.topic?.includes(marker)) as TextChannel | undefined;
    if (existing) {
      log.info(`[${this.ctx.guild.slug}] event ${ev.id}: found its channel #${existing.name} from before a restart; using it`);
      // Its panel and thread, if any, aren't known: look for a panel the bot already pinned there.
      const pins = await existing.messages.fetchPinned().catch(() => null);
      const me = this.ctx.client.user?.id;
      const panel = pins?.find((m) => m.author.id === me && isPanelOf(m.components.map((row) => row.toJSON()), ev.id));
      await this.ctx.run((db) => setEventDiscord(db, ev.id, { channelId: existing.id, panelMessageId: panel?.id ?? null, threadId: null }));
      return existing;
    }
    const channel = await guild.channels.create({
      name: liveChannelName(ev, this.ctx.guild.timezone),
      type: ChannelType.GuildText,
      parent,
      topic: `${signupsOpen(ev) ? "Sign up with the buttons in the pinned message before the event starts." : "Event details are in the pinned message."} (${marker})`,
      reason: `Event ${ev.id}: ${ev.title}`,
    });
    // Save it before anything else can fail, so the next pass never makes a second one.
    await this.ctx.run((db) => setEventDiscord(db, ev.id, { channelId: channel.id, panelMessageId: null, threadId: null }));
    return channel;
  }

  /** Channel permissions. Safe to repeat; done again whenever the panel is (re)posted so a restart can't skip it. */
  private async lockChannel(channel: TextChannel) {
    const guild = channel.guild;
    // Only the bot posts in the event channel, so the panel stays on top; people talk in the thread.
    await channel.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: false, SendMessagesInThreads: true, CreatePublicThreads: false, CreatePrivateThreads: false });
    // The bot keeps full use of its channel even inside a hidden category.
    await channel.permissionOverwrites.edit(guild.members.me!, {
      ViewChannel: true,
      ReadMessageHistory: true,
      SendMessages: true,
      EmbedLinks: true,
      ManageMessages: true,
      ManageThreads: true,
      CreatePublicThreads: true,
      SendMessagesInThreads: true,
    });
  }

  private async channelOf(ev: EventRow) {
    const guild = await this.ctx.discordGuild();
    const channel = await fetchText(guild, ev.channelId);
    if (!channel && ev.channelId) {
      // Deleted by hand: forget it so a fresh channel is made.
      await this.ctx.run((db) => setEventDiscord(db, ev.id, { channelId: null, threadId: null, panelMessageId: null }));
    }
    return channel;
  }

  async refreshPanel(ev: EventRow, seenAt = new Date()) {
    const channel = await this.channelOf(ev);
    if (!channel || !ev.panelMessageId) return;
    const view = (await this.ctx.run((db) => eventView(db, ev.id)))!;
    try {
      // Edit by id: no fetch, so no extra request and no need for Read Message History.
      await channel.messages.edit(ev.panelMessageId, renderPanel(view, this.ctx));
    } catch (err) {
      // Only post a new panel when the old one is really gone (deleted by hand).
      // Anything else (a timeout, a rate limit, a permission problem) is retried
      // on the next pass instead of leaving a second panel in the channel.
      if ((err as { code?: number }).code !== 10008) throw err; // Unknown Message
      // The nonce is tied to the lost panel, so two redraws racing here (a button
      // press and the timed pass) still make only one replacement.
      const msg = await channel.send({ ...renderPanel(view, this.ctx), nonce: messageNonce("p", ev.id, ev.panelMessageId), enforceNonce: true });
      await this.ctx.run((db) => setEventDiscord(db, ev.id, { panelMessageId: msg.id }));
      if (!msg.pinned) await msg.pin().catch(() => {});
    }
    await this.ctx.run((db) => clearPanelDirty(db, ev.id, seenAt));
  }

  private async remind(ev: EventRow) {
    const ids = await this.ctx.run((db) => reminderMemberIds(db, ev.id));
    const channel = await this.channelOf(ev);
    let messageId: string | null = null;
    if (ids.length) {
      // The times are in the nonce so a reminder for a changed time isn't taken for a repeat of the old one.
      const nonce = messageNonce("r", ev.id, unix(ev.startAt), ev.reminderMinutes ?? "d");
      const msg = await post(channel, `⏰ **${ev.title}** starts <t:${unix(ev.startAt)}:R>. ${ids.map((id) => `<@${id}>`).join(" ")}`, ids, nonce);
      messageId = msg?.id ?? null;
    }
    await this.ctx.run((db) => markReminderSent(db, ev.id, messageId));
  }

  /** Deletes the start reminder once the event begins (or its time changed), so nobody takes it for an attendance check. */
  private async clearReminder(ev: EventRow) {
    const channel = await this.channelOf(ev);
    if (channel && ev.reminderMessageId) {
      try {
        await channel.messages.delete(ev.reminderMessageId);
      } catch (err) {
        // Discord refused (already deleted, no permission): trying again won't help. Anything else is retried next pass.
        if (!(err instanceof DiscordAPIError)) throw err;
        if (err.code !== 10008) log.warn(`[${this.ctx.guild.slug}] event ${ev.id}: couldn't delete the start reminder: ${err.message}`); // 10008 = Unknown Message
      }
    }
    await this.ctx.run((db) => clearReminderMessage(db, ev.id));
  }

  /**
   * Three hours before the automatic close: the event's creator and everyone
   * marked as an item's winner get a heads-up in the channel (Dustin,
   * 2027-01-01; it used to ping the officer role).
   */
  private async warnClose(ev: EventRow) {
    const channel = await this.channelOf(ev);
    const closeAt = new Date(ev.startAt.getTime() + AUTO_CLOSE_HOURS * 3_600_000);
    // Test events live in a hidden category: ping only the creator there.
    const winners = ev.testMode ? [] : (await this.ctx.run((db) => listEventLoot(db, ev.id))).map((l) => l.memberId).filter((id): id is string => !!id);
    const users = closeWarningUsers(ev.createdBy, winners);
    // With DKP on for everyone, each attendee is sent their own overview to check (queued here, sent a few per pass).
    const reviews = sendsAttendanceReviews(this.ctx.guild, ev);
    if (channel) {
      await channel.send({
        content: closeWarningText(ev.title, unix(closeAt), users, reviews),
        allowedMentions: { users, roles: [] },
        nonce: messageNonce("w", ev.id),
        enforceNonce: true,
      });
    }
    // Queued together with the mark, so a restart neither skips the overviews nor queues them twice.
    await this.ctx.run((db) =>
      db.transaction(async (tx) => {
        await queueAttendanceReviews(tx, this.ctx.guild, ev);
        await markEventNotice(tx, ev.id, "closeWarned");
      }),
    );
  }

  /** A DKP raid was scheduled over this no-DKP event: its creator is told here, once. */
  private async raidConflict(ev: EventRow) {
    const raid = ev.raidConflict;
    if (raid) {
      const channel = await this.channelOf(ev);
      const users = ev.createdBy ? [ev.createdBy] : [];
      const at = unix(new Date(raid.startAt));
      await post(
        channel,
        `⚠️ ${users.map((u) => `<@${u}>`).join(" ")} A DKP raid, **${raid.title}**, was scheduled for <t:${at}:F> (<t:${at}:R>), which overlaps **${ev.title}**. Please move or cancel this event.`,
        users,
        messageNonce("r", ev.id, at),
      );
    }
    await this.ctx.run((db) => clearRaidConflict(db, ev.id));
  }

  /** A batphone event: remind the raid how to record the time of death. */
  private async todNote(ev: EventRow) {
    const channel = await this.channelOf(ev);
    const view = ev.mobId ? await this.ctx.run((db) => eventView(db, ev.id)) : null;
    // Only mobs with a respawn time take a time of death.
    if (view?.mobTimed) await post(channel, todInstructions(view.mobName ?? ev.title), [], messageNonce("d", ev.id));
    await this.ctx.run((db) => markEventNotice(db, ev.id, "todNote"));
  }

  /** The raid has started: say so once in its channel, with links to its thread and its page on the site. */
  private async beganNote(ev: EventRow) {
    const channel = await this.channelOf(ev);
    // guild_domains is a platform table (no row-level security), so read it on the platform connection.
    const site = (await guildSiteUrl(platformDb(), this.ctx.guild, this.ctx.config)).replace(/\/$/, "");
    await post(channel, beganMessage({ threadId: ev.threadId, eventUrl: `${site}/schedule/${ev.id}` }), [], messageNonce("b", ev.id));
    await this.ctx.run((db) => markEventNotice(db, ev.id, "beganNote"));
  }

  /** Once closed (by hand or on its own): items lock, attendance stays editable. A mob event with no time of death takes the close time. */
  private async closeNotice(ev: EventRow) {
    const channel = await this.channelOf(ev);
    const archiveAt = archiveTime(ev, this.ctx.guild.settings);
    const rough = await this.ctx.run((db) => inferTod(db, ev, "close", ev.closedAt ?? new Date()));
    const mob = rough ? ((await this.ctx.run((db) => eventView(db, ev.id)))?.mobName ?? ev.title) : null;
    const todLine = rough && mob ? `\n⚠️ Nobody recorded a time of death, so a rough one was set from the close: <t:${unix(rough)}:f>. If you know the real time, use \`/tod mob:${mob} minutes_ago:<minutes>\`.` : "";
    await post(channel, `🔒 **${ev.title}** is closed. Items are now locked; if one is wrong or missing, an officer can still fix it until the event is archived. You can still fix your attendance with **My attendance** in the panel until the event is archived <t:${unix(archiveAt)}:R>.${todLine}`, [], messageNonce("c", ev.id));
    await this.ctx.run((db) => markEventNotice(db, ev.id, "closeNotice"));
  }

  /** A day before the archive: people who said Going but aren't on any checkpoint get one ping. */
  private async pingNoShows(ev: EventRow) {
    const ids = await this.ctx.run((db) => noShowMemberIds(db, ev.id));
    if (ids.length) {
      const channel = await this.channelOf(ev);
      const archiveAt = archiveTime(ev, this.ctx.guild.settings);
      await post(
        channel,
        `👋 ${ids.map((id) => `<@${id}>`).join(" ")} you signed up for **${ev.title}** but aren't on its attendance. If you were there, add yourself with **My attendance** in the panel before it's archived <t:${unix(archiveAt)}:R>.`,
        ids,
        messageNonce("n", ev.id),
      );
    }
    await this.ctx.run((db) => markEventNotice(db, ev.id, "noShowPinged"));
  }

  /** Redraws an event's panel now (after /event item), instead of on the next pass. */
  async redrawSoon(eventId: number) {
    const ev = await this.ctx.run((db) => getEvent(db, eventId));
    if (ev) await this.refreshPanel(ev).catch((e) => log.error("panel refresh failed", e));
  }

  private async start(ev: EventRow) {
    const next = await this.ctx.run((db) => startEvent(db, ev.id, this.ctx.guild.timezone, this.ctx.guild));
    if (next) log.info(`[${this.ctx.guild.slug}] created next week's event ${next.id} (${next.title})`);
  }

  private async takeTick(ev: EventRow, idx: number, missed = false) {
    // A missed checkpoint: the bot was offline when it was due; don't credit whoever is in voice now.
    const ids = missed ? [] : await this.voiceMembers(ev);
    const result = await this.ctx.run((db) => recordTick(db, ev.id, idx, ids, ids.length, missed));
    if (!result) return;
    const channel = await this.channelOf(ev);
    const label = idx === 0 ? "On time" : `Hour ${idx}`;
    if (ev.singleAward) {
      // One rolling attendance: the start is announced, later reads just join it.
      if (idx === 0) {
        await post(
          channel,
          missed
            ? `📋 Attendance for **${ev.title}** couldn't be read from voice because the bot was offline. If you were at the raid, add yourself with **My attendance** in the panel above.`
            : `📋 Attendance for **${ev.title}** started: ${result.recorded} in voice. It's read again when the raid is marked Kill or No Kill. Missed? Use **My attendance** in the panel above.`,
          [],
          messageNonce("k", ev.id, idx),
        );
      }
      return;
    }
    // A check that was taken isn't posted: its count is in the panel's Attendance line, and My attendance fixes it.
    // Only a missed one is said, since nobody is on it until they add themselves.
    if (!missed) return;
    await post(
      channel,
      `📋 **${label}** attendance was missed because the bot was offline. If you were there, add yourself with **My attendance** in the panel above.`,
      [],
      messageNonce("k", ev.id, idx),
    );
  }

  private async archiveChannel(ev: EventRow): Promise<TextChannel | null> {
    const guild = await this.ctx.discordGuild();
    const parent = this.categoryFor(ev);
    if (!ev.testMode) {
      const set = await fetchText(guild, this.ctx.guild.settings.channels.eventArchive);
      if (set) return set;
    }
    if (!parent) return null;
    const name = ev.testMode ? "event-archive-test" : "event-archive";
    const existing = guild.channels.cache.find((c) => c.type === ChannelType.GuildText && c.parentId === parent && c.name === name) as TextChannel | undefined;
    if (existing) return existing;
    const created = await guild.channels.create({ name, type: ChannelType.GuildText, parent, reason: "Event synopses" });
    await created.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: false });
    return created;
  }

  private async archive(ev: EventRow) {
    // Make sure the Discord event doesn't stay "happening now".
    if (ev.discordEventId && (ev.discordEventStatus ?? 1) < DISCORD_EVENT_STATUS.completed) {
      await this.syncDiscordEvent(ev, "complete").catch((e) => log.warn(`[${this.ctx.guild.slug}] event ${ev.id}: couldn't complete Discord event: ${(e as Error).message}`));
    }
    // A no-DKP event leaves no attendance or items to record: no synopsis.
    if (!ev.synopsisPostedAt && ev.awardsDkp) {
      const view = (await this.ctx.run((db) => eventView(db, ev.id)))!;
      const target = await this.archiveChannel(ev);
      const parts = eventSynopsis(view, this.ctx.guild.timezone);
      for (const [i, part] of parts.entries()) await post(target, part, [], messageNonce("s", ev.id, i));
      // Recorded before the channel is deleted: if the delete fails or the bot
      // restarts, the next pass only retries the delete.
      await this.ctx.run((db) => markSynopsisPosted(db, ev.id));
    }
    const guild = await this.ctx.discordGuild();
    const channel = await fetchText(guild, ev.channelId);
    if (channel) await channel.delete(`Event ${ev.id} archived`);
    // Points count from here: the event's awards are written as it is archived.
    const r = await this.ctx.run((db) => archiveWithAwards(db, this.ctx.guild, ev.id));
    if (r?.written) log.info(`[${this.ctx.guild.slug}] event ${ev.id}: ${r.written} award rows written`);
  }

  // -------------------------------------------------------------------------
  // The matching Discord event (the server's Events list)
  // -------------------------------------------------------------------------

  private async discordEventFields(ev: EventRow) {
    const serverId = this.ctx.serverId;
    const link = ev.channelId ? `https://discord.com/channels/${serverId}/${ev.channelId}` : null;
    const guild = await this.ctx.discordGuild();
    const channel = ev.channelId ? await fetchText(guild, ev.channelId) : null;
    const lines = [ev.description?.trim() || null, link ? `${signupsOpen(ev) ? "Sign up and chat" : "Chat"} in the event channel: ${link}` : null, "Clicking Interested does not sign you up."];
    const image = ev.imageId ? await this.ctx.run((db) => getEventImage(db, ev.imageId!)) : null;
    return {
      name: ev.title.slice(0, 100),
      scheduledStartTime: ev.startAt,
      // Discord needs an end time for events outside a voice channel.
      scheduledEndTime: new Date(ev.startAt.getTime() + DISCORD_EVENT_HOURS * 3_600_000),
      description: clip(lines.filter(Boolean).join("\n\n"), 1000),
      entityMetadata: { location: (signupsOpen(ev) ? `Sign up in ${channel ? `#${channel.name}` : "the event channel"}` : channel ? `#${channel.name}` : "The event channel").slice(0, 100) },
      image: image ? image.bytes : null,
    };
  }

  /** Brings the Discord event in line with the event: create, update, or change its status. */
  async syncDiscordEvent(ev: EventRow, action: DiscordEventAction) {
    const guild = await this.ctx.discordGuild();
    const S = DISCORD_EVENT_STATUS;
    try {
      if (action === "create") {
        // A Discord event made just before a restart, before its id was saved:
        // adopt it rather than make a second one. Ours link the event channel.
        const me = this.ctx.client.user?.id;
        const orphan = ev.channelId
          ? guild.scheduledEvents.cache.find(
              (e) => e.creatorId === me && !!e.description?.includes(`/${ev.channelId}`) && (e.status === GuildScheduledEventStatus.Scheduled || e.status === GuildScheduledEventStatus.Active),
            )
          : undefined;
        if (orphan) {
          log.info(`[${this.ctx.guild.slug}] event ${ev.id}: found its Discord event from before a restart; using it`);
          await this.ctx.run((db) => markDiscordEvent(db, ev.id, { discordEventId: orphan.id, status: orphan.status }));
          return;
        }
        const created = await guild.scheduledEvents.create({
          ...(await this.discordEventFields(ev)),
          privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
          entityType: GuildScheduledEventEntityType.External,
          reason: `Event ${ev.id}: ${ev.title}`,
        });
        await this.ctx.run((db) => markDiscordEvent(db, ev.id, { discordEventId: created.id, synced: true, status: S.scheduled }));
        return;
      }
      const id = ev.discordEventId!;
      if (action === "update") {
        await guild.scheduledEvents.edit(id, await this.discordEventFields(ev));
        await this.ctx.run((db) => markDiscordEvent(db, ev.id, { synced: true }));
        return;
      }
      const current = ev.discordEventStatus ?? S.scheduled;
      if (action === "cancel") {
        // The event was deleted: delete its Discord event too (works in any state, even active or ended).
        await guild.scheduledEvents.delete(id);
        await this.ctx.run((db) => markDiscordEvent(db, ev.id, { discordEventId: "", status: S.cancelled }));
        return;
      }
      // Discord only goes scheduled → active → completed.
      if (current < S.active) await guild.scheduledEvents.edit(id, { status: GuildScheduledEventStatus.Active });
      if (action === "complete") await guild.scheduledEvents.edit(id, { status: GuildScheduledEventStatus.Completed });
      await this.ctx.run((db) => markDiscordEvent(db, ev.id, { status: action === "complete" ? S.completed : S.active }));
    } catch (err) {
      if ((err as { code?: number }).code === 10070) {
        // Deleted by hand in Discord: leave it gone.
        await this.ctx.run((db) => markDiscordEvent(db, ev.id, { discordEventId: "" }));
        return;
      }
      if (action !== "create" && action !== "update" && (err as { status?: number }).status === 400) {
        // Discord already moved it on (it ends events itself at their end time): stop trying.
        const status = action === "cancel" ? S.cancelled : action === "complete" ? S.completed : S.active;
        await this.ctx.run((db) => markDiscordEvent(db, ev.id, { status }));
        return;
      }
      throw err;
    }
  }

  /** Someone clicked Interested on one of our Discord events: point them at the real signup. */
  async onInterested(discordEventId: string, user: User) {
    if (user.bot) return;
    const ev = await this.ctx.run((db) => findEventByDiscordEvent(db, discordEventId));
    if (!ev || !ev.channelId || !signupsOpen(ev)) return; // nothing to sign up for once it has begun
    const status = await this.ctx.run((db) => memberSignupStatus(db, ev.id, user.id));
    if (status === "going" || status === "tentative") return;
    // One DM per person per event, remembered in the database so a restart (or
    // clicking Interested off and on) doesn't send it again.
    if (!(await this.ctx.run((db) => claimInterestNudge(db, ev.id, user.id)))) return;
    const link = `https://discord.com/channels/${this.ctx.serverId}/${ev.channelId}`;
    try {
      await user.send({
        content: `Thanks for your interest in **${ev.title}** (<t:${unix(ev.startAt)}:F>). Clicking Interested doesn't sign you up. To sign up, use the Going or Tentative buttons in the event channel: ${link}`,
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      // DMs closed (50007): nothing more we can do, and trying again won't help.
      // Anything else (Discord busy) frees the claim so the next click tries again.
      if ((err as { code?: number }).code !== 50007) {
        await this.ctx.run((db) => releaseInterestNudge(db, ev.id, user.id)).catch(() => {});
      }
    }
  }

  private async removeCancelled(ev: EventRow) {
    const guild = await this.ctx.discordGuild();
    const channel = await fetchText(guild, ev.channelId);
    if (channel) await channel.delete(`Event ${ev.id} deleted`);
    await this.ctx.run((db) => purgeDeletedEvent(db, ev.id));
  }
}

// ---------------------------------------------------------------------------
// Buttons and pickers
// ---------------------------------------------------------------------------

const ephemeral = { flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] as never[] } } as const;

/** `dmActor`: the interaction came from a DM with the bot (the attendance overview), where there is no server member to read roles from. */
export async function handleEventInteraction(ctx: BotContext, runner: EventRunner | undefined, interaction: ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction, dmActor?: Actor) {
  const [, action, rawId, extra] = interaction.customId.split(":");
  const eventId = Number(rawId);
  if (!dmActor && !interaction.inCachedGuild()) return;
  const actor = dmActor ?? ctx.actorFor((interaction as ButtonInteraction<"cached">).member);
  if (dmActor && !DM_ACTIONS.has(action ?? "") && !ITEM_ACTIONS.has(action ?? "")) throw new UserError("That only works in the event's channel.");
  if (!featureEnabled(ctx.guild.settings, "events", actor.access)) throw new UserError("Events aren't turned on for you yet.");
  const ev = await ctx.run((db) => getEvent(db, eventId));
  if (!ev) throw new UserError("That event no longer exists.");
  const redraw = async () => {
    const fresh = await ctx.run((db) => getEvent(db, eventId));
    if (fresh && runner) await runner.refreshPanel(fresh).catch((e) => log.error("panel refresh failed", e));
  };

  if (ITEM_ACTIONS.has(action ?? "")) return handleItemButtons(ctx, actor, ev, interaction, action!);
  // Everything below is a button or a pick list.
  if (interaction.isModalSubmit()) return;

  if (interaction.isButton() && action === "signup") {
    // A panel that hasn't been redrawn yet can still show the buttons for a moment after the start.
    if (!signupsOpen(ev)) throw new UserError("Signups are closed: this event has already started.");
    const status = extra as SignupStatus;
    if (status === "declined") {
      await interaction.deferReply(ephemeral);
      const r = await ctx.run((db) => setSignup(db, actor, ctx.guild, eventId, "declined", null));
      await interaction.editReply(`You're marked **Can't make it** for ${ev.title}.`);
      await announcePromotions(ctx, ev, r.promoted);
      return redraw();
    }
    const chars = await ctx.run((db) => signupCharacters(db, interaction.user.id));
    if (!chars.length) {
      const url = ctx.config.web.url.replace(/\/$/, "");
      throw new UserError(`You have no characters on the roster yet. Add one with \`/character add\` or at ${url}/characters, then sign up.`);
    }
    if (chars.length === 1) {
      await interaction.deferReply(ephemeral);
      const r = await ctx.run((db) => setSignup(db, actor, ctx.guild, eventId, status, chars[0]!.id));
      await interaction.editReply(signupMessage(ev.title, r.status, r.characterName, r.groupName, r.waitlisted));
      await sendLevelNote(ctx, interaction, r);
      await announcePromotions(ctx, ev, r.promoted);
      return redraw();
    }
    const menu = new StringSelectMenuBuilder()
      .setCustomId(ID.pick(eventId, status))
      .setPlaceholder("Pick a character")
      .addOptions(
        chars.slice(0, 25).map((c) => ({
          label: c.name,
          description: [c.level ? `Level ${c.level}` : null, c.className].filter(Boolean).join(" ") || "No class set",
          value: String(c.id),
        })),
      );
    await interaction.reply({
      ...ephemeral,
      content: `Which character are you bringing to **${ev.title}** (${STATUS_WORD[status]})?`,
      components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)],
    });
    return;
  }

  if (interaction.isStringSelectMenu() && action === "pick") {
    const status = extra as SignupStatus;
    await interaction.deferUpdate();
    const r = await ctx.run((db) => setSignup(db, actor, ctx.guild, eventId, status, Number(interaction.values[0])));
    await interaction.editReply({ content: signupMessage(ev.title, r.status, r.characterName, r.groupName, r.waitlisted), components: [] });
    await sendLevelNote(ctx, interaction, r);
    await announcePromotions(ctx, ev, r.promoted);
    return redraw();
  }

  if (interaction.isButton() && action === "stop") {
    // Can't be undone, so ask first.
    requireRaidControl(actor, ctx.guild, ev);
    const final = await ctx.run((db) => takesFinalCheck(db, ev));
    await interaction.reply({
      ...ephemeral,
      content: `Stop **${ev.title}** for good? It can't be restarted.${final ? ` If the last attendance was over ${FINAL_CHECK_MINUTES} minutes ago, a final one is taken from voice right away.` : ""} To take a break, use Pause Event instead.`,
      components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(ID.stopConfirmed(eventId)).setLabel("Yes, stop it").setStyle(ButtonStyle.Danger))],
    });
    return;
  }

  if (interaction.isButton() && (action === "pause" || action === "resume" || action === "stopyes")) {
    const op = action === "stopyes" ? "end" : action;
    const r = await ctx.run((db) => controlRaid(db, actor, ctx.guild, eventId, op));
    const message = { content: raidControlMessage(op, r, actor.name), allowedMentions: { parse: [] as never[] } };
    if (op === "end") {
      await interaction.update({ content: "Stopped.", components: [] });
      await interaction.followUp(message);
      // Read voice for the final check now, before people leave.
      if (r.final) await runner?.runNow().catch((e) => log.error("final attendance failed", e));
    } else await interaction.reply(message);
    return redraw();
  }

  if (interaction.isButton() && action === "att") {
    const [ticks, mine] = await Promise.all([ctx.run((db) => listTicks(db, eventId)), ctx.run((db) => myTickIds(db, eventId, interaction.user.id))]);
    if (!ticks.length) throw new UserError("No attendance has been taken yet.");
    if (ev.status === "archived" || ev.status === "cancelled") throw new UserError("That event is over.");
    if (ev.singleAward) {
      // One attendance list for the whole raid: no checkpoints to pick from, just the raid itself.
      const there = mine.length > 0;
      await interaction.reply({
        ...ephemeral,
        content: there ? `You're on the attendance for **${ev.title}**.` : `You're not on the attendance for **${ev.title}**. Were you there?`,
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            there
              ? new ButtonBuilder().setCustomId(ID.rolling(eventId, false)).setLabel(clip(`I wasn't at ${ev.title}`, 80)).setStyle(ButtonStyle.Secondary)
              : new ButtonBuilder().setCustomId(ID.rolling(eventId, true)).setLabel(clip(`I was at ${ev.title}`, 80)).setStyle(ButtonStyle.Success),
          ),
        ],
      });
      return;
    }
    const menu = new StringSelectMenuBuilder()
      .setCustomId(ID.ticks(eventId))
      .setPlaceholder("Checkpoints you were at")
      .setMinValues(0)
      .setMaxValues(Math.min(ticks.length, 25))
      .addOptions(
        ticks.map((t) => {
          const p = toZonedInputs(t.takenAt, ctx.guild.timezone);
          return { label: tickLabel(t.idx), description: `Taken at ${p.time}`, value: String(t.id), default: mine.includes(t.id) };
        }).slice(-25),
      );
    await interaction.reply({
      ...ephemeral,
      content: `Your attendance for **${ev.title}**. Select every checkpoint you were at, then click away to save.`,
      components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)],
    });
    return;
  }

  if (interaction.isButton() && (action === "kill" || action === "nokill")) {
    if (ev.singleAward) {
      const r = await ctx.run((db) => setSingleOutcome(db, actor, ctx.guild, ev, action === "kill" ? "kill" : "no_kill"));
      if (!r.changed) await interaction.reply({ ...ephemeral, content: `**${ev.title}** is already marked ${r.word}.` });
      else {
        await interaction.reply({
          content: `${action === "kill" ? "☠️" : "🚫"} **${ev.title}** was marked **${r.word}** by ${actor.name}${r.from ? ` (was ${r.from})` : ""}. Everyone on its attendance gets the ${r.word} award.${r.read ? " Reading who is in voice…" : ""} Pressed the wrong one? Press the other button.`,
          allowedMentions: { parse: [] as never[] },
        });
        if (r.read) await runner?.runNow().catch((e) => log.error("attendance read failed", e));
      }
      return redraw();
    }
    // Everyone sees the buttons (Discord can't hide one); only officers can use them.
    if (!actor.access?.isOfficer) throw new PermissionError("Only officers can use Add Kill and Add No-Kill.");
    const label = action === "kill" ? await ctx.run(async (db) => { const k = await recordKill(db, actor, ctx.guild, ev); return checkpointLabel(k.tick, k.mobName); }) : checkpointLabel((await ctx.run((db) => recordNoKill(db, actor, ctx.guild, ev))).tick);
    await interaction.reply({ content: `${action === "kill" ? "☠️" : "🚫"} ${label} recorded at **${ev.title}** by ${actor.name}. Reading who is in voice…`, allowedMentions: { parse: [] as never[] } });
    await runner?.runNow().catch((e) => log.error("attendance read failed", e));
    return redraw();
  }

  if (interaction.isButton() && action === "roll") {
    await interaction.deferUpdate();
    const on = extra === "on";
    await ctx.run((db) => setRollingAttendance(db, actor, ctx.guild, eventId, interaction.user.id, on));
    await interaction.editReply({ content: on ? `Saved. You're on the attendance for **${ev.title}**.` : `Saved. You're off the attendance for **${ev.title}**.`, components: [] });
    return redraw();
  }

  if (interaction.isStringSelectMenu() && action === "ticks") {
    await interaction.deferUpdate();
    const ticks = interaction.values.map(Number);
    const r = await ctx.run((db) => setTickAttendance(db, actor, ctx.guild, eventId, interaction.user.id, ticks));
    const all = await ctx.run((db) => listTicks(db, eventId));
    const names = all.filter((t) => ticks.includes(t.id)).map((t) => tickLabel(t.idx));
    await interaction.editReply({
      content: r.added.length || r.removed.length ? `Saved. You're at: ${names.join(", ") || "none"}.` : `No changes. You're at: ${names.join(", ") || "none"}.`,
      components: [],
    });
    return redraw();
  }

  if (interaction.isButton() && action === "close") {
    // Old panels may still show the retired Close button until they redraw.
    await interaction.reply({ ...ephemeral, content: "Events close on their own 24 hours after they start." });
    return redraw();
  }
}

/** After a signup is confirmed: a private heads-up when the character looks outside the event's levels. */
export function levelNote(r: Pick<SignupResult, "levelWarning" | "minLevel" | "characterLevel" | "characterName"> & { maxLevel?: number | null }, webUrl: string) {
  const levels = levelRangeText(r);
  if (!r.levelWarning || !levels) return null;
  const who = r.characterName ? `**${r.characterName}**` : "Your character";
  const level = r.levelWarning === "missing" ? "has no level on the roster" : `is level ${r.characterLevel} on the roster`;
  return `ℹ️ This event is for ${levels} and ${who} ${level}. You're still signed up. If the roster level is out of date, fix it on your My characters page: ${webUrl.replace(/\/$/, "")}/characters`;
}

async function sendLevelNote(ctx: BotContext, interaction: ButtonInteraction | StringSelectMenuInteraction, r: SignupResult) {
  const content = levelNote(r, ctx.config.web.url);
  if (content) await interaction.followUp({ ...ephemeral, content }).catch((e) => log.error("level note failed", e));
}

function signupMessage(title: string, status: SignupStatus, character: string | null, group: string | null, waitlisted: boolean) {
  if (status === "declined") return `You're marked **Can't make it** for ${title}.`;
  const as = character ? ` as **${character}**${group ? ` (${group})` : ""}` : "";
  if (status === "tentative") return `You're **Tentative** for ${title}${as}.`;
  return waitlisted
    ? `That role or the event is full, so you're on the **waitlist** for ${title}${as}. You'll be pinged if a spot opens.`
    : `You're **Going** to ${title}${as}.`;
}

async function announcePromotions(ctx: BotContext, ev: EventRow, ids: string[]) {
  if (!ids.length || !ev.channelId) return;
  const guild = await ctx.discordGuild();
  const channel = await fetchText(guild, ev.channelId);
  await post(channel, `✅ A spot opened up: ${ids.map((id) => `<@${id}>`).join(" ")} ${ids.length === 1 ? "is" : "are"} now Going to **${ev.title}**.`, ids);
}
