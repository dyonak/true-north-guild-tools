/**
 * The small set of Markdown the DKP Guide's editable text uses: paragraphs,
 * ### headings, - and 1. lists, | tables |, **bold**, *italic*, `code` and
 * [links](url). Parsed to a tree the page renders, so the text can never put
 * raw HTML on the page.
 */
export type GuideInline =
  | { t: "text"; text: string }
  | { t: "code"; text: string }
  | { t: "strong"; children: GuideInline[] }
  | { t: "em"; children: GuideInline[] }
  | { t: "link"; href: string; children: GuideInline[] };

export type GuideNode =
  | { t: "p"; lines: GuideInline[][] }
  | { t: "h"; lines: GuideInline[][] }
  | { t: "ul"; items: GuideInline[][] }
  | { t: "ol"; items: GuideInline[][] }
  | { t: "table"; head: GuideInline[][] | null; rows: GuideInline[][][] };

/** Web addresses, pages on this site, and sections of the page; nothing else (no javascript:, no //host). */
export function safeGuideHref(href: string) {
  return /^https?:\/\/[^\s]+$/i.test(href) || /^\/(?![/\\])[^\s]*$/.test(href) || /^#[\w-]+$/.test(href);
}

const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|\*(?!\s)([^*]+?)\*|\[([^\]]+)\]\(([^()\s]+)\)/;

export function parseGuideInline(text: string): GuideInline[] {
  const out: GuideInline[] = [];
  const plain = (s: string) => {
    if (!s) return;
    const last = out.at(-1);
    if (last?.t === "text") last.text += s;
    else out.push({ t: "text", text: s });
  };
  let rest = text;
  for (let m = INLINE.exec(rest); m; m = INLINE.exec(rest)) {
    plain(rest.slice(0, m.index));
    if (m[1] !== undefined) out.push({ t: "code", text: m[1] });
    else if (m[2] !== undefined) out.push({ t: "strong", children: parseGuideInline(m[2]) });
    else if (m[3] !== undefined) out.push({ t: "em", children: parseGuideInline(m[3]) });
    else if (safeGuideHref(m[5]!)) out.push({ t: "link", href: m[5]!, children: parseGuideInline(m[4]!) });
    else plain(m[0]);
    rest = rest.slice(m.index + m[0].length);
  }
  plain(rest);
  return out;
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => parseGuideInline(c.trim()));

export function parseGuideText(text: string): GuideNode[] {
  const out: GuideNode[] = [];
  // Raw item text, so a wrapped line can join its item before parsing.
  let list = null as { t: "ul" | "ol"; items: string[] } | null;
  let para: string[] = [];
  let table: string[] = [];
  const endPara = () => {
    if (para.length) out.push({ t: "p", lines: para.map(parseGuideInline) });
    para = [];
  };
  const endList = () => {
    if (list) out.push({ t: list.t, items: list.items.map(parseGuideInline) });
    list = null;
  };
  const endTable = () => {
    if (table.length) {
      const hasHead = table.length > 1 && /^\|[\s:|-]+\|$/.test(table[1]!);
      out.push({ t: "table", head: hasHead ? cells(table[0]!) : null, rows: (hasHead ? table.slice(2) : table).map(cells) });
    }
    table = [];
  };
  let blank = false;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) {
      endPara();
      endTable();
      blank = true; // A list goes on if its next item follows.
      continue;
    }
    const item = /^(?:([-*•])|\d+[.)])\s+(.*)$/.exec(line);
    const head = /^#{1,6}\s+(.*)$/.exec(line);
    if (item) {
      const t = item[1] ? "ul" : "ol";
      endPara();
      endTable();
      if (list?.t !== t) endList();
      list ??= { t, items: [] };
      list.items.push(item[2]!);
    } else if (head) {
      endPara();
      endList();
      endTable();
      out.push({ t: "h", lines: [parseGuideInline(head[1]!)] });
    } else if (/^\|.+\|$/.test(line)) {
      endPara();
      endList();
      table.push(line);
    } else if (list && !blank) {
      list.items[list.items.length - 1] += ` ${line}`;
    } else {
      endList();
      endTable();
      para.push(line);
    }
    blank = false;
  }
  endPara();
  endList();
  endTable();
  return out;
}
