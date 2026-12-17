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
  if (!res.ok) throw new UserError(`The wiki answered ${res.status} ${res.statusText}.`.trim());
  return res.text();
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
