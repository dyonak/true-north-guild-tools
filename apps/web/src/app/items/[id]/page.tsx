import Link from "next/link";
import { notFound } from "next/navigation";
import { gameLink, getItem, itemDrops, itemSiteLinks } from "@tn/core";
import { ActionForm, Submit } from "@/components/ActionForm";
import { CopyGameLink } from "@/components/CopyGameLink";
import { ItemCard } from "@/components/ItemLink";
import { RaidIcon } from "@/components/RaidIcon";
import { scoped } from "@/lib/site";
import { requireItems } from "@/lib/viewer";
import { rescanItemAction } from "../actions";

export default async function ItemPage({ params }: { params: Promise<{ id: string }> }) {
  const viewer = await requireItems();
  const { id } = await params;
  const item = await scoped((db) => getItem(db, Number(id)));
  if (!item) notFound();
  const drops = await scoped((db) => itemDrops(db, item));
  const link = item.gameLinkId ? gameLink(item.name, item.gameLinkId) : null;

  return (
    <>
      <p className="muted small">
        <Link href="/items">← Items</Link>
      </p>
      <div className="item-top">
        <h1>{item.name}</h1>
        <div className="row" style={{ alignItems: "center" }}>
          {viewer.access.canManageSystem ? (
            <ActionForm action={rescanItemAction} className="rescan">
              <input type="hidden" name="itemId" value={item.id} />
              <Submit className="secondary">Rescan</Submit>
            </ActionForm>
          ) : null}
          <CopyGameLink link={link} />
        </div>
      </div>

      <div className="item-grid">
        <ItemCard item={item} variant="panel" />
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

      {/* Reserved for this item's award history once that's announced. */}
      <div className="item-history" />

    </>
  );
}
