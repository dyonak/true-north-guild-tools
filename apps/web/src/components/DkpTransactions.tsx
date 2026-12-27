import Link from "next/link";
import { canAddLoot, featureEnabled, RECENT_DAYS, TRANSACTIONS_PER_PAGE, type memberTransactions, type Transaction, type TransactionSource } from "@tn/core";
import { LocalTime } from "@/components/LocalTime";
import type { Viewer } from "@/lib/viewer";

const ANCHOR = "dkp-transactions";

/** Reads ?dkp=<page>: a page of the full history, or undefined for the recent view. */
export function historyPageOf(v: string | string[] | undefined): number | undefined {
  const n = Number(Array.isArray(v) ? v[0] : v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** An item's name, linked to its page on the site, or to its wiki page when it has none. */
export function ItemName({ name, itemId, url, itemsOn }: { name: string; itemId: number | null; url: string | null; itemsOn: boolean }) {
  if (itemId !== null && itemsOn) return <Link href={`/items/${itemId}`}>{name}</Link>;
  if (url)
    return (
      <a href={url} target="_blank" rel="noopener noreferrer">
        {name}
      </a>
    );
  return <>{name}</>;
}

const SOURCE: Record<TransactionSource, string> = {
  attendance: "Attendance",
  bonus: "Bonus",
  item_purchase: "Item purchase",
  refund: "Item refund",
  tracking: "Hourly Role",
  officer: "Officer",
  correction: "Correction",
  decay: "Decay",
};

/** "5 days until this DKP is processed". */
function untilProcessed(at: Date, now: number) {
  const left = at.getTime() - now;
  if (left <= 0) return "This DKP is about to be processed";
  const days = Math.ceil(left / 86_400_000);
  return left < 86_400_000 ? "Less than a day until this DKP is processed" : `${days} days until this DKP is processed`;
}

function PageLink({ page, children }: { page: number | null; children: React.ReactNode }) {
  return page ? (
    <Link href={`?dkp=${page}#${ANCHOR}`} className="button secondary small">
      {children}
    </Link>
  ) : (
    <span className="button secondary small disabled">{children}</span>
  );
}

/** Every award and purchase: the last two weeks, or the full history a page at a time (?dkp=<page>). */
export function DkpTransactions({ data, viewer }: { data: Awaited<ReturnType<typeof memberTransactions>>; viewer: Viewer }) {
  const { rows, total, page, pages } = data;
  const eventsOn = featureEnabled(viewer.guild.settings, "events", viewer.access);
  const itemsOn = featureEnabled(viewer.guild.settings, "items", viewer.access);
  const now = Date.now();
  // The event page sends people who can't open it back to the schedule.
  const canOpen = (ev: NonNullable<Transaction["event"]>) => eventsOn && canAddLoot(viewer.access, viewer.discordId, ev);
  return (
    <section id={ANCHOR}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
        <h3>
          {page ? "Full DKP history" : "Recent DKP Transactions"}{" "}
          <span className="muted small" style={{ fontWeight: 400 }}>
            {page ? `${total} in all` : `last ${RECENT_DAYS} days`}
          </span>
        </h3>
        {page ? (
          <Link href={`?#${ANCHOR}`} className="button secondary small">
            Show recent only
          </Link>
        ) : total > rows.length ? (
          <PageLink page={1}>Show full history ({total})</PageLink>
        ) : null}
      </div>
      <div className="panel dkp-transactions">
        {rows.length ? (
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Event</th>
                <th>Type</th>
                <th>Source</th>
                <th>Character</th>
                <th className="dkp-amount">DKP</th>
                <th aria-label="Status" />
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => {
                const item = t.source === "item_purchase" || t.source === "refund";
                return (
                  <tr key={t.key} className={t.pendingUntil ? "pending" : undefined}>
                    <td className="muted small nowrap">
                      <LocalTime iso={t.at.toISOString()} short />
                    </td>
                    <td>{t.event ? canOpen(t.event) ? <Link href={`/schedule/${t.event.id}`}>{t.event.title}</Link> : t.event.title : <span className="muted">—</span>}</td>
                    <td>{item ? "Item" : t.type}</td>
                    <td>
                      {SOURCE[t.source]}
                      {item ? (
                        <>
                          {": "}
                          <ItemName name={t.type} itemId={t.itemId} url={t.itemUrl} itemsOn={itemsOn} />
                        </>
                      ) : null}
                      {t.multiplier !== null ? ` (×${t.multiplier} bonus)` : ""}
                      {t.note ? <span className="muted small"> · {t.note}</span> : null}
                    </td>
                    <td>{t.characterName ?? "—"}</td>
                    <td className={`dkp-amount ${t.amount < 0 ? "dkp-neg" : "dkp-pos"}`}>{t.amount > 0 ? `+${t.amount}` : `−${-t.amount}`}</td>
                    <td className="pending-cell">
                      {t.pendingUntil ? (
                        <span className="badge pending-flag" tabIndex={0}>
                          Pending
                          <span className="pending-tip" role="tooltip">
                            {untilProcessed(t.pendingUntil, now)}
                          </span>
                        </span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="muted" style={{ padding: "0 1.25rem" }}>
            No DKP earned or spent yet.
          </p>
        )}
      </div>
      {page && pages > 1 ? (
        <div className="row" style={{ alignItems: "center", margin: "0.5rem 0" }}>
          <PageLink page={page > 1 ? page - 1 : null}>← Previous</PageLink>
          <span className="muted small">
            Page {page} of {pages} · {(page - 1) * TRANSACTIONS_PER_PAGE + 1}–{Math.min(total, page * TRANSACTIONS_PER_PAGE)} of {total}
          </span>
          <PageLink page={page < pages ? page + 1 : null}>Next →</PageLink>
        </div>
      ) : null}
    </section>
  );
}
