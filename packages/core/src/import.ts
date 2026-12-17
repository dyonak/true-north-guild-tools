import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { characters, importRows, members, type Tx } from "@tn/db";
import { recordAudit, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";
import { cleanOriginalOwner, normalizeCharacterName, resolveCatalog } from "./roster";

/** Minimal RFC 4180 CSV parser (quoted fields, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

export interface ColumnMap {
  handle: number;
  character: number;
  className: number | null;
  originalOwner: number | null;
  timestamp: number | null;
}

/** Guesses which column holds what, from the sheet's header row. */
export function detectColumns(header: string[]): Partial<ColumnMap> {
  const h = header.map((x) => x.toLowerCase());
  const find = (...tests: ((s: string) => boolean)[]) => {
    for (const test of tests) {
      const i = h.findIndex(test);
      if (i >= 0) return i;
    }
    return undefined;
  };
  return {
    timestamp: find((s) => s.includes("timestamp"), (s) => s === "date") ?? null,
    originalOwner: find((s) => s.includes("original") || s.includes("owner")) ?? null,
    handle: find((s) => s.includes("discord") && !s.includes("owner") && !s.includes("original")),
    character: find((s) => s.includes("character") || s.includes("toon"), (s) => s.includes("first name"), (s) => s.includes("name") && !s.includes("discord")),
    className: find((s) => s === "class" || (s.includes("class") && !s.includes("sub"))) ?? null,
  };
}

/** Lowercases and strips "@", spaces, and old "#1234" discriminators from a Discord handle. */
export function normalizeHandle(raw: string | null | undefined): string {
  return (raw ?? "")
    .trim()
    .replace(/^@/, "")
    .replace(/#\d{4}$/, "")
    .trim()
    .toLowerCase();
}

function parseTimestamp(raw: string | undefined): Date | null {
  if (!raw?.trim()) return null;
  const d = new Date(raw.trim());
  return Number.isNaN(d.getTime()) ? null : d;
}

function requireOfficer(actor: Actor) {
  if (!actor.access?.isOfficer) throw new PermissionError("Only officers can run the roster import.");
}

/**
 * Stages a sign-up sheet export for review. Each row is matched to a member by
 * Discord handle (username or display name). Nothing is written to the roster
 * until applyImport runs.
 */
export async function stageImport(db: Tx, actor: Actor, csv: string, mapping?: Partial<ColumnMap>) {
  requireOfficer(actor);
  const rows = parseCsv(csv);
  if (rows.length < 2) throw new UserError("The file has no data rows.");
  const header = rows[0]!;
  const cols = { ...detectColumns(header), ...mapping } as Partial<ColumnMap>;
  if (cols.handle === undefined || cols.character === undefined) {
    throw new UserError(
      `Couldn't find the Discord handle and character name columns. Headers found: ${header.join(", ")}`,
    );
  }

  const allMembers = await db
    .select({ discordId: members.discordId, username: members.username, displayName: members.displayName })
    .from(members);
  const byUsername = new Map(allMembers.map((m) => [m.username.toLowerCase(), m]));
  const byDisplay = new Map<string, (typeof allMembers)[number][]>();
  for (const m of allMembers) {
    const key = m.displayName.toLowerCase();
    byDisplay.set(key, [...(byDisplay.get(key) ?? []), m]);
  }
  const existingNames = new Set(
    (await db.select({ name: characters.name }).from(characters)).map((c) => c.name.toLowerCase()),
  );

  const batchId = randomUUID();
  const seenInFile = new Set<string>();
  const values: (typeof importRows.$inferInsert)[] = [];
  rows.slice(1).forEach((r, idx) => {
    const cell = (i: number | null | undefined) => (i === null || i === undefined ? "" : (r[i] ?? "").trim());
    const handle = cell(cols.handle);
    const characterName = cell(cols.character);
    const raw = Object.fromEntries(header.map((name, i) => [name || `column ${i + 1}`, r[i] ?? ""]));
    const key = normalizeHandle(handle);
    const displayMatches = byDisplay.get(key) ?? [];
    const match = byUsername.get(key) ?? (displayMatches.length === 1 ? displayMatches[0] : undefined);

    let status: "pending" | "unmatched" | "skipped" = match ? "pending" : "unmatched";
    let note: string | null = match ? null : displayMatches.length > 1 ? "Handle matches more than one member" : "No Discord member with this handle";
    if (!characterName) {
      status = "skipped";
      note = "No character name";
    } else if (existingNames.has(characterName.toLowerCase())) {
      status = "skipped";
      note = "Already on the roster";
    } else if (seenInFile.has(characterName.toLowerCase())) {
      status = "skipped";
      note = "Duplicate of an earlier row";
    }
    if (characterName) seenInFile.add(characterName.toLowerCase());

    values.push({
      batchId,
      rowNumber: idx + 2,
      raw,
      discordHandle: handle || null,
      characterName: characterName || null,
      className: cell(cols.className) || null,
      originalOwner: cell(cols.originalOwner) || null,
      submittedAt: parseTimestamp(cell(cols.timestamp)),
      status,
      note,
      matchedMemberId: match?.discordId ?? null,
    });
  });

  await db.transaction(async (tx) => {
    for (let i = 0; i < values.length; i += 200) await tx.insert(importRows).values(values.slice(i, i + 200));
    await recordAudit(tx, actor, {
      type: "roster",
      action: "import.staged",
      summary: `${actor.name} uploaded a roster sheet with ${values.length} rows for review`,
      entityType: "import",
      entityId: batchId,
    });
  });
  return { batchId, columns: cols, header, total: values.length };
}

export async function listImportRows(db: Tx, batchId: string) {
  return db
    .select({
      row: importRows,
      memberName: members.displayName,
    })
    .from(importRows)
    .leftJoin(members, eq(members.discordId, importRows.matchedMemberId))
    .where(eq(importRows.batchId, batchId))
    .orderBy(asc(importRows.rowNumber));
}

export async function listImportBatches(db: Tx) {
  return db
    .select({
      batchId: importRows.batchId,
      createdAt: sql<Date>`min(${importRows.createdAt})`,
      total: sql<number>`count(*)::int`,
      pending: sql<number>`count(*) filter (where ${importRows.status} = 'pending')::int`,
      unmatched: sql<number>`count(*) filter (where ${importRows.status} = 'unmatched')::int`,
      imported: sql<number>`count(*) filter (where ${importRows.status} = 'imported')::int`,
      skipped: sql<number>`count(*) filter (where ${importRows.status} = 'skipped')::int`,
    })
    .from(importRows)
    .groupBy(importRows.batchId)
    .orderBy(sql`min(${importRows.createdAt}) desc`);
}

/** Officer review: assign a member to a row, or skip it. */
export async function resolveImportRow(
  db: Tx,
  actor: Actor,
  rowId: number,
  action: { memberId: string } | { skip: true } | { reset: true },
) {
  requireOfficer(actor);
  const [row] = await db.select().from(importRows).where(eq(importRows.id, rowId));
  if (!row) throw new UserError("Row not found.");
  if (row.status === "imported") throw new UserError("That row is already imported.");
  const now = new Date();
  const rowLabel = `row ${row.rowNumber}${row.characterName ? ` (${row.characterName})` : ""}`;
  let summary: string;
  if ("memberId" in action) {
    const [m] = await db.select().from(members).where(eq(members.discordId, action.memberId));
    if (!m) throw new UserError("Member not found.");
    await db
      .update(importRows)
      .set({ matchedMemberId: m.discordId, status: "pending", note: "Matched by officer", resolvedBy: actor.discordId, resolvedAt: now })
      .where(eq(importRows.id, rowId));
    summary = `${actor.name} matched roster sheet ${rowLabel} to ${m.displayName}`;
  } else if ("skip" in action) {
    await db
      .update(importRows)
      .set({ status: "skipped", note: "Skipped by officer", resolvedBy: actor.discordId, resolvedAt: now })
      .where(eq(importRows.id, rowId));
    summary = `${actor.name} skipped roster sheet ${rowLabel}`;
  } else {
    await db
      .update(importRows)
      .set({ status: row.matchedMemberId ? "pending" : "unmatched", note: null, resolvedBy: actor.discordId, resolvedAt: now })
      .where(eq(importRows.id, rowId));
    summary = `${actor.name} reset roster sheet ${rowLabel}`;
  }
  await recordAudit(db, actor, {
    type: "roster",
    action: "import.row_resolved",
    summary,
    entityType: "import_row",
    entityId: rowId,
    before: { status: row.status, matchedMemberId: row.matchedMemberId },
  });
}

/**
 * Creates characters for every matched row. The original owner is kept only
 * when it differs from the submitter. The submission date becomes the
 * member's earliest known guild date when it is older than what we have.
 */
export async function applyImport(db: Tx, actor: Actor, batchId: string) {
  requireOfficer(actor);
  const rows = await db
    .select()
    .from(importRows)
    .where(and(eq(importRows.batchId, batchId), eq(importRows.status, "pending")))
    .orderBy(asc(importRows.rowNumber));
  let imported = 0;
  const problems: { row: number; message: string }[] = [];

  for (const row of rows) {
    try {
      await db.transaction(async (tx) => {
        const name = normalizeCharacterName(row.characterName ?? "");
        let classId: number | null = null;
        let note: string | null = null;
        if (row.className) {
          try {
            classId = (await resolveCatalog(tx, "class", row.className)).id;
          } catch {
            note = `Unknown class "${row.className}" left blank`;
          }
        }
        const owner = cleanOriginalOwner(row.originalOwner);
        const originalOwner = owner && normalizeHandle(owner) !== normalizeHandle(row.discordHandle) ? owner : null;
        const [character] = await tx
          .insert(characters)
          .values({ name, classId, memberId: row.matchedMemberId!, originalOwner })
          .returning();
        if (row.submittedAt) {
          await tx
            .update(members)
            .set({ guildJoinedAt: row.submittedAt })
            .where(
              and(
                eq(members.discordId, row.matchedMemberId!),
                or(isNull(members.guildJoinedAt), gt(members.guildJoinedAt, row.submittedAt)),
              ),
            );
        }
        await tx
          .update(importRows)
          .set({ status: "imported", characterId: character!.id, note, resolvedBy: actor.discordId, resolvedAt: new Date() })
          .where(eq(importRows.id, row.id));
      });
      imported++;
    } catch (err) {
      const message = err instanceof UserError ? err.message : (err as { code?: string }).code === "23505" ? "Already on the roster" : String(err);
      problems.push({ row: row.rowNumber, message });
      await db.update(importRows).set({ status: "skipped", note: message }).where(eq(importRows.id, row.id));
    }
  }

  await recordAudit(db, actor, {
    type: "roster",
    action: "import.applied",
    summary: `${actor.name} imported ${imported} characters from the roster sheet${problems.length ? ` (${problems.length} skipped)` : ""}`,
    entityType: "import",
    entityId: batchId,
    after: { imported, problems },
  });
  return { imported, problems };
}
