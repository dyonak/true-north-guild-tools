/**
 * Reads a mob's loot from its wiki page. Two wikis are supported:
 *  - monstersandmemories.wiki (pages like /npcs/lord-gaduuz, items at /items/<slug>)
 *  - monstersandmemories.miraheze.org (MediaWiki pages like /wiki/Lord_Ga'Duuz)
 * Parsing is kept separate from fetching so it can be tested without the network.
 */
import { UserError } from "./errors";

export interface LootItem {
  name: string;
  url: string;
  /** The wiki's heading for the list, e.g. "Notable Loot" or "Known Loot". */
  section: string;
}

export const WIKI_HOSTS = {
  mmwiki: "monstersandmemories.wiki",
  miraheze: "monstersandmemories.miraheze.org",
} as const;

export type WikiKind = keyof typeof WIKI_HOSTS;

export function wikiKind(url: string): WikiKind | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
  if (host === WIKI_HOSTS.mmwiki) return "mmwiki";
  if (host === WIKI_HOSTS.miraheze) return "miraheze";
  return null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function text(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Splits HTML at headings of the given levels into [heading text, body] pairs. */
function sections(html: string, levels: string): { heading: string; body: string }[] {
  const re = new RegExp(`<h[${levels}]\\b[^>]*>([\\s\\S]*?)</h[${levels}]>`, "gi");
  const out: { heading: string; body: string }[] = [];
  const marks = [...html.matchAll(re)];
  marks.forEach((m, i) => {
    const start = m.index! + m[0].length;
    const end = i + 1 < marks.length ? marks[i + 1]!.index! : html.length;
    out.push({ heading: text(m[1]!), body: html.slice(start, end) });
  });
  return out;
}

function collect(html: string, levels: string, linkRe: RegExp, toItem: (href: string, inner: string, tag: string) => { name: string; url: string } | null): LootItem[] {
  const seen = new Set<string>();
  const out: LootItem[] = [];
  for (const { heading, body } of sections(html, levels)) {
    if (!/loot|drops/i.test(heading)) continue;
    for (const m of body.matchAll(linkRe)) {
      const item = toItem(m[1]!, m[2]!, m[0]);
      if (!item || !item.name || seen.has(item.url)) continue;
      seen.add(item.url);
      out.push({ ...item, section: heading });
    }
  }
  return out;
}

const MMWIKI_NOT_ITEMS = new Set(["sets", "upgrades", "price-check"]);

/** Loot from a monstersandmemories.wiki NPC page (server-rendered HTML). */
export function parseMmWikiLoot(html: string): LootItem[] {
  return collect(html, "2", /<a\b[^>]*?href="\/items\/([^"#?\/]+)"[^>]*>([\s\S]*?)<\/a>/gi, (slug, inner) => {
    if (MMWIKI_NOT_ITEMS.has(slug)) return null;
    return { name: text(inner), url: `https://${WIKI_HOSTS.mmwiki}/items/${slug}` };
  });
}

/** Loot from a Miraheze (MediaWiki) mob page's parsed HTML. */
export function parseMirahezeLoot(html: string): LootItem[] {
  return collect(html, "23", /<a\b[^>]*?href="\/wiki\/([^"#?]+)"[^>]*>([\s\S]*?)<\/a>/gi, (path, inner, tag) => {
    const title = decodeURIComponent(decodeEntities(path));
    // Skip File:, Category: and other namespaces.
    if (/^[A-Za-z ]+:/.test(title)) return null;
    const t = /\btitle="([^"]*)"/.exec(tag);
    const name = text(inner) || (t ? decodeEntities(t[1]!) : title.replace(/_/g, " "));
    return { name, url: `https://${WIKI_HOSTS.miraheze}/wiki/${path}` };
  });
}

/** The Miraheze page title in a /wiki/<Title> or ?title=<Title> link. */
export function mirahezeTitle(url: string): string | null {
  const u = new URL(url);
  if (u.pathname.startsWith("/wiki/")) return decodeURIComponent(u.pathname.slice(6)) || null;
  return u.searchParams.get("title");
}

const USER_AGENT = "TrueNorthGuildTools/1.0 (guild loot lookup; +https://truenorth.page)";

async function get(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/json" }, signal: AbortSignal.timeout(15_000), redirect: "follow" });
  const body = await res.text();
  if (/<title>\s*Just a moment/i.test(body)) throw new UserError("The wiki stopped the request with a bot check. Try again later.");
  if (!res.ok) throw new UserError(`The wiki answered ${res.status} ${res.statusText}.`.trim());
  return body;
}

/**
 * Fetches a mob page and returns its loot. Throws a UserError (with a message
 * officers can act on) when the page can't be read.
 */
export async function fetchMobLoot(wikiUrl: string): Promise<LootItem[]> {
  return (await fetchMobPage(wikiUrl)).loot;
}

/** Fetches a mob page and returns its loot and the zone it spawns in. */
export async function fetchMobPage(wikiUrl: string): Promise<{ loot: LootItem[]; zone: WikiRef | null }> {
  const kind = wikiKind(wikiUrl);
  if (kind === "mmwiki") {
    const html = await get(wikiUrl);
    return { loot: parseMmWikiLoot(html), zone: parseMmWikiZone(html) };
  }
  if (kind === "miraheze") {
    const html = (await mirahezePage(wikiUrl)).text;
    return { loot: parseMirahezeLoot(html), zone: parseMirahezeZone(html) };
  }
  throw new UserError(`Loot can only be read from ${WIKI_HOSTS.mmwiki} or ${WIKI_HOSTS.miraheze}.`);
}

/** A Miraheze page's parsed HTML and title, through the MediaWiki API (the plain page is behind a bot check). */
async function mirahezePage(wikiUrl: string): Promise<{ title: string; text: string }> {
  const title = mirahezeTitle(wikiUrl);
  if (!title) throw new UserError("That Miraheze link doesn't name a wiki page.");
  const api = `https://${WIKI_HOSTS.miraheze}/w/api.php?action=parse&format=json&formatversion=2&prop=text&redirects=1&page=${encodeURIComponent(title)}`;
  const body = JSON.parse(await get(api)) as { parse?: { title?: string; text?: string }; error?: { info?: string } };
  if (body.error || !body.parse?.text) throw new UserError(`The wiki couldn't find that page${body.error?.info ? `: ${body.error.info}` : "."}`);
  return { title: body.parse.title ?? title.replace(/_/g, " "), text: body.parse.text };
}

// ---------------------------------------------------------------------------
// Zones and droppers
// ---------------------------------------------------------------------------

/** A named page on a wiki (a mob or a zone). */
export interface WikiRef {
  name: string;
  url: string;
}

/** A mob an item drops from, with the zone the wiki lists for it. */
export interface ItemDropper extends WikiRef {
  zone: WikiRef | null;
}

const A_TAG = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`\\b${name}="([^"]*)"`, "i").exec(attrs);
  return m ? decodeEntities(m[1]!) : null;
}

/** Links in some HTML whose href starts with the given path, as { name, url } on that wiki's host. */
function links(html: string, host: string, pathPrefix: string): (WikiRef & { title: string | null })[] {
  const out: (WikiRef & { title: string | null })[] = [];
  for (const m of html.matchAll(A_TAG)) {
    const href = attr(m[1]!, "href");
    if (!href || !href.startsWith(pathPrefix)) continue;
    const path = href.replace(/[#?].*$/, "");
    const rest = path.slice(pathPrefix.length);
    if (!rest || (pathPrefix !== "/wiki/" && rest.includes("/"))) continue;
    const title = attr(m[1]!, "title");
    const name = text(m[2]!) || (title ?? "");
    if (!name) continue;
    out.push({ name, url: `https://${host}${path}`, title });
  }
  return out;
}

/** The zone on a monstersandmemories.wiki NPC page: the "Zone" fact (a link titled "<zone> (zone)"), else the breadcrumb. */
export function parseMmWikiZone(html: string): WikiRef | null {
  const all = links(html, WIKI_HOSTS.mmwiki, "/zones/");
  const z = all.find((l) => l.title && /\(zone\)$/i.test(l.title)) ?? all[0];
  return z ? { name: z.name, url: z.url } : null;
}

/** The zone on a Miraheze mob page: the first link in the stat box's Zone row. */
export function parseMirahezeZone(html: string): WikiRef | null {
  const row = /class="mob-label"[^>]*>\s*Zones?\s*<\/td>\s*<td\b[^>]*>([\s\S]*?)<\/td>/i.exec(html);
  if (!row) return null;
  const z = links(row[1]!, WIKI_HOSTS.miraheze, "/wiki/").find((l) => !/^[A-Za-z ]+:/.test(decodeURIComponent(l.url.split("/wiki/")[1]!)));
  return z ? { name: z.name, url: z.url } : null;
}

/** The most droppers kept for one item; common drops (bone chips) list hundreds of mobs. */
export const MAX_DROPPERS = 25;

/**
 * Who drops an item on monstersandmemories.wiki: the "Dropped by" table, one
 * row per mob, with its zone in a second column when the wiki has one. Rows
 * come sorted by drop rate, so the cap keeps the likeliest droppers.
 */
export function parseMmWikiDrops(html: string): ItemDropper[] {
  const start = html.search(/<h[1-6]\b[^>]*>\s*Dropped by/i);
  if (start < 0) return [];
  const rest = html.slice(start);
  const end = rest.indexOf("</table>");
  const table = end > 0 ? rest.slice(0, end) : rest.slice(0, 20000);
  const out: ItemDropper[] = [];
  const seen = new Set<string>();
  for (const row of table.split(/<tr\b/i).slice(1)) {
    const mob = links(row, WIKI_HOSTS.mmwiki, "/npcs/")[0];
    if (!mob || seen.has(mob.url)) continue;
    seen.add(mob.url);
    const zone = links(row, WIKI_HOSTS.mmwiki, "/zones/")[0];
    out.push({ name: mob.name, url: mob.url, zone: zone ? { name: zone.name, url: zone.url } : null });
    if (out.length >= MAX_DROPPERS) break;
  }
  return out;
}

/**
 * Who drops an item on Miraheze: the "Drops From" section groups mobs under
 * collapsible zone headers (zone link in the toggle, mobs in a list).
 */
export function parseMirahezeDrops(html: string): ItemDropper[] {
  const start = html.search(/<h2\b[^>]*id="Drops_From"/i);
  if (start < 0) return [];
  const rest = html.slice(start + 4);
  const end = rest.search(/<h2\b/i);
  const body = end >= 0 ? rest.slice(0, end) : rest;
  const out: ItemDropper[] = [];
  const seen = new Set<string>();
  const isArticle = (l: WikiRef) => !/^[A-Za-z ]+:/.test(decodeURIComponent(l.url.split("/wiki/")[1]!));
  const groups = body.split(/<div\b[^>]*class="[^"]*\bitem-drops-wrapper\b/i);
  for (const g of groups) {
    const toggle = /class="[^"]*\bmw-collapsible-toggle\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(g);
    const zoneLink = toggle ? links(toggle[1]!, WIKI_HOSTS.miraheze, "/wiki/").find(isArticle) : undefined;
    const zone = zoneLink ? { name: zoneLink.name, url: zoneLink.url } : null;
    for (const li of g.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      const mob = links(li[1]!, WIKI_HOSTS.miraheze, "/wiki/").find(isArticle);
      if (!mob || seen.has(mob.url)) continue;
      seen.add(mob.url);
      out.push({ name: mob.name, url: mob.url, zone });
      if (out.length >= MAX_DROPPERS) return out;
    }
  }
  return out;
}

/** Miraheze pages can be anything: an item page has the item box. */
export function isMirahezeItemPage(html: string): boolean {
  return /class="[^"]*\bitem-box\b/i.test(html);
}

// ---------------------------------------------------------------------------
// Item pages
// ---------------------------------------------------------------------------

export interface ItemStat {
  label: string;
  value: string;
}

export interface ItemInfo {
  slot: string | null;
  flags: string[];
  stats: ItemStat[];
  usableClasses: string[];
  /** The in-game link ID, when the page gives one. */
  gameLinkId?: string | null;
  /** The wiki's name for the item's icon picture, when the source gives one. */
  iconId?: string | null;
}

/** Text pieces between tags, with React's <!-- --> separators removed and "Label:" joined to its value. */
function pieces(html: string): string[] {
  const raw = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, "")
    .split(/<[^>]*>/)
    .map((p) => decodeEntities(p).replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const p of raw) {
    const last = out[out.length - 1];
    if (last !== undefined && /:$/.test(last)) out[out.length - 1] = `${last} ${p}`;
    else out.push(p);
  }
  return out;
}

const LABEL = "[A-Za-z][A-Za-z0-9 .'/-]{0,24}?";
const PAIR_RE = new RegExp(`(${LABEL}):\\s*(.*?)(?=\\s+${LABEL}:|$)`, "g");
const FLAG_RE = /^(?:[A-Z]{3,}(?: [A-Z]{3,})*)$/;

/**
 * Splits one line of a stat card into stats. A line can hold several, as in
 * "STR: +15 STA: +3" or "Weapon DMG: 32 ATK Delay: 37"; text in brackets
 * (an effect's details) stays with its stat.
 */
export function splitStatLine(line: string): ItemStat[] {
  const held: string[] = [];
  // Miraheze sometimes runs the slot into the level: "Slot: SHOULDERSREQUIRED LEVEL: 49".
  const fixed = line.replace(/(\S)REQUIRED LEVEL:/g, "$1 REQUIRED LEVEL:");
  const masked = fixed.replace(/\([^)]*\)/g, (m) => `\u0000${held.push(m) - 1}\u0000`);
  const out: ItemStat[] = [];
  for (const m of masked.matchAll(PAIR_RE)) {
    const value = m[2]!.replace(/\u0000(\d+)\u0000/g, (_, i: string) => held[Number(i)]!).trim();
    const label = m[1]!.trim();
    if (value) out.push({ label: /^(required )?level$/i.test(label) ? "Required Level" : label, value });
  }
  return out;
}

function infoFrom(lines: string[], extraPairs: ItemStat[] = []): ItemInfo {
  const stats: ItemStat[] = [];
  const flags: string[] = [];
  const seen = new Set<string>();
  const add = (label: string, value: string) => {
    const key = label.toLowerCase();
    if (seen.has(key) || !value) return;
    seen.add(key);
    stats.push({ label, value });
  };
  for (const s of extraPairs) add(s.label, s.value);
  for (const line of lines) {
    if (FLAG_RE.test(line)) {
      if (!stats.length) flags.push(...line.split(" "));
      continue;
    }
    for (const s of splitStatLine(line)) add(s.label, s.value);
  }
  const find = (re: RegExp) => stats.find((s) => re.test(s.label))?.value ?? null;
  const cls = find(/^(class|classes)$/i);
  return {
    slot: find(/^slots?$/i),
    flags: [...new Set(flags)],
    stats,
    usableClasses: cls ? cls.split(/[\s,]+/).filter(Boolean) : [],
  };
}

/**
 * Stats from a monstersandmemories.wiki item page. The stat card is the
 * element labelled "<item> details"; each line in it reads "Label: value",
 * with flags such as MAGIC NODROP on their own line.
 */
export function parseMmWikiItem(html: string): ItemInfo {
  const start = html.search(/aria-label="[^"]*\bdetails"/i);
  if (start < 0) return { slot: null, flags: [], stats: [], usableClasses: [] };
  const rest = html.slice(start);
  const stop = rest.search(/aria-label="Close |Quick Facts|<h2\b/i);
  const card = rest.slice(rest.indexOf(">") + 1, stop > 0 ? stop : 8000);
  const info = infoFrom(pieces(card));
  // "Who can use it" in Quick Facts spells class names out in full.
  const who = /Who can use it\s*<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>/i.exec(html);
  if (who) {
    const names = text(who[1]!).split(/\s*,\s*/).filter(Boolean);
    if (names.length) info.usableClasses = names;
  }
  info.gameLinkId = mmWikiGameLinkId(html);
  info.iconId = mmWikiIconId(html);
  return info;
}

/**
 * The page's own item_link_id, from the data the page is built with (the
 * item's record starts {"id":"<slug>","item_name":...}; linked items come later).
 */
export function mmWikiGameLinkId(html: string): string | null {
  const start = html.search(/\\?"item\\?":\{\\?"id\\?":/);
  if (start < 0) return null;
  // The first item_link_id after that is the item's own (it may be empty).
  const m = /\\?"item_link_id\\?":\\?"([^"\\]*)\\?"/.exec(html.slice(start, start + 4000));
  const id = m?.[1] ?? "";
  return /^[0-9a-fA-F]{24}$/.test(id) ? id.toLowerCase() : null;
}

/** The page's own icon name (icon_id in the same record as item_link_id), e.g. Custom_1792168243338295. */
export function mmWikiIconId(html: string): string | null {
  const start = html.search(/\\?"item\\?":\{\\?"id\\?":/);
  if (start < 0) return null;
  // Stop at _fieldTimes, which repeats every field name with a date.
  const record = html.slice(start, start + 4000).split("_fieldTimes")[0]!;
  const id = /\\?"icon_id\\?":\\?"([^"\\]*)\\?"/.exec(record)?.[1] ?? "";
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/.test(id) ? id : null;
}

/**
 * Stats from a Miraheze item page's parsed HTML. The item box has one
 * "item-stat-row" per line; several stats on a line are split by wide spaces.
 * Pages without that box fall back to infobox rows (th/td).
 */
export function parseMirahezeItem(html: string): ItemInfo {
  const body = html.replace(/<!--[\s\S]*?-->/g, "");
  const rows = [...body.matchAll(/<div\b[^>]*class="[^"]*\bitem-stat-(?:row|bold)\b[^"]*"[^>]*>([\s\S]*?)<\/div>/gi)];
  if (rows.length) {
    const lines: string[] = [];
    for (const r of rows) {
      const raw = decodeEntities(r[1]!.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, ""));
      for (const seg of raw.split("\u2003")) {
        const line = seg.replace(/\s+/g, " ").trim();
        if (line) lines.push(line);
      }
    }
    return infoFrom(lines);
  }
  const pairs: ItemStat[] = [];
  for (const m of body.matchAll(/<tr\b[^>]*>\s*<th\b[^>]*>((?:(?!<\/?t[hdr]\b)[\s\S])*)<\/th>\s*<td\b[^>]*>((?:(?!<\/?t[hdr]\b)[\s\S])*)<\/td>\s*<\/tr>/gi)) {
    const label = text(m[1]!).replace(/:$/, "");
    const value = text(m[2]!);
    if (label && value && label.length <= 30) pairs.push({ label, value });
  }
  return infoFrom([], pairs);
}

/** Fetches an item page and reads its stats. Throws UserError when the page can't be read. */
export async function fetchItemInfo(wikiUrl: string): Promise<ItemInfo> {
  const kind = wikiKind(wikiUrl);
  if (kind === "mmwiki") return parseMmWikiItem(await get(wikiUrl));
  if (kind === "miraheze") return parseMirahezeItem((await mirahezePage(wikiUrl)).text);
  throw new UserError(`Item stats can only be read from ${WIKI_HOSTS.mmwiki} or ${WIKI_HOSTS.miraheze}.`);
}

/** The item's name from its page: the first heading, else the page title without the site name. */
export function pageItemName(html: string): string | null {
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1];
  const raw = h1 ?? /<title>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.split(/\s[|–-]\s/)[0];
  const name = raw ? decodeEntities(raw.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim() : "";
  return name || null;
}

/** What an item page says: its name, stats, and the mobs that drop it. isItem is false for a page that isn't an item. */
export interface WikiItemPage {
  name: string | null;
  info: ItemInfo;
  drops: ItemDropper[];
  isItem: boolean;
}

/** Reads an item page for its name, stats and droppers (used when someone pastes or posts an item link). */
export async function fetchWikiItem(wikiUrl: string): Promise<WikiItemPage> {
  const kind = wikiKind(wikiUrl);
  if (kind === "mmwiki") {
    const html = await get(wikiUrl);
    const isItem = /^\/items\/[^/]+\/?$/.test(new URL(wikiUrl).pathname);
    return { name: pageItemName(html), info: parseMmWikiItem(html), drops: parseMmWikiDrops(html), isItem };
  }
  if (kind === "miraheze") {
    const page = await mirahezePage(wikiUrl);
    return { name: page.title, info: parseMirahezeItem(page.text), drops: parseMirahezeDrops(page.text), isItem: isMirahezeItemPage(page.text) };
  }
  throw new UserError(`Item pages can only be read from ${WIKI_HOSTS.mmwiki} or ${WIKI_HOSTS.miraheze}.`);
}

/**
 * One page of rows from the Miraheze wiki's item database (its Bucket API, the
 * same call its ItemSearch page makes). maxlag asks the wiki to refuse when its
 * servers are behind, so we back off instead of adding load.
 */
export async function fetchBucketRows(query: string): Promise<Record<string, unknown>[]> {
  const api = `https://${WIKI_HOSTS.miraheze}/w/api.php?action=bucket&format=json&formatversion=2&maxlag=5&query=${encodeURIComponent(query)}`;
  const body = JSON.parse(await get(api)) as { bucket?: Record<string, unknown>[]; error?: string | { code?: string; info?: string } };
  if (body.error) {
    const e = typeof body.error === "string" ? { info: body.error } : body.error;
    if (e.code === "maxlag") throw new UserError("The wiki is busy right now.");
    throw new UserError(`The wiki refused the item query: ${e.info ?? e.code ?? "unknown error"}`);
  }
  return Array.isArray(body.bucket) ? body.bucket : [];
}
