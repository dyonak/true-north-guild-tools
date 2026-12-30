import { readFileSync, existsSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";

const snowflake = z.string().regex(/^\d{17,20}$/, "must be a Discord ID (17-20 digits)");
const optionalSnowflake = z
  .union([snowflake, z.literal(""), z.null()])
  .optional()
  .transform((v) => (v ? v : undefined));

/** A Discord role given either as its ID or as its exact name. */
const roleRef = z.string().min(1);

const channelsSchema = z
  .object({
    audit: optionalSnowflake,
    timers: optionalSnowflake,
    batphone: optionalSnowflake,
    /** Where /jokerphone posts: the batphone for non-raid content. */
    jokerphone: optionalSnowflake,
    raidVoice: optionalSnowflake,
    /** Category that holds event channels and the event archive channel. */
    eventCategory: optionalSnowflake,
    /** Hidden category used for event channels while the events feature is still in testing (Guild Admins only or Officers). */
    eventTestCategory: optionalSnowflake,
    /** Text channel that receives each archived event's synopsis. Created in the event category when unset. */
    eventArchive: optionalSnowflake,
    /** Where the applicant welcome is posted (with a ping) when the applicant's DMs are closed. Unset = audit log note only. */
    welcomeFallback: optionalSnowflake,
    /** Unused since event synopses go to eventArchive; kept so old settings still parse. */
    archiveCategory: optionalSnowflake,
  })
  .prefault({});

const rolesSchema = z
  .object({
    applicant: roleRef.default("Applicant"),
    member: roleRef.default("Member"),
    recruiter: roleRef.default("Recruiter"),
    officer: roleRef.default("Officer"),
  })
  .prefault({});

/** Who can use a feature that is still being rolled out. */
/** Rollout levels for a feature switch, narrowest first. */
export const FEATURE_LEVELS = ["off", "admins", "leaders", "officers", "everyone"] as const;
export type FeatureLevel = (typeof FEATURE_LEVELS)[number];
export const FEATURES = ["events", "itemScraping", "items", "dkp", "timers", "gearSets"] as const;
export type Feature = (typeof FEATURES)[number];

const featuresSchema = z
  .object({
    events: z.enum(FEATURE_LEVELS).default("off"),
    /** Reading wiki item links posted in Discord into the item list (with droppers and zones). */
    itemScraping: z.enum(FEATURE_LEVELS).default("off"),
    /** The Items tab and item pages on the site. */
    items: z.enum(FEATURE_LEVELS).default("off"),
    /** Points: payout values, awards at events, item costs, and balances on the roster. */
    dkp: z.enum(FEATURE_LEVELS).default("off"),
    /** Mob timers: Timers on the Schedule tab, the timers channel board, and spawn window hourly roles (/role start). */
    timers: z.enum(FEATURE_LEVELS).default("off"),
    /** Gear sets on characters. Starts with Guild Leaders and Guild Admins, so it stays out of the guild's view until it's opened up. */
    gearSets: z.enum(FEATURE_LEVELS).default("leaders"),
  })
  .prefault({});

export const DKP_SPENDING = ["pooled", "character"] as const;
export type DkpSpending = (typeof DKP_SPENDING)[number];

export const DKP_DECAY_PERIODS = ["weekly", "monthly"] as const;
export type DkpDecayPeriod = (typeof DKP_DECAY_PERIODS)[number];
export const DKP_DECAY_UNITS = ["weeks", "months"] as const;
export type DkpDecayUnit = (typeof DKP_DECAY_UNITS)[number];
/** The longest stretch of recently earned DKP that can be protected, in weeks or months. */
export const DKP_DECAY_PROTECT_MAX = 104;
/** The highest decay floor. */
export const DKP_DECAY_FLOOR_MAX = 100_000;

/**
 * DKP decay: at the end of every week or month each balance loses a percent
 * of itself. Off by default.
 */
const dkpDecaySchema = z
  .object({
    enabled: z.boolean().default(false),
    /** How often it happens: at the start of each Monday, or of the 1st of each month, guild time. */
    period: z.enum(DKP_DECAY_PERIODS).default("monthly"),
    /** Percent taken each time, up to two decimals. */
    percent: z
      .number()
      .gt(0)
      .max(100)
      .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, "use at most two decimals")
      .default(5),
    /** Leave DKP earned within the last protectLength weeks or months alone. */
    protectRecent: z.boolean().default(false),
    protectLength: z.number().int().min(1).max(DKP_DECAY_PROTECT_MAX).default(3),
    protectUnit: z.enum(DKP_DECAY_UNITS).default("months"),
    /** Balances at or below the floor don't decay, and decay never takes one below it. */
    floorEnabled: z.boolean().default(false),
    floor: z.number().int().min(0).max(DKP_DECAY_FLOOR_MAX).default(100),
    /**
     * When decay was turned on (or its period last changed). Only weeks or
     * months that end after this decay. Set by the server, never by the form.
     */
    since: z.iso.datetime().optional(),
  })
  .prefault({});
export type DkpDecaySettings = z.infer<typeof dkpDecaySchema>;

const dkpOptionsSchema = z
  .object({
    /**
     * Points are always earned by the character that attended. pooled = a
     * member spends from the total across all their characters; character =
     * each character spends only what it earned.
     */
    spending: z.enum(DKP_SPENDING).default("pooled"),
    decay: dkpDecaySchema,
    /**
     * When DKP started for the guild: the moment the DKP feature first went to
     * Everyone. Balances were zeroed then and only events that start at or
     * after it pay (core dkp-start.ts). Set by the server, never by the form.
     */
    startAt: z.iso.datetime().optional(),
  })
  .prefault({});

const eventOptionsSchema = z
  .object({
    /** Days after an event goes active before it is archived and its channel deleted. */
    archiveDays: z.number().int().min(1).max(45).default(14),
    /** Minutes before start to ping members marked Going or Tentative (0 = off). */
    reminderMinutes: z.number().int().min(0).max(240).default(15),
    /** Also create a Discord event (the server's Events list) for each event. */
    discordEvents: z.boolean().default(true),
    /** Create Discord events for test events too. Everyone in the server can see Discord events. */
    discordEventsForTests: z.boolean().default(false),
  })
  .prefault({});

/** The most characters a custom welcome message may have (Discord's limit is 2000, leaving room for the name and link). */
export const WELCOME_MESSAGE_MAX = 1800;

const welcomeOptionsSchema = z
  .object({
    /** DM new applicants a welcome with the roster site link and how to add characters. */
    enabled: z.boolean().default(true),
    /** Custom text; blank = the built-in message. {name}, {guild} and {site} are filled in. */
    message: z.string().max(WELCOME_MESSAGE_MAX).default(""),
  })
  .prefault({});

const brandingSchema = z
  .object({
    /**
     * The guild's logo, shown in the site header instead of the guild's name.
     * The picture itself is in guild_logos; this is what the header needs to
     * draw it. Unset = the name as text.
     */
    logo: z
      .object({
        /** Changes with every upload, so browsers fetch the new picture. */
        version: z.string().min(1).max(40),
        width: z.number().int().positive(),
        height: z.number().int().positive(),
      })
      .optional(),
  })
  .prefault({});

/**
 * A guild's own settings, stored in guilds.settings. Same shape as the old
 * discord section of config.yml, minus the bot credentials.
 */
export const guildSettingsSchema = z.object({
  roles: rolesSchema,
  guildLeaders: z.array(snowflake).default([]),
  guildAdmins: z.array(snowflake).default([]),
  channels: channelsSchema,
  features: featuresSchema,
  events: eventOptionsSchema,
  dkp: dkpOptionsSchema,
  welcome: welcomeOptionsSchema,
  branding: brandingSchema,
  /**
   * Set once someone saves the Settings tab. From then on config.yml's legacy
   * discord section no longer overwrites these settings at start-up.
   */
  editedInWeb: z.boolean().default(false),
});
export type GuildSettings = z.infer<typeof guildSettingsSchema>;

/** Parses stored settings, filling defaults. Never throws: bad values fall back to defaults. */
export function parseGuildSettings(raw: unknown): GuildSettings {
  const r = guildSettingsSchema.safeParse(raw ?? {});
  return r.success ? r.data : guildSettingsSchema.parse({});
}

export const configSchema = z.object({
  /** Legacy single-guild setting: copied to guild 1 at every start while present. */
  timezone: z.string().default("America/Chicago"),
  platform: z
    .object({
      /**
       * The service's own domain, e.g. dkphall.com. Leave unset to run a single
       * guild: every address then shows guild 1, as before multi-guild support.
       */
      baseDomain: z.string().optional(),
      /**
       * Address of the DKPHall site, where everyone logs in. Defaults to
       * https://<baseDomain>; set it for local testing (http://dkphall.localhost:3000).
       */
      url: z.string().url().optional(),
      /** Discord user IDs of the service operators (all-guild backups and tools). */
      superAdmins: z.array(snowflake).default([]),
      /** Guild that receives system notices such as backup results. */
      homeGuildId: z.number().int().default(1),
      /** Key for encrypting guild bot tokens. Defaults to one derived from web.authSecret. */
      secretKey: z.string().min(32).optional(),
    })
    .prefault({}),
  database: z
    .object({ url: z.string().optional() })
    .prefault({}),
  discord: z.object({
    /** The shared bot, used by every guild without its own bot. */
    token: z.string().min(1),
    clientId: z.string().min(1),
    clientSecret: z.string().min(1),
    // Legacy single-guild settings. While guildId is present, these are copied
    // to guild 1 at every start, so config.yml keeps working as before.
    guildId: snowflake.optional(),
    roles: rolesSchema,
    guildLeaders: z.array(snowflake).default([]),
    guildAdmins: z.array(snowflake).default([]),
    channels: channelsSchema,
  }),
  web: z.object({
    url: z.string().url().default("http://localhost:3000"),
    authSecret: z.string().min(32, "web.authSecret must be at least 32 characters"),
  }),
  google: z
    .object({
      clientId: z.string().optional(),
      clientSecret: z.string().optional(),
    })
    .prefault({}),
  backups: z
    .object({
      time: z.string().regex(/^\d{2}:\d{2}$/, "HH:MM, 24-hour, in the configured time zone").default("03:00"),
      retention: z.number().int().min(1).default(14),
      dir: z.string().default("/backups"),
    })
    .prefault({}),
});

export type AppConfig = z.infer<typeof configSchema>;
export type AppRole = "applicant" | "member" | "recruiter" | "officer";
export const APP_ROLES: AppRole[] = ["applicant", "member", "recruiter", "officer"];

let cached: AppConfig | undefined;

export function configPath(): string {
  return process.env.CONFIG_PATH ?? (existsSync("/config/config.yml") ? "/config/config.yml" : "config.yml");
}

export function parseConfig(raw: unknown): AppConfig {
  const result = configSchema.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid config file:\n${lines.join("\n")}`);
  }
  return result.data;
}

/** Loads and validates config.yml once per process. */
export function loadConfig(): AppConfig {
  if (cached) return cached;
  const path = configPath();
  if (!existsSync(path)) {
    throw new Error(`Config file not found at ${path}. Copy config.example.yml to config.yml and fill it in.`);
  }
  cached = parseConfig(parse(readFileSync(path, "utf8")));
  return cached;
}

/** DATABASE_URL wins over the config file, so Docker Compose can inject it. */
export function databaseUrl(config?: AppConfig): string {
  const url = process.env.DATABASE_URL ?? config?.database.url ?? (cached ?? tryLoad())?.database.url;
  if (!url) throw new Error("No database URL: set DATABASE_URL or database.url in config.yml");
  return url;
}

function tryLoad(): AppConfig | undefined {
  try {
    return loadConfig();
  } catch {
    return undefined;
  }
}

/** Used by tests to inject a config without a file. */
export function setConfigForTests(config: AppConfig | undefined) {
  cached = config;
}
