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

export const configSchema = z.object({
  timezone: z.string().default("America/Chicago"),
  database: z
    .object({ url: z.string().optional() })
    .prefault({}),
  discord: z.object({
    token: z.string().min(1),
    clientId: z.string().min(1),
    clientSecret: z.string().min(1),
    guildId: snowflake,
    roles: z
      .object({
        applicant: roleRef.default("Applicant"),
        member: roleRef.default("Member"),
        recruiter: roleRef.default("Recruiter"),
        officer: roleRef.default("Officer"),
      })
      .prefault({}),
    guildLeaders: z.array(snowflake).default([]),
    guildAdmins: z.array(snowflake).default([]),
    channels: z
      .object({
        audit: optionalSnowflake,
        timers: optionalSnowflake,
        batphone: optionalSnowflake,
        raidVoice: optionalSnowflake,
        eventCategory: optionalSnowflake,
        archiveCategory: optionalSnowflake,
      })
      .prefault({}),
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
