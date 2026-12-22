import { and, eq, isNull } from "drizzle-orm";
import type { AppRole, GuildSettings } from "@tn/config";
import { APP_ROLES } from "@tn/config";
import { members, roleHistory, type Tx } from "@tn/db";
import { recordAudit, SYSTEM_ACTOR, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";
import { WELCOME_MAX_AGE_MS } from "./welcome";

export type RoleChangeSource = "login" | "live" | "daily_sync" | "import" | "officer";
export type RoleMap = Map<string, AppRole>;

/**
 * Maps Discord role IDs to app roles. Each configured role may be a role ID or
 * the role's exact name (the guild's roles use the names Applicant, Member,
 * Recruiter and Officer).
 */
export function resolveRoleMap(settings: Pick<GuildSettings, "roles">, guildRoles: { id: string; name: string }[]): RoleMap {
  const map: RoleMap = new Map();
  for (const appRole of APP_ROLES) {
    const ref = settings.roles[appRole];
    const match = guildRoles.find((r) => r.id === ref) ?? guildRoles.find((r) => r.name === ref);
    if (match) map.set(match.id, appRole);
  }
  return map;
}

export function missingRoles(map: RoleMap): AppRole[] {
  const found = new Set(map.values());
  return APP_ROLES.filter((r) => !found.has(r));
}

export interface MemberSnapshot {
  discordId: string;
  username: string;
  displayName: string;
  avatarUrl?: string | null;
  discordJoinedAt?: Date | null;
  roleIds: string[];
}

const ROLE_LABEL: Record<AppRole, string> = {
  applicant: "Applicant",
  member: "Member",
  recruiter: "Recruiter",
  officer: "Officer",
};

function sortRoles(roles: Iterable<AppRole>): AppRole[] {
  const set = new Set(roles);
  return APP_ROLES.filter((r) => set.has(r));
}

/**
 * Brings one member's record in line with Discord: profile, roles, role
 * history, and active/departed status. Used by web login, the bot's live
 * events, and the daily sync. Returns the member row, or null for someone
 * with no guild role who has never had a record.
 */
export async function syncMember(
  db: Tx,
  snapshot: MemberSnapshot,
  roleMap: RoleMap,
  source: RoleChangeSource,
  now = new Date(),
) {
  const newRoles = sortRoles(snapshot.roleIds.map((id) => roleMap.get(id)).filter((r): r is AppRole => !!r));

  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(members).where(eq(members.discordId, snapshot.discordId)).for("update");
    if (!existing && newRoles.length === 0) return null;

    const oldRoles = sortRoles(existing?.inServer ? existing.roles : []);
    const added = newRoles.filter((r) => !oldRoles.includes(r));
    const removed = oldRoles.filter((r) => !newRoles.includes(r));

    // A grant we witnessed (live event, or a change on a known member) is dated now.
    // Roles someone already held when we first saw them have an unknown start date.
    const witnessed = !!existing || source === "live";
    const grantDate = witnessed ? now : null;

    const active = newRoles.length > 0;
    const profile = {
      username: snapshot.username,
      displayName: snapshot.displayName,
      avatarUrl: snapshot.avatarUrl ?? null,
      discordJoinedAt: snapshot.discordJoinedAt ?? existing?.discordJoinedAt ?? null,
    };

    let guildJoinedAt = existing?.guildJoinedAt ?? null;
    if (grantDate && added.some((r) => r === "applicant" || r === "member")) {
      if (!guildJoinedAt || grantDate < guildJoinedAt) guildJoinedAt = grantDate;
    }

    // With no role change, keep the stored status, so an officer's "departed" mark sticks.
    const rolesUnchanged = !!existing && existing.inServer && added.length === 0 && removed.length === 0;
    const status = rolesUnchanged ? existing.status : active ? "active" : "departed";
    const statusChanged = (existing?.status ?? "active") !== status;

    // Someone we just saw become an Applicant gets the welcome DM (sent by the bot), once ever.
    // A newcomer first seen by a sync or login (the bot was restarting when the role
    // was given) counts too when they joined the server recently.
    const joined = snapshot.discordJoinedAt?.getTime();
    const recentNewcomer = !existing && joined !== undefined && now.getTime() - joined < WELCOME_MAX_AGE_MS;
    const welcome =
      (grantDate || recentNewcomer) && source !== "import" && added.includes("applicant") && !newRoles.includes("member") && !existing?.welcomeState
        ? { welcomeState: "pending", welcomeQueuedAt: now }
        : {};

    const values = {
      ...profile,
      ...welcome,
      roles: newRoles,
      status,
      inServer: true,
      guildJoinedAt,
      departedAt: status === "active" ? null : statusChanged ? now : (existing?.departedAt ?? now),
      rolesSyncedAt: now,
      updatedAt: now,
    } as const;

    let row;
    if (existing) {
      [row] = await tx.update(members).set(values).where(eq(members.discordId, snapshot.discordId)).returning();
    } else {
      [row] = await tx
        .insert(members)
        .values({ discordId: snapshot.discordId, ...values })
        .returning();
    }

    await writeRoleHistory(tx, snapshot.discordId, added, removed, grantDate, now, source);

    if (added.length || removed.length) {
      const parts = [...added.map((r) => `+${ROLE_LABEL[r]}`), ...removed.map((r) => `-${ROLE_LABEL[r]}`)];
      await recordAudit(tx, SYSTEM_ACTOR, {
        type: "roster",
        action: existing ? "member.roles_changed" : "member.discovered",
        summary: existing
          ? `${snapshot.displayName}: roles ${parts.join(", ")} (${source.replace("_", " ")})`
          : `${snapshot.displayName} added to the roster with ${newRoles.map((r) => ROLE_LABEL[r]).join(", ")}`,
        entityType: "member",
        entityId: snapshot.discordId,
        before: { roles: oldRoles },
        after: { roles: newRoles },
      });
    }
    if (existing && statusChanged) {
      await recordAudit(tx, SYSTEM_ACTOR, {
        type: "roster",
        action: status === "active" ? "member.reactivated" : "member.departed",
        summary: status === "active"
          ? `${snapshot.displayName} is active again`
          : `${snapshot.displayName} marked departed (no guild roles left)`,
        entityType: "member",
        entityId: snapshot.discordId,
        before: { status: existing.status },
        after: { status },
      });
    }
    return row!;
  });
}

async function writeRoleHistory(
  tx: Tx,
  memberId: string,
  added: AppRole[],
  removed: AppRole[],
  grantDate: Date | null,
  now: Date,
  source: RoleChangeSource,
) {
  for (const role of added) {
    await tx.insert(roleHistory).values({ memberId, role, grantedAt: grantDate, source });
  }
  for (const role of removed) {
    const closed = await tx
      .update(roleHistory)
      .set({ removedAt: now })
      .where(and(eq(roleHistory.memberId, memberId), eq(roleHistory.role, role), isNull(roleHistory.removedAt)))
      .returning({ id: roleHistory.id });
    if (closed.length === 0) {
      await tx.insert(roleHistory).values({ memberId, role, grantedAt: null, removedAt: now, source });
    }
  }
}

/** Someone left (or was removed from) the Discord server. Their record and history stay. */
export async function markLeftServer(db: Tx, discordId: string, now = new Date()) {
  await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(members).where(eq(members.discordId, discordId)).for("update");
    if (!existing || !existing.inServer) return;
    await tx
      .update(members)
      .set({ inServer: false, roles: [], status: "departed", departedAt: now, updatedAt: now })
      .where(eq(members.discordId, discordId));
    await writeRoleHistory(tx, discordId, [], existing.roles, null, now, "live");
    await recordAudit(tx, SYSTEM_ACTOR, {
      type: "roster",
      action: "member.left_server",
      summary: `${existing.displayName} left the Discord server and was marked departed`,
      entityType: "member",
      entityId: discordId,
      before: { status: existing.status, roles: existing.roles },
      after: { status: "departed", roles: [] },
    });
  });
}

/** Throttled by the caller; just stamps the time of the member's latest message. */
export async function touchLastMessage(db: Tx, discordId: string, at: Date) {
  await db.update(members).set({ lastMessageAt: at }).where(eq(members.discordId, discordId));
}

export interface MemberEdit {
  guildJoinedAt?: Date | null;
  notes?: string | null;
  status?: "active" | "departed";
}

/** Officer edits to a member record. */
export async function updateMemberRecord(db: Tx, actor: Actor, discordId: string, edit: MemberEdit) {
  if (!actor.access?.isOfficer) throw new PermissionError("Only officers can edit member records.");
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(members).where(eq(members.discordId, discordId)).for("update");
    if (!existing) throw new UserError("Member not found.");
    const set: Partial<typeof members.$inferInsert> = { updatedAt: new Date() };
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    if (edit.guildJoinedAt !== undefined && edit.guildJoinedAt?.getTime() !== existing.guildJoinedAt?.getTime()) {
      set.guildJoinedAt = edit.guildJoinedAt;
      before.guildJoinedAt = existing.guildJoinedAt;
      after.guildJoinedAt = edit.guildJoinedAt;
    }
    if (edit.notes !== undefined && (edit.notes || null) !== existing.notes) {
      set.notes = edit.notes || null;
      before.notes = existing.notes;
      after.notes = set.notes;
    }
    if (edit.status && edit.status !== existing.status) {
      set.status = edit.status;
      set.departedAt = edit.status === "departed" ? new Date() : null;
      before.status = existing.status;
      after.status = edit.status;
    }
    if (Object.keys(after).length === 0) return existing;
    const [row] = await tx.update(members).set(set).where(eq(members.discordId, discordId)).returning();
    await recordAudit(tx, actor, {
      type: "roster",
      action: "member.edited",
      summary: `${actor.name} edited ${existing.displayName}: ${Object.keys(after).join(", ")}`,
      entityType: "member",
      entityId: discordId,
      before,
      after,
    });
    return row!;
  });
}

/** Time in guild starts at the earliest Applicant or Member date, else the Discord join date. */
export function guildStartDate(m: { guildJoinedAt: Date | null; discordJoinedAt: Date | null }): Date | null {
  return m.guildJoinedAt ?? m.discordJoinedAt ?? null;
}
