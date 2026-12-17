import { AUDIT_TYPES, auditLog, type Tx } from "@tn/db";
import type { Access } from "./access";

export type AuditSource = "discord" | "web" | "system";

/** Who is doing something, and from where. */
export interface Actor {
  discordId: string | null;
  name: string;
  source: AuditSource;
  access: Access | null;
}

export const SYSTEM_ACTOR: Actor = { discordId: null, name: "System", source: "system", access: null };

/**
 * Category of change. Every user action writes an audit entry with one of
 * these; add a category to AUDIT_TYPES in the schema when a new feature needs one.
 */
export type AuditType = (typeof AUDIT_TYPES)[number];
export { AUDIT_TYPES };

export interface AuditInput {
  type: AuditType;
  action: string;
  summary: string;
  entityType?: string;
  entityId?: string | number;
  before?: unknown;
  after?: unknown;
  /**
   * Only for platform code running outside withGuild() (backups). Inside
   * withGuild() the row goes to the transaction's guild.
   */
  guildId?: number;
}

/**
 * Records an action. The bot posts every row to the Discord audit channel, so
 * web and Discord actions end up in one feed.
 */
export async function recordAudit(db: Tx, actor: Actor, input: AuditInput) {
  await db.insert(auditLog).values({
    ...(input.guildId ? { guildId: input.guildId } : {}),
    actorId: actor.discordId,
    actorName: actor.name,
    source: actor.source,
    type: input.type,
    action: input.action,
    summary: input.summary,
    entityType: input.entityType,
    entityId: input.entityId === undefined ? undefined : String(input.entityId),
    before: input.before === undefined ? undefined : (input.before as object),
    after: input.after === undefined ? undefined : (input.after as object),
  });
}

/** Keeps only the fields that changed, for compact before/after records. */
export function diffFields<T extends Record<string, unknown>>(before: T, after: Partial<T>) {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const key of Object.keys(after)) {
    const nv = after[key];
    const ov = before[key];
    const same = nv instanceof Date && ov instanceof Date ? nv.getTime() === ov.getTime() : nv === ov;
    if (!same && nv !== undefined) {
      b[key] = ov ?? null;
      a[key] = nv ?? null;
    }
  }
  return { before: b, after: a, changed: Object.keys(a).length > 0 };
}
