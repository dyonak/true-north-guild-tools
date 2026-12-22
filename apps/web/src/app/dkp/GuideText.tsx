import Link from "next/link";
import { Fragment } from "react";
import { parseGuideText, type GuideInline } from "@tn/core";

function Inline({ nodes }: { nodes: GuideInline[] }) {
  return nodes.map((n, i) => {
    if (n.t === "text") return <Fragment key={i}>{n.text}</Fragment>;
    if (n.t === "code") return <code key={i}>{n.text}</code>;
    const inner = <Inline nodes={n.children} />;
    if (n.t === "strong") return <strong key={i}>{inner}</strong>;
    if (n.t === "em") return <em key={i}>{inner}</em>;
    if (n.href.startsWith("/")) return <Link key={i} href={n.href}>{inner}</Link>;
    if (n.href.startsWith("#")) return <a key={i} href={n.href}>{inner}</a>;
    return <a key={i} href={n.href} target="_blank" rel="noreferrer">{inner}</a>;
  });
}

/** The guide's Markdown (see core guide-markdown.ts), as elements. */
export function GuideText({ text }: { text: string }) {
  return parseGuideText(text).map((n, i) => {
    if (n.t === "h") return <h4 key={i}><Inline nodes={n.lines[0]!} /></h4>;
    if (n.t === "p")
      return (
        <p key={i}>
          {n.lines.map((l, j) => (
            <Fragment key={j}>
              {j ? <br /> : null}
              <Inline nodes={l} />
            </Fragment>
          ))}
        </p>
      );
    if (n.t === "table")
      return (
        <div key={i} className="panel table-scroll">
          <table>
            {n.head ? (
              <thead>
                <tr>{n.head.map((c, j) => <th key={j} scope="col"><Inline nodes={c} /></th>)}</tr>
              </thead>
            ) : null}
            <tbody>
              {n.rows.map((r, j) => (
                <tr key={j}>{r.map((c, k) => <td key={k}><Inline nodes={c} /></td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    const items = n.items.map((it, j) => <li key={j}><Inline nodes={it} /></li>);
    return n.t === "ol" ? <ol key={i} className="steps">{items}</ol> : <ul key={i}>{items}</ul>;
  });
}
