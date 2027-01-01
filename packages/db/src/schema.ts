/**
 * Full data model for DKPHall (originally True North Guild Tools).
 *
 * Every guild-owned table has a guild_id column. Its default is
 * current_guild_id(), the guild set for the current transaction by
 * withGuild(), and row-level security policies hide other guilds' rows. Code
 * that runs inside withGuild() never names a guild id: inserts pick it up and
 * selects only see that guild.
 *
 * Phase 0 and 1 tables (members, roles, characters, catalog, audit, settings,
 * backups, import) are in active use. The tables under "Later phases" are
 * created now so later phases add features without reshaping data that is
 * already entered; nothing writes to them yet and they may still change before
 * those phases are built.
 */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  foreignKey,
  bigint,
  bigserial,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();
const discordId = (name: string) => varchar(name, { length: 20 });

/** Guild that owns the row. Filled from the transaction's guild (see withGuild). */
const guildId = () =>
  integer("guild_id")
    .notNull()
    .default(sql`current_guild_id()`)
    .references((): AnyPgColumn => guilds.id, { onDelete: "cascade" });

/** A member reference: (guild_id, column) points at members(guild_id, discord_id). */
const memberFk = (name: string, t: { guildId: AnyPgColumn }, col: AnyPgColumn, onDelete: "cascade" | "no action" = "no action") =>
  foreignKey({ name, columns: [t.guildId, col], foreignColumns: [members.guildId, members.discordId] }).onDelete(onDelete);

// ---------------------------------------------------------------------------
// Guilds (platform tables: no row-level security, read by the platform only)
// ---------------------------------------------------------------------------

export type GuildStatus = "active" | "trial" | "past_due" | "suspended" | "cancelled";

export const guilds = pgTable("guilds", {
  id: serial("id").primaryKey(),
  /** Subdomain on the base domain, e.g. "truenorth" for truenorth.dkphall.com. */
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  /** The guild's Discord server. */
  discordGuildId: discordId("discord_guild_id").unique(),
  timezone: text("timezone").notNull().default("America/Chicago"),
  /** Roles, leaders, admins, channels (see guildSettingsSchema in @tn/config). */
  settings: jsonb("settings").notNull().default({}),
  status: text("status").$type<GuildStatus>().notNull().default("active"),
  /** free | roster_unlimited | lifetime (billing arrives in a later phase). */
  plan: text("plan").notNull().default("free"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Custom domains, e.g. truenorth.page. Subdomains of the base domain are not listed here. */
export const guildDomains = pgTable("guild_domains", {
  domain: text("domain").primaryKey(),
  guildId: integer("guild_id")
    .notNull()
    .references(() => guilds.id, { onDelete: "cascade" }),
  verified: boolean("verified").notNull().default(false),
  /**
   * Discord login runs on this domain itself instead of through the DKPHall
   * site. Its callback (https://<domain>/api/auth/callback/discord) must be in
   * the Discord app's redirect list, which holds only a handful.
   */
  directLogin: boolean("direct_login").notNull().default(false),
  createdAt: createdAt(),
});

/** One-time login tickets already used (the DKPHall site hands logins to guild sites). */
export const loginTickets = pgTable("login_tickets", {
  nonce: text("nonce").primaryKey(),
  expiresAt: ts("expires_at").notNull(),
});

/** A guild's own Discord bot. A guild without a row uses the shared bot from config.yml. */
export const guildBots = pgTable("guild_bots", {
  guildId: integer("guild_id")
    .primaryKey()
    .references(() => guilds.id, { onDelete: "cascade" }),
  /** AES-256-GCM, see packages/db/src/secrets.ts. */
  tokenEncrypted: text("token_encrypted").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const appRoleEnum = pgEnum("app_role", ["applicant", "member", "recruiter", "officer"]);
export const memberStatusEnum = pgEnum("member_status", ["active", "departed"]);
export const roleChangeSourceEnum = pgEnum("role_change_source", ["login", "live", "daily_sync", "import", "officer"]);
export const skillCategoryEnum = pgEnum("skill_category", ["crafting", "gathering", "refining", "utility"]);
export const auditSourceEnum = pgEnum("audit_source", ["discord", "web", "system"]);
/** Category of change an audit entry records. Add new categories here. */
export const AUDIT_TYPES = ["roster", "event", "dkp", "timers", "system", "admin"] as const;
export const auditTypeEnum = pgEnum("audit_type", AUDIT_TYPES);
export const importRowStatusEnum = pgEnum("import_row_status", ["pending", "unmatched", "imported", "skipped"]);

// Later phases
export const payoutModeEnum = pgEnum("payout_mode", ["flat", "hourly", "incremental"]);
/** scheduled → live (started) → closed → archived; awaiting_payout and paid arrive with DKP. */
export const eventStatusEnum = pgEnum("event_status", ["scheduled", "live", "awaiting_payout", "paid", "cancelled", "closed", "archived"]);
export const signupStatusEnum = pgEnum("signup_status", ["going", "tentative", "declined"]);
export const tickSourceEnum = pgEnum("tick_source", ["voice", "self", "officer"]);
export const eventOutcomeEnum = pgEnum("event_outcome", ["kill", "no_kill", "na"]);
export const attendanceSourceEnum = pgEnum("attendance_source", ["voice_snapshot", "self_join", "officer_add"]);
export const ledgerReasonEnum = pgEnum("ledger_reason", [
  "event_on_time",
  "event_hourly",
  "event_flat",
  "event_bonus",
  "tracking",
  "bonus",
  "item_purchase",
  "fine",
  "reversal",
  /** Automatic award from an event's payout types (On time, Hourly, Kill, No kill, event bonus). */
  "payout",
  /** Awarded by hand from an event, or a hand-made adjustment. */
  "manual",
  /** DKP decay: the percent a balance loses at the end of a week or month. */
  "decay",
]);

// ---------------------------------------------------------------------------
// Members and roles (Phase 0)
// ---------------------------------------------------------------------------

export const members = pgTable(
  "members",
  {
    guildId: guildId(),
    discordId: discordId("discord_id").notNull(),
    /** Server nickname, else global display name, else username. */
    displayName: text("display_name").notNull(),
    /** Discord username (the unique handle). */
    username: text("username").notNull(),
    avatarUrl: text("avatar_url"),
    /** App roles currently held, mirrored from Discord. */
    roles: appRoleEnum("roles").array().notNull().default(sql`'{}'::app_role[]`),
    status: memberStatusEnum("status").notNull().default("active"),
    /** Still in the Discord server. False after they leave. */
    inServer: boolean("in_server").notNull().default(true),
    /** Earliest known Applicant or Member date. Set by the first role grant, the import, or an officer. */
    guildJoinedAt: ts("guild_joined_at"),
    discordJoinedAt: ts("discord_joined_at"),
    lastMessageAt: ts("last_message_at"),
    departedAt: ts("departed_at"),
    notes: text("notes"),
    rolesSyncedAt: ts("roles_synced_at"),
    /**
     * Applicant welcome DM: pending (queued when we saw them get Applicant),
     * sending, sent, failed (DMs closed), or skipped (switch off or too old).
     * Null = never queued; a member is only ever welcomed once.
     */
    welcomeState: text("welcome_state"),
    welcomeQueuedAt: ts("welcome_queued_at"),
    /** Set when this member pressed "Send me a test" in Settings; the bot DMs them the welcome and clears it. */
    welcomeTestAt: ts("welcome_test_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ name: "members_pkey", columns: [t.guildId, t.discordId] }),
    index("members_display_name_lower_idx").on(sql`lower(${t.displayName})`),
    index("members_username_lower_idx").on(sql`lower(${t.username})`),
  ],
);

export const roleHistory = pgTable(
  "role_history",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    guildId: guildId(),
    memberId: discordId("member_id").notNull(),
    role: appRoleEnum("role").notNull(),
    grantedAt: ts("granted_at"),
    removedAt: ts("removed_at"),
    source: roleChangeSourceEnum("source").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("role_history_member_idx").on(t.guildId, t.memberId, t.role),
    memberFk("role_history_member_fk", t, t.memberId, "cascade"),
  ],
);

// ---------------------------------------------------------------------------
// Catalog (Phase 1)
// ---------------------------------------------------------------------------

/** Event roles (Tank, Healer, ...). A class belongs to one group; classes with none fall in the default group. */
export const classGroups = pgTable(
  "class_groups",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    name: text("name").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    /** Classes without a group count as this group ("DPS is everything else"). */
    isDefault: boolean("is_default").notNull().default(false),
    active: boolean("active").notNull().default(true),
    /** Set for a role made for one event only. Those never show in Taxonomy. */
    eventId: integer("event_id").references((): AnyPgColumn => events.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("class_groups_name_lower_uq").on(t.guildId, sql`lower(${t.name})`).where(sql`${t.eventId} is null`),
    uniqueIndex("class_groups_event_name_uq").on(t.eventId, sql`lower(${t.name})`).where(sql`${t.eventId} is not null`),
  ],
);

export const classes = pgTable(
  "classes",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    name: text("name").notNull(),
    groupId: integer("group_id").references(() => classGroups.id, { onDelete: "set null" }),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("classes_name_lower_uq").on(t.guildId, sql`lower(${t.name})`)],
);

export const races = pgTable(
  "races",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    name: text("name").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("races_name_lower_uq").on(t.guildId, sql`lower(${t.name})`)],
);

export const skills = pgTable(
  "skills",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    name: text("name").notNull(),
    category: skillCategoryEnum("category").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("skills_name_lower_uq").on(t.guildId, sql`lower(${t.name})`)],
);

/** Keys a character can hold (flagging, attunements). Raid keys show crossed swords. */
export const keys = pgTable(
  "keys",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    name: text("name").notNull(),
    /** Optional. A key without one shows as plain text. */
    wikiUrl: text("wiki_url"),
    /** Shown as hover text on the key's name. */
    description: text("description").notNull().default(""),
    isRaid: boolean("is_raid").notNull().default(false),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("keys_name_lower_uq").on(t.guildId, sql`lower(${t.name})`)],
);

// ---------------------------------------------------------------------------
// Characters (Phase 1)
// ---------------------------------------------------------------------------

export const characters = pgTable(
  "characters",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    name: text("name").notNull(),
    level: integer("level"),
    classId: integer("class_id").references(() => classes.id),
    raceId: integer("race_id").references(() => races.id),
    /** Current player, who earns this character's DKP. */
    memberId: discordId("member_id").notNull(),
    /** Informational only: Discord ID or handle of whoever first owned the character. */
    originalOwner: text("original_owner"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("characters_name_lower_uq").on(t.guildId, sql`lower(${t.name})`),
    index("characters_member_idx").on(t.guildId, t.memberId),
    memberFk("characters_member_fk", t, t.memberId),
    check("characters_level_range", sql`${t.level} is null or (${t.level} between 1 and 60)`),
    // A first name and an optional last name after one space: plain letters, capital first. Core normalizeCharacterName also checks the lengths.
    check("characters_name_format", sql`${t.name} ~ '^[A-Z][A-Za-z]*( [A-Z][A-Za-z]*)?$'`),
  ],
);

export const characterSkills = pgTable(
  "character_skills",
  {
    guildId: guildId(),
    characterId: integer("character_id")
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    skillId: integer("skill_id")
      .notNull()
      .references(() => skills.id),
    value: integer("value").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.characterId, t.skillId] }),
    index("character_skills_skill_idx").on(t.skillId, t.value),
    check("character_skills_value_range", sql`${t.value} between 0 and 300`),
  ],
);

export const characterKeys = pgTable(
  "character_keys",
  {
    guildId: guildId(),
    characterId: integer("character_id")
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    keyId: integer("key_id")
      .notNull()
      .references(() => keys.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.characterId, t.keyId] }), index("character_keys_key_idx").on(t.keyId)],
);

// ---------------------------------------------------------------------------
// Audit (Phase 0)
// ---------------------------------------------------------------------------

export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    guildId: guildId(),
    /** Discord ID of the person who acted; null for the system. */
    actorId: discordId("actor_id"),
    actorName: text("actor_name").notNull(),
    /** Category of change: roster, event, dkp, or admin (settings, backups). */
    type: auditTypeEnum("type").notNull(),
    action: text("action").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    summary: text("summary").notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    source: auditSourceEnum("source").notNull(),
    createdAt: createdAt(),
    /** Set once the bot has posted this entry to the audit channel. */
    postedAt: ts("posted_at"),
    postAttempts: integer("post_attempts").notNull().default(0),
  },
  (t) => [
    index("audit_log_created_idx").on(t.guildId, t.createdAt),
    index("audit_log_type_idx").on(t.guildId, t.type, t.id),
    index("audit_log_unposted_idx").on(t.id).where(sql`${t.postedAt} is null`),
    index("audit_log_entity_idx").on(t.entityType, t.entityId),
  ],
);

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** Per-guild key/value settings edited in the web app. Included in backups. */
export const settings = pgTable(
  "settings",
  {
    guildId: guildId(),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    updatedBy: discordId("updated_by"),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ name: "settings_pkey", columns: [t.guildId, t.key] })],
);

// ---------------------------------------------------------------------------
// Backups (Phase 0). These three tables are left out of every dump, so a
// restore never rewinds the backup list, running jobs, or Drive credentials.
// They use text columns rather than enums so a restore (which drops and
// recreates every type in the dump) never touches anything they depend on.
// ---------------------------------------------------------------------------

export type BackupKind = "scheduled" | "manual" | "pre_restore" | "uploaded";
export type JobType = "backup" | "restore";
export type JobStatus = "queued" | "running" | "done" | "failed";

export const BACKUP_EXCLUDED_TABLES = ["backups", "backup_jobs", "backup_state", "login_tickets"] as const;

export const backups = pgTable("backups", {
  id: serial("id").primaryKey(),
  filename: text("filename").notNull().unique(),
  sizeBytes: bigint("size_bytes", { mode: "number" }),
  kind: text("kind").$type<BackupKind>().notNull(),
  createdBy: discordId("created_by"),
  createdAt: createdAt(),
  driveFileId: text("drive_file_id"),
  driveError: text("drive_error"),
  deletedAt: ts("deleted_at"),
});

export const backupJobs = pgTable("backup_jobs", {
  id: serial("id").primaryKey(),
  type: text("type").$type<JobType>().notNull(),
  status: text("status").$type<JobStatus>().notNull().default("queued"),
  /** For a restore: the backup file to restore. */
  filename: text("filename"),
  requestedBy: discordId("requested_by"),
  requestedByName: text("requested_by_name"),
  error: text("error"),
  createdAt: createdAt(),
  startedAt: ts("started_at"),
  finishedAt: ts("finished_at"),
});

/** Google Drive connection and other machine state that must survive a restore. */
export const backupState = pgTable("backup_state", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// Sign-up sheet import (Phase 1)
// ---------------------------------------------------------------------------

export const importRows = pgTable(
  "import_rows",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    batchId: uuid("batch_id").notNull(),
    rowNumber: integer("row_number").notNull(),
    raw: jsonb("raw").notNull(),
    discordHandle: text("discord_handle"),
    characterName: text("character_name"),
    className: text("class_name"),
    originalOwner: text("original_owner"),
    submittedAt: ts("submitted_at"),
    status: importRowStatusEnum("status").notNull().default("pending"),
    matchedMemberId: discordId("matched_member_id"),
    characterId: integer("character_id").references(() => characters.id, { onDelete: "set null" }),
    note: text("note"),
    createdAt: createdAt(),
    resolvedBy: discordId("resolved_by"),
    resolvedAt: ts("resolved_at"),
  },
  (t) => [
    index("import_rows_batch_idx").on(t.batchId, t.status),
    memberFk("import_rows_matched_member_fk", t, t.matchedMemberId),
  ],
);

// ---------------------------------------------------------------------------
// Later phases (schema only for now)
// ---------------------------------------------------------------------------

export const eventCategories = pgTable(
  "event_categories",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    name: text("name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("event_categories_name_uq").on(t.guildId, t.name)],
);

export const mobs = pgTable(
  "mobs",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    name: text("name").notNull(),
    /** Page on monstersandmemories.wiki or the Miraheze wiki; loot is read from it. */
    wikiUrl: text("wiki_url"),
    /** Loot read from the wiki page: [{ name, url, section }]. */
    loot: jsonb("loot").notNull().default([]),
    lootFetchedAt: ts("loot_fetched_at"),
    /** Why the last loot lookup failed (null when it worked). */
    lootError: text("loot_error"),
    /** Respawn timing, for mob timers later. */
    respawnMinutes: integer("respawn_minutes"),
    varianceMinutes: integer("variance_minutes").notNull().default(0),
    lastDeathAt: ts("last_death_at"),
    lastDeathBy: discordId("last_death_by"),
    isUp: boolean("is_up").notNull().default(false),
    /** When /pop last marked it up (cleared by a time of death). */
    upAt: ts("up_at"),
    /**
     * An earthquake respawned it: an extra spawn that is up now. Its kill uses
     * the spawn up and leaves the real time of death (the timer) alone.
     */
    quakeUp: boolean("quake_up").notNull().default(false),
    /** When the last earthquake hit this mob (kept after its spawn is used up). */
    quakeAt: ts("quake_at"),
    /** When its earthquake spawn was killed; cleared by the next real time of death or earthquake. */
    quakeKilledAt: ts("quake_killed_at"),
    /** The time of death before the last one, so officers can turn a kill into an earthquake kill. */
    prevDeathAt: ts("prev_death_at"),
    /** When /pop last sent a batphone for it: repeats within 30 seconds are ignored. */
    batphoneAt: ts("batphone_at"),
    alertSentFor: ts("alert_sent_for"),
    active: boolean("active").notNull().default(true),
    /**
     * raid = added by officers, with timers and event links; general = added
     * when an item's wiki page names it as a dropper (no settings). Officers can
     * upgrade a general mob to a raid mob.
     */
    kind: text("kind").$type<MobKind>().notNull().default("raid"),
    /** Where it spawns, read from its wiki page. */
    zoneId: integer("zone_id").references(() => zones.id),
    zoneCheckedAt: ts("zone_checked_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("mobs_name_uq").on(t.guildId, t.name)],
);

/**
 * The one-time read of past Discord messages for item links (the last month,
 * when item link reading is first turned on). One row per channel; before_id is
 * how far back it has read, so a restart picks up there.
 */
export const historyScans = pgTable(
  "history_scans",
  {
    guildId: guildId(),
    channelId: discordId("channel_id").notNull(),
    channelName: text("channel_name"),
    /** Read messages back to this time. */
    untilAt: ts("until_at").notNull(),
    /** Oldest message read so far (the next page is before it). */
    beforeId: discordId("before_id"),
    messagesRead: integer("messages_read").notNull().default(0),
    linksQueued: integer("links_queued").notNull().default(0),
    doneAt: ts("done_at"),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.guildId, t.channelId] })],
);

/**
 * The one-time import of the whole item list from the Miraheze wiki's item
 * database (the same data its ItemSearch page pages through, 50 at a time).
 * Phase "items" reads items and stats, then "drops" reads who drops them.
 * offset is how far it has got, so a restart carries on.
 */
export const itemImports = pgTable("item_imports", {
  id: serial("id").primaryKey(),
  guildId: guildId(),
  /** "links" = a pass that only fills in items' in-game link IDs. */
  /** "icons" = a pass that fills in items' icon names and the resistances earlier imports didn't read. */
  phase: text("phase").$type<"items" | "drops" | "links" | "icons" | "done">().notNull().default("items"),
  offset: integer("offset").notNull().default(0),
  nextAt: ts("next_at").notNull().defaultNow(),
  itemsRead: integer("items_read").notNull().default(0),
  itemsAdded: integer("items_added").notNull().default(0),
  mobsAdded: integer("mobs_added").notNull().default(0),
  failures: integer("failures").notNull().default(0),
  lastError: text("last_error"),
  startedBy: discordId("started_by"),
  startedByName: text("started_by_name"),
  createdAt: createdAt(),
  doneAt: ts("done_at"),
});

export const MOB_KINDS = ["raid", "general"] as const;
export type MobKind = (typeof MOB_KINDS)[number];

/** Game zones, read from the wikis. Shared by all guilds (no guild_id), like items. */
export const zones = pgTable("zones", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  wikiUrl: text("wiki_url"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Which mobs an item drops from (an item can drop from many mobs, a mob drops many items). */
export const mobItems = pgTable(
  "mob_items",
  {
    guildId: guildId(),
    mobId: integer("mob_id")
      .notNull()
      .references(() => mobs.id, { onDelete: "cascade" }),
    itemId: integer("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.mobId, t.itemId] }), index("mob_items_item_idx").on(t.itemId)],
);

/**
 * Wiki pages waiting to be read by the bot: item links people posted in
 * Discord (kind "item") and mob pages whose zone hasn't been checked
 * (kind "mob_zone"). Work is driven by this table so a restart picks up where
 * it stopped.
 */
export const wikiScrapes = pgTable(
  "wiki_scrapes",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    kind: text("kind").$type<"item" | "mob_zone">().notNull(),
    url: text("url").notNull(),
    mobId: integer("mob_id").references(() => mobs.id, { onDelete: "cascade" }),
    requestedBy: discordId("requested_by"),
    requestedByName: text("requested_by_name"),
    /** The Discord message the link was posted in, so the bot can mark it once the item is added. */
    channelId: discordId("channel_id"),
    messageId: discordId("message_id"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
    /** Set when finished (worked, or gave up); result says what happened. */
    doneAt: ts("done_at"),
    result: text("result"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("wiki_scrapes_uq").on(t.guildId, t.kind, t.url), index("wiki_scrapes_due_idx").on(t.doneAt, t.nextAttemptAt)],
);

export const eventTemplates = pgTable(
  "event_templates",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    name: text("name").notNull(),
    categoryId: integer("category_id").references(() => eventCategories.id),
    mobId: integer("mob_id").references(() => mobs.id),
    description: text("description"),
    /** Events of this type must name a mob (e.g. a triggered boss raid). */
    requiresMob: boolean("requires_mob").notNull().default(false),
    /** Can be associated with a specific mob: the type shows under each raid mob in DKP Values > Mob Values. */
    mobSpecific: boolean("mob_specific").notNull().default(false),
    /** Events of this type take attendance and pay DKP. Off = a plain signup event (small group content): no attendance, items, kills or bonuses. */
    awardsDkp: boolean("awards_dkp").notNull().default(true),
    /**
     * A single award raid (what a batphone opens): one rolling attendance and one
     * award for everyone on it, Kill or No Kill. No On time or hourly pay.
     */
    singleAward: boolean("single_award").notNull().default(false),
    /** Lowest role that may create events of this type: applicant, member, recruiter or officer. */
    createLevel: text("create_level").$type<"applicant" | "member" | "recruiter" | "officer">().notNull().default("officer"),
    /** Default role slots: [{ groupId, required, allowed }] (allowed null = no limit). */
    roleSlots: jsonb("role_slots").notNull().default([]),
    /** Optional limit on Going signups. */
    signupCap: integer("signup_cap"),
    /** Payout rule; null until DKP arrives. */
    payoutMode: payoutModeEnum("payout_mode"),
    flatAmount: integer("flat_amount"),
    killAmount: integer("kill_amount"),
    noKillAmount: integer("no_kill_amount"),
    onTimeAmount: integer("on_time_amount"),
    hourlyAmount: integer("hourly_amount"),
    perHourRate: integer("per_hour_rate"),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("event_templates_name_uq").on(t.guildId, t.name)],
);

export const eventSeries = pgTable("event_series", {
  id: serial("id").primaryKey(),
  guildId: guildId(),
  templateId: integer("template_id").references(() => eventTemplates.id),
  title: text("title"),
  /** Settings each new week's event copies (see EventConfig in @tn/core). */
  config: jsonb("config").notNull().default({}),
  /** 0 = Sunday, in the guild's time zone. */
  weekday: integer("weekday").notNull(),
  startTime: varchar("start_time", { length: 5 }).notNull(),
  voiceChannelId: discordId("voice_channel_id"),
  active: boolean("active").notNull().default(true),
  createdBy: discordId("created_by"),
  createdAt: createdAt(),
});

/**
 * The guild's event image library: every cover image uploaded for an event,
 * offered again on the event form. An event's image is its Discord event's cover.
 */
export const eventImages = pgTable(
  "event_images",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    contentType: text("content_type").notNull(),
    /** Base64 image data (a few MB at most). */
    data: text("data").notNull(),
    /** The uploaded file's name without its extension; null on images from before the library. */
    name: text("name"),
    /** Hex SHA-256 of the image bytes: the same file uploaded twice is one library image. */
    sha256: text("sha256"),
    /** A small base64 JPEG for the library grid, made in the uploader's browser; null = show the image itself. */
    thumb: text("thumb"),
    /** Set when someone removes the image from the library; events that use it keep it. */
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
    createdBy: discordId("created_by"),
    createdAt: createdAt(),
  },
  (t) => [index("event_images_sha256_idx").on(t.guildId, t.sha256)],
);

/**
 * A guild's logo for the site header (Settings > Branding): one per guild,
 * already trimmed and scaled down in the uploader's browser. Its size and
 * version are in the guild's settings (branding.logo), so the header needs no
 * query to draw it.
 */
export const guildLogos = pgTable("guild_logos", {
  guildId: guildId().primaryKey(),
  contentType: text("content_type").notNull(),
  /** Base64 image data (a few hundred KB at most). */
  data: text("data").notNull(),
  createdBy: discordId("created_by"),
  updatedAt: updatedAt(),
});

/** flat = extra points at the check; multiplier = the check's payouts times this. */
/** A bonus, with who set it, when and why (bonuses set before justifications were required have only kind and value). */
export type CheckBonus = { kind: "flat" | "multiplier"; value: number; why?: string; by?: string; byName?: string; at?: string };
/** "all" or an attendance check's idx → its bonus. */
export type EventBonuses = Record<string, CheckBonus>;

export const events = pgTable("events", {
  id: serial("id").primaryKey(),
  guildId: guildId(),
  title: text("title").notNull(),
  templateId: integer("template_id").references(() => eventTemplates.id),
  seriesId: integer("series_id").references(() => eventSeries.id),
  /** Optional mob this event is for. */
  mobId: integer("mob_id").references(() => mobs.id),
  description: text("description"),
  /** Payout rule copied at creation; null until DKP arrives. */
  payoutMode: payoutModeEnum("payout_mode"),
  payoutRule: jsonb("payout_rule").notNull().default({}),
  /** Role slots: [{ groupId, required, allowed }] (allowed null = no limit). */
  roleSlots: jsonb("role_slots").notNull().default([]),
  /** Optional limit on Going signups. */
  signupCap: integer("signup_cap"),
  /** Optional minimum character level (40-60). Lower characters may still sign up; they're told to check their roster level. */
  minLevel: integer("min_level"),
  /** No-DKP events only: the top of the level range (1-60), with minLevel as its floor. */
  maxLevel: integer("max_level"),
  /** This event only: class id → class group id, overriding the Taxonomy groups. */
  groupOverrides: jsonb("group_overrides").notNull().default({}),
  /** Minutes before start to ping signups; null = the server's setting, 0 = no reminder. */
  reminderMinutes: integer("reminder_minutes"),
  startAt: ts("start_at").notNull(),
  /** Officers ended the raid (Stop Hourly Raid, /event end): no more hourly checks. Items stay open until the event closes. */
  endedAt: ts("ended_at"),
  /** The raid is paused since then: its hourly clock stands still. */
  checksPausedAt: ts("checks_paused_at"),
  /** How long earlier pauses lasted in all; the hourly checks still to come are that much later. */
  checksPausedMs: integer("checks_paused_ms").notNull().default(0),
  channelId: discordId("channel_id"),
  threadId: discordId("thread_id"),
  panelMessageId: discordId("panel_message_id"),
  voiceChannelId: discordId("voice_channel_id"),
  /** Cover image for the Discord event. */
  imageId: integer("image_id").references(() => eventImages.id, { onDelete: "set null" }),
  /** The Discord scheduled event that mirrors this event ("" = deliberately none, e.g. deleted by hand). */
  discordEventId: varchar("discord_event_id", { length: 20 }),
  /** When the Discord event last matched this event (title, time, description, image). */
  discordEventSyncedAt: ts("discord_event_synced_at"),
  /** Discord event status last set: 1 scheduled, 2 active, 3 completed, 4 cancelled. */
  discordEventStatus: integer("discord_event_status"),
  /** Channel created in the hidden test category (events feature still in testing: Guild Admins only or Officers). */
  testMode: boolean("test_mode").notNull().default(false),
  /** Copied from the event type when the event is made and fixed from then on. False = a no-DKP signup event: no voice channel, attendance, items, kills, bonuses or Discord event. */
  awardsDkp: boolean("awards_dkp").notNull().default(true),
  /** Started before DKP did (settings dkp.startAt): pays nothing and none of its ledger rows count. Set once, when DKP starts (core dkp-start.ts). */
  beforeDkpStart: boolean("before_dkp_start").notNull().default(false),
  /** A single award raid: follows its type, also when the type is changed with /event type. */
  singleAward: boolean("single_award").notNull().default(false),
  /** A no-DKP event that a DKP raid was scheduled over: the raid ({ title, startAt }) its creator is still to be told about in the event's channel. */
  raidConflict: jsonb("raid_conflict").$type<{ title: string; startAt: string } | null>(),
  status: eventStatusEnum("status").notNull().default("scheduled"),
  outcome: eventOutcomeEnum("outcome"),
  lastActivityAt: ts("last_activity_at"),
  reminderSentAt: ts("reminder_sent_at"),
  /** The start reminder in the event channel, until the bot deletes it when the event starts. */
  reminderMessageId: discordId("reminder_message_id"),
  /** For a weekly event: next week's event has been created. */
  nextCreatedAt: ts("next_created_at"),
  closedAt: ts("closed_at"),
  closedBy: discordId("closed_by"),
  /** "Closes in 3 hours" was posted for officers and the creator. */
  closeWarnedAt: ts("close_warned_at"),
  /** "Closed, loot is locked" was posted in the channel. */
  closeNoticeAt: ts("close_notice_at"),
  /** Signups missing from attendance were pinged ahead of the archive. */
  noShowPingedAt: ts("no_show_pinged_at"),
  /** Made by /pop with the batphone sent: a mob that just spawned. */
  batphone: boolean("batphone").notNull().default(false),
  /** A raid on a mob's earthquake spawn: its time of death never moves the mob's timer. */
  earthquake: boolean("earthquake").notNull().default(false),
  /** The "record the time of death" note was posted in the channel. */
  todNoteAt: ts("tod_note_at"),
  /** "This event has begun" was posted in the channel (DKP raids only). */
  beganNoteAt: ts("began_note_at"),
  /** Time of death of the event's mob, and how it was set: tod (the command), item (first item recorded), close (closed with none). */
  todAt: ts("tod_at"),
  todBy: discordId("tod_by"),
  todSource: text("tod_source"),
  cancelledAt: ts("cancelled_at"),
  archivedAt: ts("archived_at"),
  /** The archive synopsis was posted (so a retry after a failed channel delete or a restart doesn't post it twice). */
  synopsisPostedAt: ts("synopsis_posted_at"),
  /** Set when the panel needs redrawing by the bot. */
  panelDirtyAt: ts("panel_dirty_at"),
  /** Set when attendance, kills or the bonus changed, so the bot works out the event's awards again. */
  payoutDirtyAt: ts("payout_dirty_at"),
  /** Bonuses on attendance checks (/event bonus, event page): one for all checks ("all") and/or one per check, keyed by its idx, which wins there. */
  bonuses: jsonb("bonuses").$type<EventBonuses>().notNull().default({}),
  /** Attendance checks (idx) an officer deleted. They still count as taken, so the bot doesn't take them again. */
  deletedChecks: jsonb("deleted_checks").$type<number[]>().notNull().default([]),
  /** Retired: the old whole-event bonus, kept only as history on events archived before `bonuses`. */
  bonusKind: text("bonus_kind").$type<"flat" | "multiplier">(),
  bonusValue: doublePrecision("bonus_value"),
  createdBy: discordId("created_by"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Items that dropped at an event, recorded with /loot add while it runs. Locked once the event closes. */
export const eventLoot = pgTable("event_loot", {
  id: serial("id").primaryKey(),
  guildId: guildId(),
  eventId: integer("event_id")
    .notNull()
    .references(() => events.id, { onDelete: "cascade" }),
  /** The item list entry, when the item is known. */
  itemId: integer("item_id").references(() => items.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  url: text("url"),
  /** Who won it. */
  characterId: integer("character_id").references(() => characters.id, { onDelete: "set null" }),
  characterName: text("character_name"),
  memberId: discordId("member_id"),
  /** What the winner spent on it (the in-game bid), when recorded. */
  cost: integer("cost"),
  addedBy: discordId("added_by"),
  /** Added on the site: the bot still has to say so in the event's Discord thread. */
  announce: boolean("announce").notNull().default(false),
  createdAt: createdAt(),
});

export const eventSignups = pgTable(
  "event_signups",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    eventId: integer("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    memberId: discordId("member_id").notNull(),
    characterId: integer("character_id").references(() => characters.id, { onDelete: "set null" }),
    status: signupStatusEnum("status").notNull(),
    /** Role (class group) the character fills, fixed at signup or by an officer. */
    groupId: integer("group_id").references(() => classGroups.id, { onDelete: "set null" }),
    waitlisted: boolean("waitlisted").notNull().default(false),
    /** An officer placed this signup: it keeps its slot whatever the limits say. */
    forced: boolean("forced").notNull().default(false),
    /** First come, first served: when this signup last became Going. */
    queuedAt: ts("queued_at").notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("event_signups_event_member_uq").on(t.eventId, t.memberId), memberFk("event_signups_member_fk", t, t.memberId)],
);

/** One attendance checkpoint: On time at start, then each hour. */
export const eventTicks = pgTable(
  "event_ticks",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    eventId: integer("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    /** 0 = On time, 1 = Hour 1, ...; kills are numbered from KILL_IDX_BASE (100 = Kill 1). */
    idx: integer("idx").notNull(),
    /** tick = an On time or hourly checkpoint; kill = a mob died (people in voice when it was recorded). */
    /** tick = On time/hourly checkpoint; kill = /event kill; tod = time of death from /tod or the first item (mobs with variance, once per event). */
    /** nokill = a failed attempt at an hourly raid (Add No-Kill, /event nokill), numbered from 200. On a single award raid, tod is the voice read taken when its outcome or time of death is recorded. */
    kind: text("kind").$type<"tick" | "kill" | "tod" | "nokill">().notNull().default("tick"),
    /** For a kill: the mob that died. */
    mobId: integer("mob_id").references(() => mobs.id, { onDelete: "set null" }),
    /** For a kill, or the final check when a raid is ended: waiting for the bot to read who is in voice. */
    voicePending: boolean("voice_pending").notNull().default(false),
    takenAt: ts("taken_at").notNull().defaultNow(),
    /** People in voice at the snapshot (including those not on the roster). */
    voiceCount: integer("voice_count").notNull().default(0),
    /** The bot was offline when this checkpoint was due: nobody was read from voice; members add themselves. */
    missed: boolean("missed").notNull().default(false),
    /** Members the bot found in voice who were then taken off by hand: member id → who did it. */
    takenOff: jsonb("taken_off").$type<Record<string, "self" | "officer">>().notNull().default({}),
  },
  (t) => [uniqueIndex("event_ticks_event_idx_uq").on(t.eventId, t.idx)],
);

/** Who has already been sent the "Interested doesn't sign you up" DM for an event, so a bot restart doesn't send it again. */
export const eventInterestNudges = pgTable(
  "event_interest_nudges",
  {
    guildId: guildId(),
    eventId: integer("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    /** Discord user id; may not be on the roster. */
    memberId: discordId("member_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.memberId] })],
);

/**
 * The attendance overview DM each attendee gets with the officer close warning
 * (Dustin, 2026-12-29). Queued here in one go, then sent a few per pass, so a
 * restart carries on where it stopped and nobody gets it twice.
 */
export const eventReviewDms = pgTable(
  "event_review_dms",
  {
    guildId: guildId(),
    eventId: integer("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    memberId: discordId("member_id").notNull(),
    /** pending → sending → sent | closed (their DMs are closed) | failed | skipped. */
    state: text("state").notNull().default("pending"),
    /** When a pass took it to send: a row left in "sending" by a restart is tried again after a few minutes. */
    claimedAt: ts("claimed_at"),
    doneAt: ts("done_at"),
    /** Counted in the event's audit entry (and, with closed DMs, pinged in its channel). */
    reportedAt: ts("reported_at"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.memberId] })],
);

export const tickAttendance = pgTable(
  "tick_attendance",
  {
    guildId: guildId(),
    tickId: integer("tick_id")
      .notNull()
      .references(() => eventTicks.id, { onDelete: "cascade" }),
    memberId: discordId("member_id").notNull(),
    source: tickSourceEnum("source").notNull(),
    addedBy: discordId("added_by"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.tickId, t.memberId] }), memberFk("tick_attendance_member_fk", t, t.memberId, "cascade")],
);

export const attendance = pgTable(
  "attendance",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    guildId: guildId(),
    eventId: integer("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    memberId: discordId("member_id").notNull(),
    source: attendanceSourceEnum("source").notNull(),
    joinedAt: ts("joined_at").notNull(),
    leftAt: ts("left_at"),
    addedBy: discordId("added_by"),
  },
  (t) => [index("attendance_event_idx").on(t.eventId, t.memberId), memberFk("attendance_member_fk", t, t.memberId)],
);

/**
 * Hourly roles (DKP Values > Hourly Roles): jobs members sign in to with
 * /role start and are paid for by the hour. Officers add them and set every
 * rule; tracking a spawn window is one built from these settings, not a
 * special case.
 */
export const hourlyRoles = pgTable(
  "hourly_roles",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    name: text("name").notNull(),
    /** An emoji shown beside the role on the timers board and in DMs; null = ⏱️. */
    icon: text("icon"),
    /** DKP per hour signed in; null = 0. Paid per session, rounded down. */
    perHour: integer("per_hour"),
    /** A session is closed (and paid up to here) after this long; null = no limit. */
    maxMinutes: integer("max_minutes"),
    /** How many people can hold the role at once (per mob when the session has one); null = no limit. */
    maxCount: integer("max_count"),
    /** Officers switch a role off on the fly: nobody can sign in, and everyone in it is signed out. */
    enabled: boolean("enabled").notNull().default(true),
    /** Rate and limits can be set per mob (DKP Values > Mob Values). */
    mobOverride: boolean("mob_override").notNull().default(false),
    /** Signing in needs a mob. */
    requiresMob: boolean("requires_mob").notNull().default(false),
    /** Spawn window rules: only mobs with a variance, only once the window is open, and a pop or time of death signs everyone out. */
    windowOnly: boolean("window_only").notNull().default(false),
    /** What to do in the role (guide Markdown; {mob} = the mob's name), shown on sign-in. Null = none. */
    instructions: text("instructions"),
    /** Removed roles are kept for their past sessions. */
    archivedAt: ts("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("hourly_roles_name_uq").on(t.guildId, sql`lower(${t.name})`).where(sql`archived_at is null`),
  ],
);

/** A mob's own rate and limits for an hourly role that can be overridden per mob; null = the role's. */
export const hourlyRoleMobValues = pgTable(
  "hourly_role_mob_values",
  {
    guildId: guildId(),
    roleId: integer("role_id")
      .notNull()
      .references(() => hourlyRoles.id, { onDelete: "cascade" }),
    mobId: integer("mob_id")
      .notNull()
      .references(() => mobs.id, { onDelete: "cascade" }),
    perHour: integer("per_hour"),
    maxMinutes: integer("max_minutes"),
    maxCount: integer("max_count"),
    /** This mob's own instructions for the role; null = the role's. */
    instructions: text("instructions"),
    /** The role is switched off for this mob only. */
    disabled: boolean("disabled").notNull().default(false),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.mobId] }), index("hourly_role_mob_values_mob_idx").on(t.mobId)],
);

/** Sign-ins to an hourly role (the table keeps the name it had when tracking was the only one). */
export const trackingSessions = pgTable(
  "tracking_sessions",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    memberId: discordId("member_id").notNull(),
    roleId: integer("role_id")
      .notNull()
      .references(() => hourlyRoles.id),
    /** The mob the role is held on; null for roles that don't need one. */
    mobId: integer("mob_id").references(() => mobs.id),
    templateId: integer("template_id").references(() => eventTemplates.id),
    signedInAt: ts("signed_in_at").notNull(),
    signedOutAt: ts("signed_out_at"),
    /** stopped (by themselves), officer, popped, tod, time_limit, role_disabled, role_removed, raid_started. */
    closedReason: text("closed_reason"),
    /** Who ran /role stop (themselves or an officer); null when it closed on its own. */
    stoppedBy: discordId("stopped_by"),
    /** The character paid (their highest-level character when the session closed). */
    characterId: integer("character_id").references(() => characters.id, { onDelete: "set null" }),
    /** Points paid for the session; null when points were off. */
    dkpPaid: integer("dkp_paid"),
    /** The "your tracking stopped" DM: claimed when the bot starts sending, so a restart doesn't send it twice. */
    notifiedAt: ts("notified_at"),
  },
  (t) => [
    memberFk("tracking_sessions_member_fk", t, t.memberId),
    // One open session per member.
    uniqueIndex("tracking_sessions_open_uq").on(t.guildId, t.memberId).where(sql`signed_out_at is null`),
    index("tracking_sessions_mob_idx").on(t.mobId, t.signedOutAt),
  ],
);

/** Game item database from monstersandmemories.wiki. Shared by all guilds (no guild_id). */
export const items = pgTable("items", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  wikiUrl: text("wiki_url").unique(),
  imageUrl: text("image_url"),
  slot: text("slot"),
  stats: jsonb("stats"),
  usableClasses: text("usable_classes").array(),
  dropSources: text("drop_sources").array(),
  /** Item flags shown on the wiki, e.g. MAGIC, NODROP. */
  flags: text("flags").array(),
  /**
   * The item's in-game link ID (24 hex characters), from the wikis or pasted
   * by an officer. The game's chat link is <a href="item|ID">[Name]</a>.
   */
  gameLinkId: text("game_link_id"),
  /** The wiki's name for the item's icon picture (many items share one), e.g. Itemicon0023AB. The picture itself is in item_icons. */
  iconId: text("icon_id"),
  /** Set when someone opened a gear set holding this item while it had no icon name: the bot looks the name up, then clears it. */
  iconWantedAt: ts("icon_wanted_at"),
  /** When the icon name was last looked up for this one item. */
  iconCheckedAt: ts("icon_checked_at"),
  /** When stats were last read from the wiki, and why the last read failed. */
  statsFetchedAt: ts("stats_fetched_at"),
  statsError: text("stats_error"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Item icon pictures, read from the wiki a few at a time. Shared by all guilds
 * (no guild_id), like items. A row without data is one still to fetch, or one
 * the wiki didn't have (error says why).
 */
export const itemIcons = pgTable("item_icons", {
  iconId: text("icon_id").primaryKey(),
  contentType: text("content_type"),
  /** Base64 image data (a few KB). */
  data: text("data"),
  attempts: integer("attempts").notNull().default(0),
  error: text("error"),
  /** Not tried again before this time. */
  nextAt: ts("next_at").notNull().defaultNow(),
  fetchedAt: ts("fetched_at"),
  createdAt: createdAt(),
});

/** The slots of a gear set, as the game's inventory window lays them out. */
export const GEAR_SLOTS = [
  "ear1", "neck", "head", "face", "ear2",
  "chest", "shirt", "wrist1", "waist", "finger1", "legs",
  "back", "shoulders", "wrist2", "hands", "finger2", "feet",
  "primary", "secondary", "range", "ammo",
] as const;
export type GearSlot = (typeof GEAR_SLOTS)[number];

/**
 * A character's named gear sets. Every character has a default set, which has
 * no row until someone first edits it (isDefault rows are made then).
 */
export const gearSets = pgTable(
  "gear_sets",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    characterId: integer("character_id")
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("gear_sets_name_uq").on(t.characterId, sql`lower(${t.name})`),
    uniqueIndex("gear_sets_default_uq").on(t.characterId).where(sql`${t.isDefault}`),
  ],
);

export const gearSetItems = pgTable(
  "gear_set_items",
  {
    guildId: guildId(),
    gearSetId: integer("gear_set_id")
      .notNull()
      .references(() => gearSets.id, { onDelete: "cascade" }),
    slot: text("slot").$type<GearSlot>().notNull(),
    itemId: integer("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    /** The enchant on this item, as core's gear-math names it ("exceptional-wis"). Cleared when the slot's item changes. */
    enchant: text("enchant"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.gearSetId, t.slot] }), index("gear_set_items_item_idx").on(t.itemId)],
);

/** What a queued Discord share holds: the embed the bot posts. */
export interface DiscordSharePayload {
  title: string;
  url: string;
  description: string;
  fields: { name: string; value: string; inline?: boolean }[];
  footer?: string;
}

/**
 * Things a member asked the site to post in a Discord channel (a gear set so
 * far). The web app queues a row; the bot posts it and saves the message id.
 */
export const discordShares = pgTable(
  "discord_shares",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    kind: text("kind").notNull(),
    channelId: discordId("channel_id").notNull(),
    /** Who asked; the bot checks again that they can send in the channel. */
    requestedBy: discordId("requested_by").notNull(),
    payload: jsonb("payload").$type<DiscordSharePayload>().notNull(),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    /** Set once it's posted or given up on. */
    doneAt: timestamp("done_at", { withTimezone: true }),
    messageId: discordId("message_id"),
    createdAt: createdAt(),
  },
  (t) => [index("discord_shares_pending_idx").on(t.guildId).where(sql`${t.doneAt} is null`), index("discord_shares_by_idx").on(t.requestedBy, t.createdAt)],
);

export const itemAwards = pgTable(
  "item_awards",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    itemId: integer("item_id")
      .notNull()
      .references(() => items.id),
    memberId: discordId("member_id").notNull(),
    characterId: integer("character_id").references(() => characters.id),
    bid: integer("bid").notNull(),
    eventId: integer("event_id").references(() => events.id),
    enteredBy: discordId("entered_by"),
    officerOverride: boolean("officer_override").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [memberFk("item_awards_member_fk", t, t.memberId)],
);

/** Append-only. Nothing updates or deletes a row; a reversal is a new row pointing at the original. */
export const dkpLedger = pgTable(
  "dkp_ledger",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    guildId: guildId(),
    memberId: discordId("member_id").notNull(),
    amount: integer("amount").notNull(),
    reason: ledgerReasonEnum("reason").notNull(),
    eventId: integer("event_id").references(() => events.id),
    /** For an adjustment made from an event's page (Award individuals): that event, so the page can list it. Unlike event_id it has no say in when the row counts. */
    forEventId: integer("for_event_id").references(() => events.id, { onDelete: "set null" }),
    trackingSessionId: integer("tracking_session_id").references(() => trackingSessions.id),
    itemAwardId: integer("item_award_id").references(() => itemAwards.id),
    reversesId: bigint("reverses_id", { mode: "number" }).references((): AnyPgColumn => dkpLedger.id),
    /** The character that earned or spent it (DKP always goes to the attending character). Null on rows for members with no characters. */
    characterId: integer("character_id").references(() => characters.id, { onDelete: "set null" }),
    /** The payout type this came from, and the checkpoint or kill it was for. */
    payoutTypeId: integer("payout_type_id").references(() => payoutTypes.id, { onDelete: "set null" }),
    tickId: integer("tick_id").references(() => eventTicks.id, { onDelete: "set null" }),
    /** For an item purchase: the item recorded at the event. */
    lootId: integer("loot_id").references(() => eventLoot.id, { onDelete: "set null" }),
    /** What it was for, kept as text so the history reads the same after renames and deletions ("Kill: Zladen"). */
    label: text("label"),
    note: text("note"),
    createdBy: discordId("created_by"),
    approvedBy: discordId("approved_by"),
    createdAt: createdAt(),
  },
  (t) => [
    index("dkp_ledger_member_idx").on(t.guildId, t.memberId, t.createdAt),
    index("dkp_ledger_event_idx").on(t.eventId),
    index("dkp_ledger_character_idx").on(t.characterId),
    memberFk("dkp_ledger_member_fk", t, t.memberId),
  ],
);

export const PAYOUT_TRIGGERS = ["kill", "tod", "no_kill", "on_time", "hourly", "manual"] as const;
export type PayoutTrigger = (typeof PAYOUT_TRIGGERS)[number];
export const PAYOUT_RECIPIENTS = ["voice", "attendees"] as const;
export type PayoutRecipients = (typeof PAYOUT_RECIPIENTS)[number];

/** What can pay out at an event (Kill, Camp hour, Early show...): when it fires, who gets it, and its default amount. */
export const payoutTypes = pgTable(
  "payout_types",
  {
    id: serial("id").primaryKey(),
    guildId: guildId(),
    name: text("name").notNull(),
    trigger: text("trigger").$type<PayoutTrigger>().notNull(),
    /** voice = whoever is on that checkpoint or kill; attendees = everyone on any of the event's checkpoints. */
    recipients: text("recipients").$type<PayoutRecipients>().notNull().default("voice"),
    /** Unused: amounts come from an event type and payout pair (and a raid mob's own values). */
    defaultAmount: integer("default_amount").notNull().default(0),
    sortOrder: integer("sort_order").notNull().default(0),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("payout_types_name_lower_uq").on(t.guildId, sql`lower(${t.name})`)],
);

/** The payout types that apply to an event type, with the amount it pays (null = 0). */
export const eventTypePayouts = pgTable(
  "event_type_payouts",
  {
    guildId: guildId(),
    eventTypeId: integer("event_type_id")
      .notNull()
      .references(() => eventTemplates.id, { onDelete: "cascade" }),
    payoutTypeId: integer("payout_type_id")
      .notNull()
      .references(() => payoutTypes.id, { onDelete: "cascade" }),
    amount: integer("amount"),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.eventTypeId, t.payoutTypeId] })],
);

/** A raid mob's own amount for a payout under an event type, overriding the event type's default. */
export const mobPayoutValues = pgTable(
  "mob_payout_values",
  {
    guildId: guildId(),
    mobId: integer("mob_id")
      .notNull()
      .references(() => mobs.id, { onDelete: "cascade" }),
    eventTypeId: integer("event_type_id")
      .notNull()
      .references(() => eventTemplates.id, { onDelete: "cascade" }),
    payoutTypeId: integer("payout_type_id")
      .notNull()
      .references(() => payoutTypes.id, { onDelete: "cascade" }),
    amount: integer("amount").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.mobId, t.eventTypeId, t.payoutTypeId] }), index("mob_payout_values_type_idx").on(t.eventTypeId)],
);

/** Tables with a guild_id column and row-level security. */
export const GUILD_TABLES = [
  "guild_logos",
  "event_images",
  "event_loot",
  "members",
  "role_history",
  "class_groups",
  "classes",
  "races",
  "skills",
  "characters",
  "character_skills",
  "keys",
  "character_keys",
  "audit_log",
  "settings",
  "import_rows",
  "event_categories",
  "mobs",
  "mob_items",
  "wiki_scrapes",
  "history_scans",
  "item_imports",
  "event_templates",
  "event_series",
  "events",
  "attendance",
  "event_signups",
  "event_ticks",
  "tick_attendance",
  "event_interest_nudges",
  "event_review_dms",
  "hourly_roles",
  "hourly_role_mob_values",
  "tracking_sessions",
  "item_awards",
  "dkp_ledger",
  "payout_types",
  "event_type_payouts",
  "mob_payout_values",
  "gear_sets",
  "gear_set_items",
  "discord_shares",
] as const;
