import type { ReactNode } from "react";
import type { DkpDecaySettings } from "@tn/config";
import {
  AUTO_CLOSE_HOURS,
  canEditDkpGuide,
  decayProtectText,
  decayRateText,
  dkpGuideText,
  dkpGuideValues,
  formatLimit,
  featureInTesting,
  FEATURE_LEVEL_LABEL,
  fillGuideText,
  guidePlaceholders,
  GUIDE_TEXT_MAX,
  GUIDE_TITLE_MAX,
  MAX_TICKS,
  type DkpGuideValues,
  type GuideBlock,
  type GuideColumn,
  type PayoutTrigger,
} from "@tn/core";
import { DkpDecayExample } from "@/components/DkpDecayExample";
import { LiveRefresh } from "@/components/LiveRefresh";
import { scoped } from "@/lib/site";
import { requireDkpGuide } from "@/lib/viewer";
import { EditableBlock } from "./EditableBlock";
import { GuideText } from "./GuideText";

/** Each payout in members' words (officers get PAYOUT_DESCRIPTION on DKP Values). */
const PAYOUT_FOR_MEMBERS: Record<PayoutTrigger, { when: string; who: string } | null> = {
  on_time: { when: "Once, at the event's start time.", who: "Everyone in the voice channel at the start." },
  hourly: { when: `At every full hour after the start, up to ${MAX_TICKS} hours. The clock stops while the raid is paused. If the raid is stopped over 30 minutes after the last check, one final check is taken then.`, who: "Everyone in the voice channel at that check." },
  kill: {
    when: "Single award raids (one mob, such as a batphone raid): once, when the raid is marked Kill. Other raids: each time an officer or the event's creator records a raid mob kill; one event can have several.",
    who: "Single award raids: everyone on the raid's attendance. Other raids: everyone in the voice channel when the kill is recorded.",
  },
  tod: {
    when: `Single award raids: once, when the raid is marked No Kill, or closes (${AUTO_CLOSE_HOURS} hours after it starts) without being marked. Other raids: each time an officer records a failed attempt; one event can have several.`,
    who: "Single award raids: everyone on the raid's attendance. Other raids: everyone in the voice channel when it is recorded.",
  },
  no_kill: null,
  manual: null,
};

function Amount({ n, own = false }: { n: number | undefined; own?: boolean }) {
  if (!n) return <span className="muted" aria-label="doesn't pay">–</span>;
  return own ? <strong className="own-value">{n}</strong> : <>{n}</>;
}

function PayoutHeads({ columns }: { columns: GuideColumn[] }) {
  return columns.map((c) => (
    <th key={c.id} scope="col" className="dkp-amount">
      {c.name}
    </th>
  ));
}

function EventTypeValues({ values }: { values: DkpGuideValues }) {
  if (!values.columns.length) return <p className="muted">Officers haven&apos;t set any event values yet.</p>;
  const someMob = values.eventTypes.some((t) => t.mobSpecific);
  return (
    <>
      <div className="panel table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Event type</th>
              <PayoutHeads columns={values.columns} />
            </tr>
          </thead>
          <tbody>
            {values.eventTypes.map((t) => (
              <tr key={t.id}>
                <td>
                  <strong>{t.name}</strong>
                  {t.mobSpecific ? <span className="default-mark" title="Raid mobs can have their own values">*</span> : null}
                  {t.description ? <div className="muted small">{t.description}</div> : null}
                </td>
                {values.columns.map((c) => (
                  <td key={c.id} className="dkp-amount">
                    <Amount n={t.amounts[c.id]} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        Hourly is per check; Kill is per kill. A dash means that event type doesn&apos;t pay it.
        {someMob ? (
          <>
            {" "}
            <span className="default-mark">*</span>These are the usual amounts; when the event is for a raid mob, <a href="#mob-values">that mob&apos;s values</a> apply.
          </>
        ) : null}
      </p>
    </>
  );
}

function MobValues({ values }: { values: DkpGuideValues }) {
  if (!values.mobTables.length || !values.mobTables[0]!.mobs.length) return <p className="muted">No raid mobs have values yet.</p>;
  return (
    <>
      <p>
        What each raid mob pays, by event type. A kill pays the value of the mob that died; the other payouts use the mob the event was scheduled for.{" "}
        <strong className="own-value">Gold</strong> marks a value set for that mob; the rest are the event type&apos;s usual amounts. Mobs that pay nothing aren&apos;t listed.
      </p>
      {values.mobTables.map((t) => (
        <div key={t.typeId} className="panel table-scroll" id={`mobs-${t.typeId}`}>
          <h4>{t.typeName}</h4>
          <table>
            <thead>
              <tr>
                <th scope="col">Raid mob</th>
                <PayoutHeads columns={t.columns} />
              </tr>
            </thead>
            <tbody>
              {t.mobs.map((m) => (
                <tr key={m.id}>
                  <td>{m.name}</td>
                  {t.columns.map((c) => (
                    <td key={c.id} className="dkp-amount">
                      <Amount n={m.amounts[c.id]?.amount} own={m.amounts[c.id]?.own} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </>
  );
}

/**
 * The hourly roles that are switched on, straight from DKP Values (new roles
 * appear by themselves). Only what applies is said: a role with no cap or no
 * time limit doesn't mention one.
 */
function HourlyRoleValues({ values }: { values: DkpGuideValues }) {
  const facts = (r: { perHour?: number; maxMinutes?: number | null; maxCount?: number | null }, perMob: boolean) =>
    [
      r.perHour !== undefined ? `${r.perHour} DKP per hour` : null,
      r.maxMinutes != null ? `up to ${formatLimit(r.maxMinutes)} at a time` : null,
      r.maxCount != null ? `${r.maxCount} ${r.maxCount === 1 ? "person" : "people"} at once${perMob ? " per mob" : ""}` : null,
    ].filter(Boolean);
  return (
    <div className="panel">
      <ul className="guide-roles">
        {values.hourlyRoles.map((r) => {
          // A role paid only through its mobs' own rates doesn't show "0 DKP per hour".
          const base = facts({ perHour: r.perHour === 0 && r.mobs.some((m) => m.perHour !== undefined) ? undefined : r.perHour, maxMinutes: r.maxMinutes, maxCount: r.maxCount }, r.requiresMob);
          const mob = r.windowOnly ? "on a mob, while its spawn window is open" : r.requiresMob ? "on a mob" : null;
          return (
            <li key={r.id}>
              <strong>
                {r.icon} {r.name}
              </strong>
              {base.length || mob ? <>: {[...base, mob].filter(Boolean).join(" · ")}</> : null}
              {r.mobs.length ? (
                <ul>
                  {r.mobs.map((m) => (
                    <li key={m.id}>
                      {m.name}: {facts(m, false).join(" · ")}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The guild's decay settings on one line. */
function DecaySettings({ decay }: { decay: DkpDecaySettings }) {
  return (
    <p>
      Decay rate: <strong className="own-value">{decayRateText(decay)}</strong> · Protected:{" "}
      <strong className="own-value">{decay.protectRecent ? `last ${decayProtectText(decay)}` : "Off"}</strong> · Decay floor:{" "}
      <strong className="own-value">{decay.floorEnabled ? `${decay.floor} DKP` : "Off"}</strong>
    </p>
  );
}

/** The payouts in use, when they pay and who gets them. */
function PayoutTable({ values }: { values: DkpGuideValues }) {
  const payouts = values.columns.filter((c) => PAYOUT_FOR_MEMBERS[c.trigger]);
  if (!payouts.length) return <p className="muted">Officers haven&apos;t set any event values yet.</p>;
  return (
    <div className="panel table-scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">Payout</th>
            <th scope="col">When it pays</th>
            <th scope="col">Who gets it</th>
          </tr>
        </thead>
        <tbody>
          {payouts.map((p) => (
            <tr key={p.id}>
              <td className="nowrap">
                <strong>{p.name}</strong>
              </td>
              <td>{PAYOUT_FOR_MEMBERS[p.trigger]!.when}</td>
              <td>{PAYOUT_FOR_MEMBERS[p.trigger]!.who}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface Part {
  /** The part's address on the page (#id). */
  id: string;
  title: string;
  /** Its editable wording; parts without one are only a live table. */
  block?: GuideBlock;
  /** The live table under the wording. */
  live?: ReactNode;
}

export default async function DkpGuidePage() {
  const { guild, access } = await requireDkpGuide();
  const [values, text] = await scoped(async (db) => [await dkpGuideValues(db), await dkpGuideText(db)] as const);
  const settings = guild.settings;
  const spending = settings.dkp.spending;
  // The hourly roles part shows once a role is switched on.
  const showRoles = values.hourlyRoles.length > 0;
  const canEdit = canEditDkpGuide(guild, access);
  const fills = guidePlaceholders(guild);
  const fill = (s: string) => fillGuideText(s, fills);

  const part = (id: string, block: GuideBlock, live?: ReactNode): Part => ({ id, title: fill(block.title), block, live });
  // A part emptied by an editor is gone for readers; editors still see it, to bring it back.
  const shown = (p: Part) => canEdit || !!p.live || !!p.block?.text;
  const sections: (Part & { block: GuideBlock; sub: Part[] })[] = [
    { ...part("overview", text.overview), block: text.overview, sub: [part("how-it-works", text["how-it-works"]), part("your-balance", text["your-balance"])] },
    {
      ...part("earning", text.earning),
      block: text.earning,
      sub: [
        part("event-payouts", text["event-payouts"], <PayoutTable values={values} />),
        part("attendance", text.attendance),
        part("bonuses", text.bonuses),
        ...(showRoles ? [part("tracking", text.tracking)] : []),
      ],
    },
    {
      ...part("spending", text.spending),
      block: text.spending,
      sub: [part("bidding", text.bidding), part("winning-items", text["winning-items"]), part("what-you-can-spend", text[`spend-${spending}`])],
    },
    ...(settings.dkp.decay.enabled
      ? [
          {
            ...part("decay", text.decay),
            block: text.decay,
            sub: [
              part("decay-how", text["decay-how"]),
              part("decay-protection", text["decay-protection"]),
              part("decay-floor", text["decay-floor"]),
              { id: "decay-settings", title: "Current settings", live: <DecaySettings decay={settings.dkp.decay} /> },
              { id: "decay-example", title: "Example over two years", live: <DkpDecayExample rules={settings.dkp.decay} who={spending === "character" ? "character" : "member"} /> },
            ],
          },
        ]
      : []),
    {
      ...part("values", text.values),
      block: text.values,
      sub: [
        { id: "event-values", title: "Event types", live: <EventTypeValues values={values} /> },
        { id: "mob-values", title: "Raid mobs", live: <MobValues values={values} /> },
        ...(showRoles ? [{ id: "hourly-role-values", title: "Hourly roles", live: <HourlyRoleValues values={values} /> }] : []),
      ],
    },
  ].map((s) => ({ ...s, sub: s.sub.filter(shown) }));
  const synopsis = text[`synopsis-${spending}`];

  const wording = (block: GuideBlock | undefined, heading: ReactNode) => {
    const view = (
      <>
        {heading}
        {block?.text ? <GuideText text={fill(block.text)} /> : null}
      </>
    );
    if (!block || !canEdit) return view;
    return (
      <EditableBlock id={block.id} raw={{ title: block.title, text: block.text }} edited={block.edited} placeholders={fills} maxTitle={GUIDE_TITLE_MAX} maxText={GUIDE_TEXT_MAX}>
        {view}
      </EditableBlock>
    );
  };

  return (
    <div className="dkp-guide">
      <nav className="guide-index panel" aria-label="On this page">
        <strong>On this page</strong>
        <ol>
          {sections.map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`}>{s.title}</a>
              <ul>
                {s.sub.map((x) => (
                  <li key={x.id}>
                    <a href={`#${x.id}`}>{x.title}</a>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      </nav>

      <div className="guide-body">
        <h1>DKP Guide</h1>
        {featureInTesting(settings, "dkp") ? (
          <p className="muted small">
            Preview: DKP is set to {FEATURE_LEVEL_LABEL[settings.features.dkp]} in Settings, so only they can see this page. Applicants and Members get it
            when DKP is set to {FEATURE_LEVEL_LABEL.everyone}.
          </p>
        ) : null}

        {shown({ id: "synopsis", title: synopsis.title, block: synopsis }) ? (
          <aside className="guide-synopsis" id="synopsis">
            {wording(synopsis, <h2>{fill(synopsis.title)}</h2>)}
          </aside>
        ) : null}

        {sections.map((s, i) => (
          <section key={s.id} id={s.id}>
            {wording(
              s.block,
              <h2>
                {i + 1}. {s.title}
                {s.id === "values" ? (
                  <>
                    {" "}
                    <LiveRefresh seconds={30} title="Changes officers make show up here within 30 seconds" />
                  </>
                ) : null}
              </h2>,
            )}
            {s.sub.map((x) => (
              <div key={x.id} id={x.id} className="guide-part">
                {wording(x.block, <h3>{x.title}</h3>)}
                {x.block && !x.block.text && !x.live ? <p className="muted small">Readers don&apos;t see this part, because it has no text.</p> : null}
                {x.live}
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
