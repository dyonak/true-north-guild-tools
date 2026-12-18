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
  const kind = wikiKind(wikiUrl);
  if (kind === "mmwiki") {
    return parseMmWikiLoot(await get(wikiUrl));
  }
  if (kind === "miraheze") {
    const title = mirahezeTitle(wikiUrl);
    if (!title) throw new UserError("That Miraheze link doesn't name a wiki page.");
    const api = `https://${WIKI_HOSTS.miraheze}/w/api.php?action=parse&format=json&formatversion=2&prop=text&redirects=1&page=${encodeURIComponent(title)}`;
    const body = JSON.parse(await get(api)) as { parse?: { text?: string }; error?: { info?: string } };
    if (body.error || !body.parse?.text) throw new UserError(`The wiki couldn't find that page${body.error?.info ? `: ${body.error.info}` : "."}`);
    return parseMirahezeLoot(body.parse.text);
  }
  throw new UserError(`Loot can only be read from ${WIKI_HOSTS.mmwiki} or ${WIKI_HOSTS.miraheze}.`);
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
  return info;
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
  if (kind === "miraheze") {
    const title = mirahezeTitle(wikiUrl);
    if (!title) throw new UserError("That Miraheze link doesn't name a wiki page.");
    const api = `https://${WIKI_HOSTS.miraheze}/w/api.php?action=parse&format=json&formatversion=2&prop=text&redirects=1&page=${encodeURIComponent(title)}`;
    const body = JSON.parse(await get(api)) as { parse?: { text?: string }; error?: { info?: string } };
    if (body.error || !body.parse?.text) throw new UserError(`The wiki couldn't find that page${body.error?.info ? `: ${body.error.info}` : "."}`);
    return parseMirahezeItem(body.parse.text);
  }
  throw new UserError(`Item stats can only be read from ${WIKI_HOSTS.mmwiki} or ${WIKI_HOSTS.miraheze}.`);
}

/** The item's name from its page: the first heading, else the page title without the site name. */
export function pageItemName(html: string): string | null {
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1];
  const raw = h1 ?? /<title>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.split(/\s[|–-]\s/)[0];
  const name = raw ? decodeEntities(raw.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim() : "";
  return name || null;
}

/** Reads an item page for its name and stats (used when someone pastes an item link). */
export async function fetchWikiItem(wikiUrl: string): Promise<{ name: string | null; info: ItemInfo }> {
  const kind = wikiKind(wikiUrl);
  if (kind === "mmwiki") {
    const html = await get(wikiUrl);
    return { name: pageItemName(html), info: parseMmWikiItem(html) };
  }
  if (kind === "miraheze") {
    const title = mirahezeTitle(wikiUrl);
    if (!title) throw new UserError("That Miraheze link doesn't name a wiki page.");
    const api = `https://${WIKI_HOSTS.miraheze}/w/api.php?action=parse&format=json&formatversion=2&prop=text&redirects=1&page=${encodeURIComponent(title)}`;
    const body = JSON.parse(await get(api)) as { parse?: { title?: string; text?: string }; error?: { info?: string } };
    if (body.error || !body.parse?.text) throw new UserError(`The wiki couldn't find that page${body.error?.info ? `: ${body.error.info}` : "."}`);
    return { name: body.parse.title ?? title.replace(/_/g, " "), info: parseMirahezeItem(body.parse.text) };
  }
  throw new UserError(`Item pages can only be read from ${WIKI_HOSTS.mmwiki} or ${WIKI_HOSTS.miraheze}.`);
}

