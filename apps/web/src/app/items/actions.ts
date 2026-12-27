"use server";

import {
  applyItemRescan,
  chooseItemIcon,
  deleteItem,
  fetchBucketRows,
  fetchIconFrom,
  fetchWikiItem,
  getItem,
  ICON_SOURCE_LABEL,
  iconIdFromRow,
  iconNameQuery,
  itemRescanUrl,
  itemSiteLinks,
  saveRescannedIcons,
  UserError,
  wikiKind,
  type IconSource,
  type RescannedIcon,
} from "@tn/core";
import { runAction } from "@/lib/action";
import { scoped } from "@/lib/site";
import { requireOfficer } from "@/lib/viewer";

/** How long a Rescan waits for the icon lookups before finishing without them. */
const ICON_BUDGET_MS = 20_000;

export type RescanResult = { error: string } | { ok: string; choices: { source: IconSource; label: string; iconId: string }[]; iconId: string | null };

/**
 * The icons each wiki has for an item right now, pictures included. The page
 * just read gives monstersandmemories.wiki's when that's where it came from;
 * otherwise that wiki's page is read too. Miraheze's comes from its item
 * database. A wiki that can't be read or has no icon is simply left out.
 */
async function freshIcons(item: { name: string; wikiUrl: string | null }, rescanUrl: string, pageIconId: string | null | undefined): Promise<RescannedIcon[]> {
  const ids: { source: IconSource; iconId: string }[] = [];
  let mm = wikiKind(rescanUrl) === "mmwiki" ? (pageIconId ?? null) : null;
  if (wikiKind(rescanUrl) !== "mmwiki") {
    const url = itemSiteLinks(item).find((l) => wikiKind(l.url) === "mmwiki")?.url;
    const page = url ? await fetchWikiItem(url).catch(() => null) : null;
    if (page?.isItem && (page.name ?? "").trim().toLowerCase() === item.name.trim().toLowerCase()) mm = page.info.iconId ?? null;
  }
  if (mm) ids.push({ source: "mmwiki", iconId: mm });
  const rows = await fetchBucketRows(iconNameQuery(item.name)).catch(() => []);
  const row = rows.find((r) => String(r.page_name ?? "").trim().toLowerCase() === item.name.trim().toLowerCase());
  const mh = row ? iconIdFromRow(row) : null;
  if (mh) ids.push({ source: "miraheze", iconId: mh });
  const out: RescannedIcon[] = [];
  for (const c of ids) {
    const file = await fetchIconFrom(c.source, c.iconId).catch(() => null);
    if (file) out.push({ ...c, file });
  }
  return out;
}

/**
 * Rescan (Guild Leaders and Guild Admins): read the item's wiki page again
 * (stats, game link ID, droppers) after a game update, and fetch its icon
 * afresh from both wikis. When the two have different icons, the result lists
 * them so the person can pick.
 */
export async function rescanItemAction(itemId: number): Promise<RescanResult> {
  let choices: { source: IconSource; label: string; iconId: string }[] = [];
  let iconId: string | null = null;
  const state = await runAction(async () => {
    const v = await requireOfficer();
    if (!v.access.canManageSystem) throw new UserError("Only Guild Leaders and Guild Admins can rescan.");
    const item = await scoped((db) => getItem(db, Number(itemId)));
    if (!item) throw new UserError("That item isn't on the item list.");
    const url = itemRescanUrl(item);
    let page;
    try {
      page = await fetchWikiItem(url);
    } catch (err) {
      if (err instanceof UserError) throw err;
      const e = err as Error;
      throw new UserError(e?.name === "TimeoutError" || e?.name === "AbortError" ? "The wiki took too long to answer." : "Couldn't reach the wiki.");
    }
    const r = await scoped((db) => applyItemRescan(db, v.actor, item.id, page));
    // The icons are extra: if the wikis are slow, the Rescan still finishes without them.
    let slow = false;
    const found = await Promise.race([
      freshIcons(item, url, page.info.iconId),
      new Promise<RescannedIcon[]>((resolve) =>
        setTimeout(() => {
          slow = true;
          resolve([]);
        }, ICON_BUDGET_MS),
      ),
    ]);
    const icons = await scoped((db) => saveRescannedIcons(db, v.actor, item.id, found));
    iconId = icons.iconId;
    choices = icons.choices.map((c) => ({ ...c, label: ICON_SOURCE_LABEL[c.source] }));
    const iconNote = slow ? "The icon took too long to fetch: run Rescan again for it." : !found.length ? "No icon found on either wiki." : choices.length ? "Both wikis have an icon: pick one below." : `Icon fetched from the ${ICON_SOURCE_LABEL[found[0]!.source]}.`;
    return `Rescanned ${item.name}: ${r.stats} stat${r.stats === 1 ? "" : "s"}, ${r.droppers} dropper${r.droppers === 1 ? "" : "s"}${r.mobsAdded ? ` (${r.mobsAdded} new general mob${r.mobsAdded === 1 ? "" : "s"})` : ""}. ${iconNote}`;
  }, ["/"]);
  return state.error ? { error: state.error } : { ok: state.ok ?? "Rescanned.", choices, iconId };
}

/** After a Rescan found a different icon on each wiki: use this one. */
export async function chooseItemIconAction(itemId: number, iconId: string): Promise<{ error: string } | { ok: string }> {
  const state = await runAction(async () => {
    const v = await requireOfficer();
    await scoped((db) => chooseItemIcon(db, v.actor, Number(itemId), String(iconId)));
    return "Icon saved.";
  }, ["/"]);
  return state.error ? { error: state.error } : { ok: state.ok ?? "Icon saved." };
}

/** Delete (Guild Leaders and Guild Admins): take the item off the item list. */
export async function deleteItemAction(itemId: number): Promise<{ error: string } | { ok: string }> {
  const state = await runAction(async () => {
    const v = await requireOfficer();
    const r = await scoped((db) => deleteItem(db, v.actor, Number(itemId)));
    return `Deleted ${r.item.name}.`;
  }, ["/"]);
  return state.error ? { error: state.error } : { ok: state.ok ?? "Deleted." };
}
