import { Client, Events, GatewayIntentBits, MessageFlags, Partials, type Interaction } from "discord.js";
import { Cron } from "croner";
import type { AppConfig } from "@tn/config";
import { applyDkpStart, getEvent, runDueDecay, UserError, type Actor } from "@tn/core";
import { listGuildBotTokens, listServedGuilds, type Db, type GuildContext } from "@tn/db";
import { autocompleteCharacter, handleCharacter } from "./commands/character";
import { commandPayload, dmCommandPayload } from "./commands/index";
import { autocompleteItem, handleItem, handleItemButton, ITEM_LINK_PREFIX } from "./commands/item";
import { autocompleteEventType, BONUS_BUTTON_PREFIX, handleBonusButton, handleEvent } from "./commands/event";
import { autocompleteDkp, handleDkp } from "./commands/dkp";
import { autocompleteMob, handleBatphone, handleEarthquake, handlePop, handleTod, PHONE_COMMANDS } from "./commands/pop";
import { handleHelp } from "./commands/help";
import { autocompleteWho, handleWho, handleWhoSelect, WHO_SELECT_ID } from "./commands/who";
import { BotContext } from "./context";
import { EventRunner, handleEventInteraction } from "./events";
import { log } from "./log";
import { noteRateLimited, ScrapeRunner } from "./scrape";
import { WelcomeRunner } from "./welcome";
import { TimerBoardRunner } from "./timers";
import { autocompleteRole, handleRole } from "./commands/role";
import { fullSync, registerSync } from "./sync";

const REFRESH_MS = 60_000;
const EVENT_TICK_MS = 30_000;
/** Item link reading: wiki pages and the one-time read of past messages. */
const SCRAPE_TICK_MS = 30_000;
const WELCOME_TICK_MS = 20_000;
/** The timers channel board is edited once a minute. */
const BOARD_TICK_MS = 60_000;
/** DKP decay is checked every minute; it only does anything once a week or month has ended. */
const DECAY_TICK_MS = 60_000;
/** After a failed activation (bot not invited yet, Discord busy), wait this long before trying again, doubling up to the max. */
const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 30 * 60_000;

/** Which connection serves a guild: its own bot if it has one, else the shared bot. */
export function connectionKey(guildId: number, ownTokens: Map<number, string>, sharedToken: string): string {
  const own = ownTokens.get(guildId);
  return own && own !== sharedToken ? `guild:${guildId}` : "shared";
}

interface Connection {
  key: string;
  token: string;
  client: Client;
  ready: boolean;
  /** False when Discord refused the Message Content intent (not turned on for the bot), so messages arrive without text. */
  content: boolean;
}

interface Runtime {
  ctx: BotContext;
  active: boolean;
  settingsJson: string;
  cron?: Cron;
  events?: EventRunner;
  eventTimer?: ReturnType<typeof setInterval>;
  scrape?: ScrapeRunner;
  scrapeTimer?: ReturnType<typeof setInterval>;
  welcome?: WelcomeRunner;
  welcomeTimer?: ReturnType<typeof setInterval>;
  board?: TimerBoardRunner;
  boardTimer?: ReturnType<typeof setInterval>;
  decayTimer?: ReturnType<typeof setInterval>;
  decaying?: boolean;
  activating?: boolean;
  failures?: number;
  retryAt?: number;
}

/**
 * Runs one Discord connection per bot token (the shared bot plus each guild's
 * own bot) and routes every event to the guild it belongs to. The guild list
 * is re-read from the database every minute, so new guilds and bots start
 * without a restart.
 */
export class BotService {
  private connections = new Map<string, Connection>();
  private runtimes = new Map<number, Runtime>();
  private refreshing = false;
  /** Activations run one guild at a time per connection, so a restart doesn't burst every guild's startup calls at once. */
  private activationQueues = new Map<Client, Promise<void>>();

  constructor(
    readonly db: Db,
    readonly config: AppConfig,
  ) {}

  /** Active guilds, for the audit feed. */
  activeGuilds(): BotContext[] {
    return [...this.runtimes.values()].filter((r) => r.active).map((r) => r.ctx);
  }

  private refreshTimer?: ReturnType<typeof setInterval>;

  async start() {
    await this.refresh();
    this.refreshTimer = setInterval(() => void this.refresh(), REFRESH_MS);
  }

  /**
   * Stops timers, lets any event step that is half done finish (so a restart
   * never cuts one between its Discord call and the database write), then
   * disconnects.
   */
  async stop(graceMs = 15_000) {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    for (const r of this.runtimes.values()) {
      r.cron?.stop();
      if (r.eventTimer) clearInterval(r.eventTimer);
      if (r.scrapeTimer) clearInterval(r.scrapeTimer);
      if (r.welcomeTimer) clearInterval(r.welcomeTimer);
      if (r.boardTimer) clearInterval(r.boardTimer);
      if (r.decayTimer) clearInterval(r.decayTimer);
    }
    const draining = Promise.all([...this.runtimes.values()].flatMap((r) => [r.events?.stop(), r.scrape?.stop(), r.welcome?.stop(), r.board?.stop()]));
    await Promise.race([draining, new Promise((resolve) => setTimeout(resolve, graceMs))]);
    for (const c of this.connections.values()) await c.client.destroy();
  }

  async refresh() {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      const guilds = (await listServedGuilds(this.db)).filter((g) => g.discordGuildId);
      const ownTokens = await listGuildBotTokens(this.db, this.config);
      const shared = this.config.discord.token;

      const wanted = new Map<string, string>([["shared", shared]]);
      for (const g of guilds) {
        const key = connectionKey(g.id, ownTokens, shared);
        if (key !== "shared") wanted.set(key, ownTokens.get(g.id)!);
      }
      for (const [key, conn] of this.connections) {
        if (wanted.get(key) !== conn.token) {
          log.info(`Stopping bot connection ${key}`);
          for (const [id, r] of this.runtimes) if (r.ctx.client === conn.client) this.dropRuntime(id);
          await conn.client.destroy();
          this.connections.delete(key);
        }
      }
      for (const [key, token] of wanted) {
        if (!this.connections.has(key)) await this.connect(key, token);
      }

      const seen = new Set<number>();
      for (const g of guilds) {
        seen.add(g.id);
        const conn = this.connections.get(connectionKey(g.id, ownTokens, shared))!;
        this.upsertRuntime(g, conn);
      }
      for (const id of [...this.runtimes.keys()]) if (!seen.has(id)) this.dropRuntime(id);
    } catch (err) {
      log.error("Guild refresh failed", err);
    } finally {
      this.refreshing = false;
    }
  }

  private upsertRuntime(g: GuildContext, conn: Connection) {
    const existing = this.runtimes.get(g.id);
    const settingsJson = JSON.stringify([g.discordGuildId, g.timezone, g.settings]);
    if (existing && existing.ctx.client === conn.client && existing.ctx.serverId === g.discordGuildId) {
      existing.ctx.guild = g;
      if (existing.settingsJson !== settingsJson) {
        existing.settingsJson = settingsJson;
        if (existing.active) {
          existing.ctx.refreshRoleMap().catch((e) => log.error(`[${g.slug}] role map refresh failed`, e));
          this.schedule(existing);
        }
      }
      if (!existing.active && conn.ready && Date.now() >= (existing.retryAt ?? 0)) void this.activate(existing);
      return;
    }
    if (existing) this.dropRuntime(g.id);
    const runtime: Runtime = { ctx: new BotContext(conn.client, this.config, g), active: false, settingsJson };
    this.runtimes.set(g.id, runtime);
    if (conn.ready) void this.activate(runtime);
  }

  private dropRuntime(id: number) {
    const r = this.runtimes.get(id);
    r?.cron?.stop();
    if (r?.eventTimer) clearInterval(r.eventTimer);
    if (r?.scrapeTimer) clearInterval(r.scrapeTimer);
    if (r?.welcomeTimer) clearInterval(r.welcomeTimer);
    if (r?.boardTimer) clearInterval(r.boardTimer);
    if (r?.decayTimer) clearInterval(r.decayTimer);
    void r?.events?.stop();
    void r?.board?.stop();
    void r?.scrape?.stop();
    void r?.welcome?.stop();
    this.runtimes.delete(id);
  }

  /** Queues a guild's activation behind the others on the same connection. */
  private activate(r: Runtime): Promise<void> {
    if (r.active || r.activating) return Promise.resolve();
    r.activating = true;
    const client = r.ctx.client;
    const next = (this.activationQueues.get(client) ?? Promise.resolve())
      .then(() => (this.runtimes.get(r.ctx.guild.id) === r ? this.activateNow(r) : undefined))
      .finally(() => {
        r.activating = false;
      });
    this.activationQueues.set(client, next);
    return next;
  }

  /** Registers commands in the guild's server, syncs roles, and starts its daily sync. */
  private async activateNow(r: Runtime) {
    if (r.active) return;
    const { ctx } = r;
    try {
      const guild = await ctx.discordGuild();
      await guild.commands.set(commandPayload());
      // The role map must be ready before the guild goes active: member updates
      // that arrive with an empty map would look like everyone lost their roles
      // and mark the whole roster departed until the startup sync put it back.
      await ctx.refreshRoleMap();
      r.active = true;
      log.info(`[${ctx.guild.slug}] Serving ${guild.name} (${commandPayload().length} commands)`);
      this.schedule(r);
      // Event channels, reminders, attendance checkpoints and archiving.
      r.events = new EventRunner(ctx);
      r.eventTimer = setInterval(() => void r.events?.tick(), EVENT_TICK_MS);
      // Item links posted in Discord, zone checks, and the one-time read of past messages.
      const conn = [...this.connections.values()].find((c) => c.client === ctx.client);
      r.scrape = new ScrapeRunner(ctx, () => conn?.content ?? false);
      r.scrapeTimer = setInterval(() => void r.scrape?.tick(), SCRAPE_TICK_MS);
      // Welcome DMs for new applicants.
      r.welcome = new WelcomeRunner(ctx);
      r.welcomeTimer = setInterval(() => void r.welcome?.tick(), WELCOME_TICK_MS);
      // The timers channel board, and the tracking time limit.
      r.board = new TimerBoardRunner(ctx);
      r.boardTimer = setInterval(() => void r.board?.tick(), BOARD_TICK_MS);
      void r.board.tick();
      // DKP decay at the end of each week or month, made up at start-up if the bot was offline for one.
      r.decayTimer = setInterval(() => void this.decay(r), DECAY_TICK_MS);
      void this.decay(r);
      r.failures = 0;
      r.retryAt = undefined;
    } catch (err) {
      r.failures = (r.failures ?? 0) + 1;
      const wait = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (r.failures - 1));
      r.retryAt = Date.now() + wait;
      log.warn(
        `[${ctx.guild.slug}] Can't reach Discord server ${ctx.serverId} yet (is the bot invited?): ${(err as Error).message}. Trying again in ${Math.round(wait / 60_000)} min.`,
      );
      return;
    }
    // The member sync is part of the queue too, so guilds don't all page through their member lists at once.
    await fullSync(ctx).catch((e) => log.error(`[${ctx.guild.slug}] startup sync failed`, e));
  }

  /** Applies any DKP decay that has come due. The database remembers which periods are done, so a restart never repeats one. */
  private async decay(r: Runtime) {
    if (r.decaying) return;
    r.decaying = true;
    try {
      const { ctx } = r;
      // DKP just opened to Everyone: zero what came before (the web does this on save; this covers a save that was cut short).
      const started = await ctx.run((db) => applyDkpStart(db, ctx.guild));
      if (started) log.info(`[${ctx.guild.slug}] DKP started: ${started.members} balances zeroed, ${started.events} earlier events pay nothing`);
      const done = await ctx.run((db) => runDueDecay(db, ctx.guild));
      for (const d of done) log.info(`[${ctx.guild.slug}] DKP decay for ${d.boundary.toISOString()}: ${d.total} from ${d.members} members`);
    } catch (err) {
      log.error(`[${r.ctx.guild.slug}] DKP decay failed`, err);
    } finally {
      r.decaying = false;
    }
  }

  /** Daily at 04:00 guild time, re-read everyone as a safety net. */
  private schedule(r: Runtime) {
    r.cron?.stop();
    r.cron = new Cron("0 4 * * *", { timezone: r.ctx.guild.timezone, protect: true }, () => {
      fullSync(r.ctx).catch((e) => log.error(`[${r.ctx.guild.slug}] daily sync failed`, e));
    });
  }

  /** The guild a connection should handle for a Discord server, if any. */
  private lookup(client: Client, serverId: string): BotContext | undefined {
    return this.runtimeFor(client, serverId)?.ctx;
  }

  /**
   * A command used in a DM with the bot: it runs for the first guild this
   * connection serves where the person is an applicant or member (from the
   * synced roster, so no Discord calls).
   */
  private async handleDm(client: Client, interaction: Interaction) {
    let found: { ctx: BotContext; actor: Actor; events?: EventRunner } | undefined;
    // A button, pick list or form under an attendance overview DM names its event: it runs for the guild that event belongs to.
    const eventId = "customId" in interaction && interaction.customId.startsWith("ev:") ? Number(interaction.customId.split(":")[2]) : null;
    try {
      for (const r of this.runtimes.values()) {
        if (!r.active || r.ctx.client !== client) continue;
        const actor = await r.ctx.actorFromRoster(interaction.user.id);
        if (!actor?.access?.isGuildMember) continue;
        if (eventId !== null && !(await r.ctx.run((db) => getEvent(db, eventId)))) continue;
        found = { ctx: r.ctx, actor, events: r.events };
        break;
      }
    } catch (err) {
      log.error("DM lookup failed", err);
    }
    if (!found) {
      if (interaction.isAutocomplete()) return interaction.respond([]).catch(() => {});
      if (interaction.isRepliable())
        return interaction.reply({ content: "DM commands are for guild applicants and members.", allowedMentions: { parse: [] } }).catch(() => {});
      return;
    }
    await handleDmInteraction(found.ctx, interaction, found.actor, found.events);
  }

  private runtimeFor(client: Client, serverId: string): Runtime | undefined {
    for (const r of this.runtimes.values()) {
      if (r.active && r.ctx.client === client && r.ctx.serverId === serverId) return r;
    }
    return undefined;
  }

  private async connect(key: string, token: string, content = true) {
    const client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers, // privileged: enable "Server Members Intent" in the developer portal
        GatewayIntentBits.GuildMessages, // "last seen" stamps, and item links when message content is on
        GatewayIntentBits.GuildVoiceStates, // attendance checkpoints
        GatewayIntentBits.GuildScheduledEvents, // "Interested" clicks on our Discord events
        // privileged: enable "Message Content Intent" in the developer portal so item links in messages can be read.
        // Without it Discord refuses the connection, and we connect again without it.
        ...(content ? [GatewayIntentBits.MessageContent] : []),
      ],
      partials: [Partials.GuildMember, Partials.GuildScheduledEvent, Partials.User],
    });
    const conn: Connection = { key, token, client, ready: false, content };
    this.connections.set(key, conn);

    // Discord refused the Message Content intent (4014): connect again without it.
    let retried = false;
    const withoutContent = async () => {
      if (retried || !content) return;
      retried = true;
      log.warn(`Connection ${key}: "Message Content Intent" isn't turned on for this bot, so item links in messages won't be read. Connecting without it.`);
      await client.destroy().catch(() => {});
      if (this.connections.get(key) === conn) this.connections.delete(key);
      await this.connect(key, token, false);
      for (const r of [...this.runtimes.values()]) if (r.ctx.client === client) this.dropRuntime(r.ctx.guild.id);
      void this.refresh();
    };
    client.on(Events.ShardDisconnect, (event) => {
      if (event.code === 4014) void withoutContent();
    });

    // discord.js waits out rate limits itself; log them so a busy bot shows up in the logs.
    client.rest.on("rateLimited", (info) => {
      // The one-time read of past messages backs off on this connection so everything else gets the room.
      noteRateLimited(client);
      log.warn(`Connection ${key} rate limited on ${info.method} ${info.route} for ${info.timeToReset}ms${info.global ? " (global)" : ""}`);
    });

    client.once(Events.ClientReady, (c) => {
      conn.ready = true;
      log.info(`Connection ${key} logged in as ${c.user.tag}`);
      // /who and /item in DMs with the bot: one global registration per connection, at login.
      c.application.commands.set(dmCommandPayload()).catch((e) => log.warn(`Connection ${key}: couldn't register DM commands: ${(e as Error).message}`));
      for (const r of this.runtimes.values()) if (r.ctx.client === client) void this.activate(r);
    });
    // Invited to a new server: pick it up without waiting for the next refresh.
    client.on(Events.GuildCreate, () => void this.refresh());

    registerSync(client, (serverId) => this.lookup(client, serverId));
    client.on(Events.GuildScheduledEventUserAdd, (event, user) => {
      const r = event.guildId ? this.runtimeFor(client, event.guildId) : undefined;
      r?.events?.onInterested(event.id, user).catch((e) => log.error(`[${r.ctx.guild.slug}] Interested nudge failed`, e));
    });
    client.on(Events.InteractionCreate, (interaction) => {
      if (!interaction.guildId) {
        void this.handleDm(client, interaction);
        return;
      }
      if (!interaction.inCachedGuild()) return;
      const r = this.runtimeFor(client, interaction.guildId);
      if (!r) return;
      void handleInteraction(r.ctx, interaction, r.events, r.board);
    });

    client.on(Events.MessageCreate, (message) => {
      if (!conn.content || !message.inGuild() || message.author.bot) return;
      const r = this.runtimeFor(client, message.guildId);
      r?.scrape?.onMessage(message).catch((e) => log.error(`[${r.ctx.guild.slug}] item link queue failed`, e));
    });

    try {
      await client.login(token);
    } catch (err) {
      if (content && /intent/i.test(String((err as Error)?.message))) {
        await withoutContent();
        return;
      }
      log.error(`Connection ${key} could not log in`, err);
    }
  }
}

/** /who and /item (and their pickers and buttons) in a DM with the bot. */
async function handleDmInteraction(ctx: BotContext, interaction: Interaction, actor: Actor, events?: EventRunner) {
  try {
    // The attendance overview's buttons: your own attendance and items, the same as in the event's channel.
    if ((interaction.isButton() || interaction.isStringSelectMenu() || interaction.isModalSubmit()) && interaction.customId.startsWith("ev:")) {
      await handleEventInteraction(ctx, events, interaction, actor);
      return;
    }
    if (interaction.isAutocomplete()) {
      if (interaction.commandName === "who") await autocompleteWho(ctx, interaction);
      else if (interaction.commandName === "item") await autocompleteItem(ctx, interaction);
      else await interaction.respond([]);
      return;
    }
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === "who") await handleWho(ctx, interaction, actor);
      else if (interaction.commandName === "item") await handleItem(ctx, interaction, actor);
      else throw new UserError("That command only works in the server.");
      return;
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith(WHO_SELECT_ID)) await handleWhoSelect(ctx, interaction, actor);
    else if (interaction.isButton() && interaction.customId.startsWith(ITEM_LINK_PREFIX)) await handleItemButton(ctx, interaction);
  } catch (err) {
    if (interaction.isAutocomplete()) return interaction.respond([]).catch(() => {});
    const message = err instanceof UserError ? err.message : "Something went wrong. The error was logged.";
    if (!(err instanceof UserError)) log.error(`[${ctx.guild.slug}] DM interaction ${interaction.id} failed`, err);
    if (interaction.isRepliable()) {
      const payload = { content: message, allowedMentions: { parse: [] } } as const;
      await (interaction.replied || interaction.deferred ? interaction.followUp(payload) : interaction.reply(payload)).catch(() => {});
    }
  }
}

async function handleInteraction(ctx: BotContext, interaction: Interaction, events?: EventRunner, board?: TimerBoardRunner) {
  try {
    if ((interaction.isButton() || interaction.isStringSelectMenu() || interaction.isModalSubmit()) && interaction.inCachedGuild() && interaction.customId.startsWith("ev:")) {
      await handleEventInteraction(ctx, events, interaction);
      return;
    }
    if (interaction.isButton() && interaction.inCachedGuild() && interaction.customId.startsWith(BONUS_BUTTON_PREFIX)) {
      await handleBonusButton(ctx, interaction);
      return;
    }
    if (interaction.isButton() && interaction.customId.startsWith(ITEM_LINK_PREFIX)) {
      await handleItemButton(ctx, interaction);
      return;
    }
    if (interaction.isAutocomplete()) {
      if (interaction.commandName === "character") await autocompleteCharacter(ctx, interaction);
      else if (interaction.commandName === "who") await autocompleteWho(ctx, interaction);
      else if (interaction.commandName === "item") await autocompleteItem(ctx, interaction);
      else if (interaction.commandName === "pop" || interaction.commandName === "tod") await autocompleteMob(ctx, interaction);
      else if (interaction.commandName === "event") await autocompleteEventType(ctx, interaction);
      else if (interaction.commandName === "dkp") await autocompleteDkp(ctx, interaction);
      else if (interaction.commandName === "role") await autocompleteRole(ctx, interaction);
      return;
    }
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === "character") await handleCharacter(ctx, interaction);
      else if (interaction.commandName === "who") await handleWho(ctx, interaction);
      else if (interaction.commandName === "polarishelp") await handleHelp(ctx, interaction);
      else if (interaction.commandName === "pop") await handlePop(ctx, interaction, events).finally(() => board?.soon());
      else if (interaction.commandName === "tod") await handleTod(ctx, interaction, events).finally(() => board?.soon());
      else if (interaction.commandName === "earthquake") await handleEarthquake(ctx, interaction).finally(() => board?.soon());
      else if (interaction.commandName === "role") await handleRole(ctx, interaction, () => board?.soon());
      else if (PHONE_COMMANDS[interaction.commandName]) await handleBatphone(ctx, interaction, PHONE_COMMANDS[interaction.commandName]);
      else if (interaction.commandName === "item") await handleItem(ctx, interaction);
      else if (interaction.commandName === "dkp") await handleDkp(ctx, interaction);
      else if (interaction.commandName === "event") await handleEvent(ctx, interaction, async (id, now) => {
          await events?.redrawSoon(id);
          // A kill: read voice for it now rather than on the next pass.
          if (now) void events?.runNow().catch(() => undefined);
        });
      return;
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith(WHO_SELECT_ID)) {
      await handleWhoSelect(ctx, interaction);
    }
  } catch (err) {
    if (interaction.isAutocomplete()) {
      log.error("Autocomplete failed", err);
      return interaction.respond([]).catch(() => {});
    }
    const message = err instanceof UserError ? err.message : "Something went wrong. The error was logged.";
    if (!(err instanceof UserError)) log.error(`[${ctx.guild.slug}] Interaction ${interaction.id} failed`, err);
    if (interaction.isRepliable()) {
      const payload = { content: message, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } } as const;
      await (interaction.replied || interaction.deferred ? interaction.followUp(payload) : interaction.reply(payload)).catch(() => {});
    }
  }
}
