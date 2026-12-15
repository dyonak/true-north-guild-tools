/**
 * Full data model for True North Guild Tools.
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
  bigint,
  bigserial,
  boolean,
  check,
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

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const appRoleEnum = pgEnum("app_role", ["applicant", "member", "recruiter", "officer"]);
export const memberStatusEnum = pgEnum("member_status", ["active", "departed"]);
export const roleChangeSourceEnum = pgEnum("role_change_source", ["login", "live", "daily_sync", "import", "officer"]);
export const skillCategoryEnum = pgEnum("skill_category", ["crafting", "gathering", "refining", "utility"]);
export const auditSourceEnum = pgEnum("audit_source", ["discord", "web", "system"]);
export const importRowStatusEnum = pgEnum("import_row_status", ["pending", "unmatched", "imported", "skipped"]);

// Later phases
export const payoutModeEnum = pgEnum("payout_mode", ["flat", "hourly", "incremental"]);
export const eventStatusEnum = pgEnum("event_status", ["scheduled", "live", "awaiting_payout", "paid", "cancelled"]);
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
]);

// ---------------------------------------------------------------------------
// Members and roles (Phase 0)
// ---------------------------------------------------------------------------

export const members = pgTable(
  "members",
  {
    discordId: discordId("discord_id").primaryKey(),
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
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("members_display_name_lower_idx").on(sql`lower(${t.displayName})`),
    index("members_username_lower_idx").on(sql`lower(${t.username})`),
  ],
);

export const roleHistory = pgTable(
  "role_history",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    memberId: discordId("member_id")
      .notNull()
      .references(() => members.discordId, { onDelete: "cascade" }),
    role: appRoleEnum("role").notNull(),
    grantedAt: ts("granted_at"),
    removedAt: ts("removed_at"),
    source: roleChangeSourceEnum("source").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("role_history_member_idx").on(t.memberId, t.role)],
);

// ---------------------------------------------------------------------------
// Catalog (Phase 1)
// ---------------------------------------------------------------------------

export const classes = pgTable(
  "classes",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("classes_name_lower_uq").on(sql`lower(${t.name})`)],
);

export const races = pgTable(
  "races",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("races_name_lower_uq").on(sql`lower(${t.name})`)],
);

export const skills = pgTable(
  "skills",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    category: skillCategoryEnum("category").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("skills_name_lower_uq").on(sql`lower(${t.name})`)],
);

// ---------------------------------------------------------------------------
// Characters (Phase 1)
// ---------------------------------------------------------------------------

export const characters = pgTable(
  "characters",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    level: integer("level"),
    classId: integer("class_id").references(() => classes.id),
    raceId: integer("race_id").references(() => races.id),
    /** Current player, who earns this character's DKP. */
    memberId: discordId("member_id")
      .notNull()
      .references(() => members.discordId),
    /** Informational only: Discord ID or handle of whoever first owned the character. */
    originalOwner: text("original_owner"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("characters_name_lower_uq").on(sql`lower(${t.name})`),
    index("characters_member_idx").on(t.memberId),
    check("characters_level_range", sql`${t.level} is null or (${t.level} between 1 and 100)`),
  ],
);

export const characterSkills = pgTable(
  "character_skills",
  {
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
    check("character_skills_value_range", sql`${t.value} between 0 and 1000`),
  ],
);

// ---------------------------------------------------------------------------
// Audit (Phase 0)
// ---------------------------------------------------------------------------

export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    /** Discord ID of the person who acted; null for the system. */
    actorId: discordId("actor_id"),
    actorName: text("actor_name").notNull(),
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
    index("audit_log_created_idx").on(t.createdAt),
    index("audit_log_unposted_idx").on(t.id).where(sql`${t.postedAt} is null`),
    index("audit_log_entity_idx").on(t.entityType, t.entityId),
  ],
);

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** Guild settings edited in the web app. Included in backups. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: discordId("updated_by"),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// Backups (Phase 0). These three tables are left out of every dump, so a
// restore never rewinds the backup list, running jobs, or Drive credentials.
// They use text columns rather than enums so a restore (which drops and
// recreates every type in the dump) never touches anything they depend on.
// ---------------------------------------------------------------------------

export type BackupKind = "scheduled" | "manual" | "pre_restore" | "uploaded";
export type JobType = "backup" | "restore";
export type JobStatus = "queued" | "running" | "done" | "failed";

export const BACKUP_EXCLUDED_TABLES = ["backups", "backup_jobs", "backup_state"] as const;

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
    batchId: uuid("batch_id").notNull(),
    rowNumber: integer("row_number").notNull(),
    raw: jsonb("raw").notNull(),
    discordHandle: text("discord_handle"),
    characterName: text("character_name"),
    className: text("class_name"),
    originalOwner: text("original_owner"),
    submittedAt: ts("submitted_at"),
    status: importRowStatusEnum("status").notNull().default("pending"),
    matchedMemberId: discordId("matched_member_id").references(() => members.discordId),
    characterId: integer("character_id").references(() => characters.id, { onDelete: "set null" }),
    note: text("note"),
    createdAt: createdAt(),
    resolvedBy: discordId("resolved_by"),
    resolvedAt: ts("resolved_at"),
  },
  (t) => [index("import_rows_batch_idx").on(t.batchId, t.status)],
);

// ---------------------------------------------------------------------------
// Later phases (schema only for now)
// ---------------------------------------------------------------------------

export const eventCategories = pgTable("event_categories", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  createdAt: createdAt(),
});

export const mobs = pgTable("mobs", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  respawnMinutes: integer("respawn_minutes").notNull(),
  varianceMinutes: integer("variance_minutes").notNull().default(0),
  lastDeathAt: ts("last_death_at"),
  lastDeathBy: discordId("last_death_by"),
  isUp: boolean("is_up").notNull().default(false),
  alertSentFor: ts("alert_sent_for"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const eventTemplates = pgTable("event_templates", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  categoryId: integer("category_id").references(() => eventCategories.id),
  mobId: integer("mob_id").references(() => mobs.id),
  payoutMode: payoutModeEnum("payout_mode").notNull(),
  flatAmount: integer("flat_amount"),
  killAmount: integer("kill_amount"),
  noKillAmount: integer("no_kill_amount"),
  onTimeAmount: integer("on_time_amount"),
  hourlyAmount: integer("hourly_amount"),
  perHourRate: integer("per_hour_rate"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const eventSeries = pgTable("event_series", {
  id: serial("id").primaryKey(),
  templateId: integer("template_id")
    .notNull()
    .references(() => eventTemplates.id),
  title: text("title"),
  weekday: integer("weekday").notNull(),
  startTime: varchar("start_time", { length: 5 }).notNull(),
  voiceChannelId: discordId("voice_channel_id"),
  active: boolean("active").notNull().default(true),
  createdBy: discordId("created_by"),
  createdAt: createdAt(),
});

export const events = pgTable("events", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  templateId: integer("template_id").references(() => eventTemplates.id),
  seriesId: integer("series_id").references(() => eventSeries.id),
  /** Payout rule copied at creation (from the template, or set for an ad hoc event). */
  payoutMode: payoutModeEnum("payout_mode").notNull(),
  payoutRule: jsonb("payout_rule").notNull(),
  startAt: ts("start_at").notNull(),
  endedAt: ts("ended_at"),
  channelId: discordId("channel_id"),
  voiceChannelId: discordId("voice_channel_id"),
  status: eventStatusEnum("status").notNull().default("scheduled"),
  outcome: eventOutcomeEnum("outcome"),
  lastActivityAt: ts("last_activity_at"),
  createdBy: discordId("created_by"),
  createdAt: createdAt(),
});

export const attendance = pgTable(
  "attendance",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    eventId: integer("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    memberId: discordId("member_id")
      .notNull()
      .references(() => members.discordId),
    source: attendanceSourceEnum("source").notNull(),
    joinedAt: ts("joined_at").notNull(),
    leftAt: ts("left_at"),
    addedBy: discordId("added_by"),
  },
  (t) => [index("attendance_event_idx").on(t.eventId, t.memberId)],
);

export const trackingSessions = pgTable("tracking_sessions", {
  id: serial("id").primaryKey(),
  memberId: discordId("member_id")
    .notNull()
    .references(() => members.discordId),
  mobId: integer("mob_id")
    .notNull()
    .references(() => mobs.id),
  templateId: integer("template_id").references(() => eventTemplates.id),
  signedInAt: ts("signed_in_at").notNull(),
  signedOutAt: ts("signed_out_at"),
  closedReason: text("closed_reason"),
  dkpPaid: integer("dkp_paid"),
});

export const items = pgTable("items", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  wikiUrl: text("wiki_url").unique(),
  imageUrl: text("image_url"),
  slot: text("slot"),
  stats: jsonb("stats"),
  usableClasses: text("usable_classes").array(),
  dropSources: text("drop_sources").array(),
  createdAt: createdAt(),
});

export const itemAwards = pgTable("item_awards", {
  id: serial("id").primaryKey(),
  itemId: integer("item_id")
    .notNull()
    .references(() => items.id),
  memberId: discordId("member_id")
    .notNull()
    .references(() => members.discordId),
  characterId: integer("character_id").references(() => characters.id),
  bid: integer("bid").notNull(),
  eventId: integer("event_id").references(() => events.id),
  enteredBy: discordId("entered_by"),
  officerOverride: boolean("officer_override").notNull().default(false),
  createdAt: createdAt(),
});

/** Append-only. Nothing updates or deletes a row; a reversal is a new row pointing at the original. */
export const dkpLedger = pgTable(
  "dkp_ledger",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    memberId: discordId("member_id")
      .notNull()
      .references(() => members.discordId),
    amount: integer("amount").notNull(),
    reason: ledgerReasonEnum("reason").notNull(),
    eventId: integer("event_id").references(() => events.id),
    trackingSessionId: integer("tracking_session_id").references(() => trackingSessions.id),
    itemAwardId: integer("item_award_id").references(() => itemAwards.id),
    reversesId: bigint("reverses_id", { mode: "number" }).references((): AnyPgColumn => dkpLedger.id),
    note: text("note"),
    createdBy: discordId("created_by"),
    approvedBy: discordId("approved_by"),
    createdAt: createdAt(),
  },
  (t) => [index("dkp_ledger_member_idx").on(t.memberId, t.createdAt)],
);
