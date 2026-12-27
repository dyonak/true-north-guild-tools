import Link from "next/link";
import { notFound } from "next/navigation";
import { dkpVisible, formatDate, gameLink, getItem, getItemIcon, itemDrops, itemSiteLinks, itemUsage, itemUsageText, itemWins } from "@tn/core";
import { CopyGameLink } from "@/components/CopyGameLink";
import { ItemCard } from "@/components/ItemLink";
import { RaidIcon } from "@/components/RaidIcon";
import { scoped } from "@/lib/site";
import { requireItems } from "@/lib/viewer";
import { RescanItem } from "@/components/RescanItem";
import { DeleteItem } from "@/components/DeleteItem";

export default async function ItemPage({ params }: { params: Promise<{ id: string }> }) {
  const viewer = await requireItems();
  const { id } = await params;
  const item = await scoped((db) => getItem(db, Number(id)));
  if (!item) notFound();
  const drops = await scoped((db) => itemDrops(db, item));
  const hasIcon = !!item.iconId && !!(await scoped((db) => getItemIcon(db, item.iconId!)));
  const wins = await scoped((db) => itemWins(db, item.id));
  const showCost = dkpVisible(viewer.guild, viewer.access);
  const usage = viewer.access.canManageSystem ? itemUsageText(await scoped((db) => itemUsage(db, item.id))) : "";
  const link = item.gameLinkId ? gameLink(item.name, item.gameLinkId) : null;

  return (
    <>
      <p className="muted small">
        <Link href="/items">← Items</Link>
      </p>
      <div className="item-top">
        <h1>{item.name}</h1>
        <div className="row" style={{ alignItems: "center" }}>
          {viewer.access.canManageSystem ? <RescanItem itemId={item.id} /> : null}
          <CopyGameLink link={link} />
          {viewer.access.canManageSystem ? <DeleteItem itemId={item.id} name={item.name} usage={usage} /> : null}
        </div>
      </div>

      <div className="item-grid">
        <ItemCard
          item={item}
          variant="panel"
          icon={
            hasIcon ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/item-icon/${encodeURIComponent(item.iconId!)}?v=${item.updatedAt.getTime()}`} alt="" width={64} height={64} />
            ) : (
              <span className="gear-noicon" style={{ width: 64, height: 64, fontSize: 38 }} title="No icon yet" aria-hidden>
                ?
              </span>
            )
          }
        />
        <div className="item-side">
          <div className="panel">
            <h2 style={{ marginTop: 0 }}>Drops from</h2>
            {drops.length ? (
              <ul className="drops-list">
                {drops.map((d) => (
                  <li key={`${d.mobId ?? "x"}-${d.name}`}>
                    {d.raid ? <RaidIcon /> : null}
                    {d.wikiUrl ? (
                      <a href={d.wikiUrl} target="_blank" rel="noopener noreferrer">
                        {d.name}
                      </a>
                    ) : (
                      <span>{d.name}</span>
                    )}
                    {d.zone ? <span className="zone">({d.zone})</span> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">No known drops yet.</p>
            )}
          </div>
          <div className="panel item-links">
            <h2 style={{ marginTop: 0 }}>Links</h2>
            <ul className="links-list">
              {itemSiteLinks(item).map((l) => (
                <li key={l.label}>
                  <a href={l.url} target="_blank" rel="noopener noreferrer">
                    {l.label}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      <div className="panel item-history">
        <h2 style={{ marginTop: 0 }}>Win history</h2>
        {wins.length ? (
          <table>
            <thead>
              <tr>
                <th>Won by</th>
                <th>Event</th>
                {showCost ? <th>Cost</th> : null}
                <th>Date</th>
              </tr>
            </thead>
            <tbody>
              {wins.map((w) => (
                <tr key={w.id}>
                  <td>
                    {w.characterName ?? "—"}
                    {w.memberId ? (
                      <span className="small">
                        {" "}
                        <Link href={`/members/${w.memberId}`}>{w.memberName}</Link>
                      </span>
                    ) : null}
                  </td>
                  <td>{w.eventTitle}</td>
                  {showCost ? <td className="dkp-amount">{w.cost ?? "—"}</td> : null}
                  <td className="muted small">{formatDate(w.wonAt, viewer.guild.timezone)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No wins recorded yet.</p>
        )}
      </div>
    </>
  );
}
