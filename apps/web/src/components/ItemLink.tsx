import type { ReactNode } from "react";
import type { Item, ItemStat } from "@tn/core";

const HEAD = /^(slot|slots|required level)$/i;
const TAIL = /^(class|classes|race|races)$/i;
const META = /^(weight|size)$/i;
const ATTR = /^[+-]\d/;

function Row({ s }: { s: ItemStat }) {
  return (
    <div className="ic-row">
      <span className="ic-label">{s.label}</span>
      <span className={/^-\d/.test(s.value.trim()) ? "ic-neg" : undefined}>{s.value}</span>
    </div>
  );
}

/** What the card needs from an item. */
export type CardItem = Pick<Item, "name" | "flags" | "stats"> & Partial<Pick<Item, "usableClasses" | "statsError">>;

/**
 * The item card: name, flags, then its stats grouped the way the wikis list
 * them. A hover card by default; "panel" shows it in place, larger (item pages).
 */
export function ItemCard({
  item,
  variant = "hover",
  icon,
  enchant,
}: {
  item: CardItem;
  variant?: "hover" | "panel";
  /** The item's icon, shown in the panel's upper right. */
  icon?: ReactNode;
  /** The enchant on this copy of the item in a gear set, such as "Exceptional Wisdom +5". */
  enchant?: string;
}) {
  const head = item.stats.filter((s) => HEAD.test(s.label));
  const attrs = item.stats.filter((s) => ATTR.test(s.value) && !HEAD.test(s.label));
  const meta = item.stats.filter((s) => META.test(s.label));
  const tail = item.stats.filter((s) => TAIL.test(s.label));
  const main = item.stats.filter((s) => !head.includes(s) && !attrs.includes(s) && !meta.includes(s) && !tail.includes(s));
  const classes = item.usableClasses?.length ? item.usableClasses.join(", ") : tail.find((s) => /^class/i.test(s.label))?.value;
  const race = tail.find((s) => /^race/i.test(s.label))?.value;
  return (
    <span className={variant === "panel" ? "item-card panel-card" : "item-card"} role={variant === "panel" ? undefined : "tooltip"}>
      {icon ? <span className="ic-icon">{icon}</span> : null}
      <span className="ic-name">{item.name}</span>
      {item.flags?.length ? (
        <span className="ic-flags">
          {item.flags.map((f) => (
            <span key={f} className={`ic-flag${f === "MAGIC" ? " magic" : ""}`}>
              {f}
            </span>
          ))}
        </span>
      ) : null}
      {head.length ? <span className="ic-head">{head.map((s) => (/^slot/i.test(s.label) ? s.value : `${s.label} ${s.value}`)).join(" · ")}</span> : null}
      {main.length ? (
        <span className="ic-block">
          {main.map((s) => (
            <Row key={s.label} s={s} />
          ))}
        </span>
      ) : null}
      {attrs.length ? (
        <span className="ic-attrs">
          {attrs.map((s) => (
            <span key={s.label} className={s.value.trim().startsWith("-") ? "ic-attr neg" : "ic-attr"}>
              <span className="ic-label">{s.label}</span> {s.value}
            </span>
          ))}
        </span>
      ) : null}
      {enchant ? <span className="ic-enchant">✦ Enchant: {enchant}</span> : null}
      {meta.length ? <span className="ic-meta">{meta.map((s) => `${s.label} ${s.value}`).join(" · ")}</span> : null}
      {classes || race ? (
        <span className="ic-foot">
          {classes ? <span>Classes: {classes}</span> : null}
          {race ? <span>Races: {race}</span> : null}
        </span>
      ) : null}
      {!item.stats.length ? <span className="ic-meta">{item.statsError ? `Stats couldn't be read: ${item.statsError}` : "Stats not read yet."}</span> : null}
    </span>
  );
}

/** An item's wiki link that shows its stat card on hover or keyboard focus. */
export function ItemLink({ name, url, item }: { name: string; url: string | null; item?: CardItem }) {
  const label = url ? (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {name}
    </a>
  ) : (
    <span>{name}</span>
  );
  if (!item) return label;
  return (
    <span className="item-link">
      {label}
      <ItemCard item={item} />
    </span>
  );
}
