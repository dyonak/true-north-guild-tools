import { ChannelType, PermissionFlagsBits, type Client, type GuildBasedChannel, type Message } from "discord.js";
import {
  applyImportPage,
  applyItemScrape,
  dueItemImport,
  failIcon,
  failImportPage,
  fetchBucketRows,
  fetchIconFile,
  iconNameQuery,
  iconNeedsFor,
  nextIconNameCheck,
  nextIconToFetch,
  saveIconName,
  saveItemIconId,
  wikiKind,
  saveIcon,
  startIconImportOnce,
  ICON_GAP_MS,
  nextImportQuery,
  applyZoneScrape,
  failScrape,
  fetchMobPage,
  fetchWikiItem,
  historyScanStarted,
  itemLinksIn,
  nextHistoryChannel,
  nextScrape,
  queueItemLinks,
  queueZoneChecks,
  recordHistoryPage,
  scrapingEnabled,
  startHistoryScan,
  IMPORT_GAP_MS,
  UserError,
  type Actor,
} from "@tn/core";
import type { BotContext } from "./context";
import { log } from "./log";

/**
 * Wiki reads are spaced out for the whole bot process (every guild shares
 * them), so the wikis see at most one page every few seconds from us.
 */
const WIKI_GAP_MS = 3_000;
/**
 * Pages of message history are spaced out per Discord connection. discord.js
 * also waits out Discord's own rate-limit buckets, but the gap keeps the
 * one-time read to a trickle so commands, panels and the audit feed running
 * at the same time never wait behind it.
 */
const HISTORY_GAP_MS = 2_500;
/** Pause history reads for this long after Discord tells this connection to slow down. */
const HISTORY_BACKOFF_MS = 60_000;
/** Longest one pass keeps working before it hands back (passes run every SCRAPE_TICK_MS). */
const PASS_BUDGET_MS = 20_000;

/** When the last icon picture was fetched, for the whole bot process (icons are shared by every guild). */
let lastIconAt = 0;
/** Put on a message whose item link added an item to the list. */
const SAVED_EMOJI = "💾";

let wikiChain: Promise<unknown> = Promise.resolve();
let lastWikiAt = 0;

/** Runs `fn` after the previous wiki read, at least WIKI_GAP_MS after it. */
function wikiSlot<T>(fn: () => Promise<T>): Promise<T> {
  const run = wikiChain.then(async () => {
    const wait = lastWikiAt + WIKI_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      return await fn();
    } finally {
      lastWikiAt = Date.now();
    }
  });
  wikiChain = run.catch(() => undefined);
  return run;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Per-connection pacing for history reads, plus a pause after a 429 on that connection. */
const historyLanes = new WeakMap<Client, { lastAt: number; pausedUntil: number }>();

export function noteRateLimited(client: Client) {
  const lane = historyLanes.get(client) ?? { lastAt: 0, pausedUntil: 0 };
  lane.pausedUntil = Date.now() + HISTORY_BACKOFF_MS;
  historyLanes.set(client, lane);
}

function historyLane(client: Client) {
  let lane = historyLanes.get(client);
  if (!lane) historyLanes.set(client, (lane = { lastAt: 0, pausedUntil: 0 }));
  return lane;
}

function errorText(err: unknown) {
  if (err instanceof UserError) return err.message;
  const e = err as Error;
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return "The wiki took too long to answer.";
  return e?.message ? `Couldn't read the wiki page (${e.message.slice(0, 120)})` : "Couldn't read the wiki page.";
}

/** Channels whose history the bot can read: text and announcement channels, and their active threads. */
function readableChannels(ctx: BotContext, channels: Iterable<GuildBasedChannel>) {
  const me = ctx.client.user?.id;
  const out: { id: string; name: string }[] = [];
  for (const ch of channels) {
    const textLike =
      ch.type === ChannelType.GuildText ||
      ch.type === ChannelType.GuildAnnouncement ||
      ch.type === ChannelType.PublicThread ||
      ch.type === ChannelType.AnnouncementThread ||
      ch.type === ChannelType.GuildVoice; // voice channels have a text chat too
    if (!textLike || !me) continue;
    const perms = ch.permissionsFor(me);
    if (!perms?.has(PermissionFlagsBits.ViewChannel) || !perms.has(PermissionFlagsBits.ReadMessageHistory)) continue;
    out.push({ id: ch.id, name: ch.name });
  }
  return out;
}

function actorOf(ctx: BotContext, message: Message): Actor {
  if (message.member) return ctx.actorFor(message.member);
  return { discordId: message.author.id, name: message.author.displayName ?? message.author.username, source: "discord", access: null };
}

/**
 * Reads wiki item links posted in a guild's Discord into the item list, plus
 * zone checks for mobs and, once, the last month of messages. Work comes from
 * the wiki_scrapes and history_scans tables, so a restart carries on.
 */
export class ScrapeRunner {
  private busy: Promise<void> | null = null;
  private stopping = false;
  private zonesQueued = false;
  private warnedIntent = false;
  private iconsStarted = false;

  constructor(
    private readonly ctx: BotContext,
    /** Whether this connection receives message text (the Message Content intent is on). */
    private readonly hasContent: () => boolean,
  ) {}

  private get enabled() {
    return this.ctx.guild.settings.features.itemScraping !== "off";
  }

  /** A new message: queue its item links when the author is in the feature's rollout. */
  async onMessage(message: Message) {
    if (!this.enabled || message.author.bot || !message.content) return;
    const links = itemLinksIn(message.content);
    if (!links.length) return;
    const actor = actorOf(this.ctx, message);
    if (!scrapingEnabled(this.ctx.guild.settings, actor)) return;
    const queued = await this.ctx.run((db) => queueItemLinks(db, actor, links, { message: { channelId: message.channelId, messageId: message.id } }));
    if (queued) void this.tick();
  }

  async tick() {
    if (this.busy || this.stopping) return;
    const run = (async () => {
      // The one-time item import runs whenever an officer started it, whatever the item link setting.
      await this.iconStep();
      await this.importStep();
      if (!this.enabled || this.stopping) return;
      const started = Date.now();
      if (!this.zonesQueued) {
        const n = await this.ctx.run((db) => queueZoneChecks(db));
        this.zonesQueued = true;
        if (n) log.info(`[${this.ctx.guild.slug}] Checking zones for ${n} mob${n === 1 ? "" : "s"} on the wiki`);
      }
      // Wiki pages: one at a time until the queue is empty or the pass has run long enough.
      while (!this.stopping && Date.now() - started < PASS_BUDGET_MS) {
        const job = await this.ctx.run((db) => nextScrape(db));
        if (!job) break;
        await this.readPage(job);
      }
      // Then past messages, a page at a time, for the rest of the pass.
      const historyUntil = Date.now() + PASS_BUDGET_MS;
      while (!this.stopping && Date.now() < historyUntil && (await this.historyStep())) await sleep(HISTORY_GAP_MS);
    })();
    this.busy = run.catch((err) => log.error(`[${this.ctx.guild.slug}] item link pass failed`, err)).finally(() => {
      this.busy = null;
    });
    await this.busy;
  }

  /**
   * The one-time item import: a page of 50 rows at a time, IMPORT_GAP_MS
   * apart (the import's next_at), for up to one pass. Wiki reads share the
   * process-wide wiki slot with item links.
   */
  private async importStep() {
    const until = Date.now() + PASS_BUDGET_MS;
    while (!this.stopping && Date.now() < until) {
      const job = await this.ctx.run((db) => dueItemImport(db));
      if (!job) return;
      try {
        const rows = await wikiSlot(() => fetchBucketRows(nextImportQuery(job)));
        await this.ctx.run((db) => applyImportPage(db, job, rows));
        if ((job.phase === "drops" || job.phase === "links" || job.phase === "icons") && rows.length < 50) log.info(`[${this.ctx.guild.slug}] Item import from the Miraheze wiki finished (${job.phase})`);
      } catch (err) {
        log.warn(`[${this.ctx.guild.slug}] item import request failed: ${(err as Error).message}`);
        await this.ctx.run((db) => failImportPage(db, job, errorText(err)));
        return;
      }
      await sleep(IMPORT_GAP_MS);
    }
  }

  /**
   * Item icons for gear sets, once that feature is on for anyone: the first
   * time, start the pass that reads every item's icon name; after that fetch
   * one icon picture per pass, ICON_GAP_MS apart at the least, until all are in.
   */
  private async iconStep() {
    if (this.stopping || this.ctx.guild.settings.features.gearSets === "off") return;
    try {
      if (!this.iconsStarted) {
        if (await this.ctx.run((db) => startIconImportOnce(db))) log.info(`[${this.ctx.guild.slug}] Reading item icon names from the Miraheze wiki for gear sets`);
        this.iconsStarted = true;
      }
      if (Date.now() - lastIconAt < ICON_GAP_MS) return;
      // An item in a gear set someone opened has no icon name yet: look that up first.
      const wanted = await this.ctx.run((db) => nextIconNameCheck(db));
      if (wanted) {
        lastIconAt = Date.now();
        const found = await this.lookUpIconName(wanted);
        if (found) await this.fetchIcon(found);
        return;
      }
      const iconId = await this.ctx.run((db) => nextIconToFetch(db));
      if (!iconId) return;
      await this.fetchIcon(iconId);
    } catch (err) {
      log.warn(`[${this.ctx.guild.slug}] item icon step failed: ${(err as Error).message}`);
    }
  }

  /** Reacts with a floppy disk to the message whose link added an item. Best effort: the item is saved either way. */
  private async markSaved(job: { channelId: string | null; messageId: string | null }) {
    if (!job.channelId || !job.messageId) return;
    try {
      const channel = await this.ctx.client.channels.fetch(job.channelId);
      if (channel?.isTextBased() && "guildId" in channel && channel.guildId === this.ctx.serverId) await channel.messages.react(job.messageId, SAVED_EMOJI);
    } catch (err) {
      log.warn(`[${this.ctx.guild.slug}] couldn't mark message ${job.messageId} as saved: ${(err as Error).message}`);
    }
  }

  /**
   * One item's icon, right away (an item just added from a link): its icon
   * name from the wiki's item database if we don't have it, then the picture.
   * Two small reads for one item, through the same wiki slot as everything else.
   */
  private async iconFor(itemId: number) {
    try {
      const need = await this.ctx.run((db) => iconNeedsFor(db, itemId));
      if (!need) return;
      let iconId = need.fetch;
      if (need.lookUpName) {
        iconId = await this.lookUpIconName(need.item);
      }
      if (iconId) await this.fetchIcon(iconId);
    } catch (err) {
      log.warn(`[${this.ctx.guild.slug}] icon for item ${itemId} wasn't read: ${(err as Error).message}`);
    }
  }

  /**
   * Finds one item's icon name: on its own monstersandmemories.wiki page when
   * that's where the item came from, otherwise (or if the page has none) in
   * the Miraheze item database. Returns the name when its picture is still to fetch.
   */
  private async lookUpIconName(item: { id: number; name: string; wikiUrl: string | null }): Promise<string | null> {
    try {
      if (item.wikiUrl && wikiKind(item.wikiUrl) === "mmwiki") {
        const url = item.wikiUrl;
        const page = await wikiSlot(() => fetchWikiItem(url));
        if (page.info.iconId) return await this.ctx.run((db) => saveItemIconId(db, item.id, page.info.iconId!));
      }
      const rows = await wikiSlot(() => fetchBucketRows(iconNameQuery(item.name)));
      return await this.ctx.run((db) => saveIconName(db, item, rows));
    } catch (err) {
      log.warn(`[${this.ctx.guild.slug}] icon name for ${item.name} wasn't read: ${(err as Error).message}`);
      // Counts as a look, so one broken page isn't asked for on every gear set view.
      return await this.ctx.run((db) => saveItemIconId(db, item.id, null));
    }
  }

  private async fetchIcon(iconId: string) {
    lastIconAt = Date.now();
    try {
      const file = await wikiSlot(() => fetchIconFile(iconId));
      await this.ctx.run((db) => saveIcon(db, iconId, file));
    } catch (err) {
      await this.ctx.run((db) => failIcon(db, iconId, errorText(err)));
    } finally {
      lastIconAt = Date.now();
    }
  }

  private async readPage(job: Awaited<ReturnType<typeof nextScrape>> & object) {
    try {
      if (job.kind === "item") {
        const page = await wikiSlot(() => fetchWikiItem(job.url));
        const done = await this.ctx.run((db) => applyItemScrape(db, job, page));
        if (done?.added) {
          // The item is on the list now: say so on the message that linked it, and get its icon while we're here.
          await this.markSaved(job);
          await this.iconFor(done.itemId);
        }
      } else {
        const page = await wikiSlot(() => fetchMobPage(job.url));
        await this.ctx.run((db) => applyZoneScrape(db, job, page.zone));
      }
    } catch (err) {
      if (!(err instanceof UserError)) log.warn(`[${this.ctx.guild.slug}] wiki read of ${job.url} failed: ${(err as Error).message}`);
      await this.ctx.run((db) => failScrape(db, job, errorText(err)));
    }
  }

  /** One page (up to 100 messages) of the one-time read of past messages. Returns false when there's nothing to do right now. */
  private async historyStep(): Promise<boolean> {
    if (!this.hasContent()) {
      if (!this.warnedIntent) {
        this.warnedIntent = true;
        log.warn(`[${this.ctx.guild.slug}] Item links can't be read from messages: turn on "Message Content Intent" for the bot in the Discord developer portal.`);
      }
      return false;
    }
    const lane = historyLane(this.ctx.client);
    const now = Date.now();
    if (now < lane.pausedUntil || now - lane.lastAt < HISTORY_GAP_MS) return false;

    if (!(await this.ctx.run((db) => historyScanStarted(db)))) {
      const guild = await this.ctx.discordGuild();
      const channels = readableChannels(this.ctx, guild.channels.cache.values());
      const n = await this.ctx.run((db) => startHistoryScan(db, channels));
      log.info(`[${this.ctx.guild.slug}] Reading the last month of messages in ${n} channel${n === 1 ? "" : "s"} for item links`);
      return n > 0;
    }
    const scan = await this.ctx.run((db) => nextHistoryChannel(db));
    if (!scan) return false;
    lane.lastAt = Date.now();

    const guild = await this.ctx.discordGuild();
    const channel = guild.channels.cache.get(scan.channelId);
    if (!channel || !channel.isTextBased()) {
      await this.ctx.run((db) => recordHistoryPage(db, scan.channelId, { oldestId: null, read: 0, queued: 0, done: true, note: "channel gone" }));
      return true;
    }
    let page;
    try {
      page = await channel.messages.fetch({ limit: 100, ...(scan.beforeId ? { before: scan.beforeId } : {}), cache: false });
    } catch (err) {
      const code = (err as { code?: number }).code;
      // Missing access / unknown channel: nothing more to read there.
      if (code === 50001 || code === 50013 || code === 10003) {
        await this.ctx.run((db) => recordHistoryPage(db, scan.channelId, { oldestId: null, read: 0, queued: 0, done: true, note: `can't read (${code})` }));
        return true;
      }
      if ((err as { status?: number }).status === 429) {
        noteRateLimited(this.ctx.client);
        return false;
      }
      throw err;
    }
    const messages = [...page.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    const inRange = messages.filter((m) => m.createdAt >= scan.untilAt);
    let queued = 0;
    for (const m of inRange) {
      if (m.author.bot || !m.content) continue;
      const links = itemLinksIn(m.content);
      if (!links.length) continue;
      const actor = actorOf(this.ctx, m);
      queued += await this.ctx.run((db) => queueItemLinks(db, actor, links));
    }
    const oldest = messages[0];
    const done = messages.length < 100 || inRange.length < messages.length;
    await this.ctx.run((db) => recordHistoryPage(db, scan.channelId, { oldestId: oldest?.id ?? null, read: inRange.length, queued, done }));
    if (done) log.info(`[${this.ctx.guild.slug}] Finished reading #${scan.channelName ?? scan.channelId} for item links`);
    return true;
  }

  /** Stop starting new reads and wait for the one in progress. */
  async stop() {
    this.stopping = true;
    if (this.busy) await this.busy;
  }
}
