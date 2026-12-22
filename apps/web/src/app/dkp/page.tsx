import Link from "next/link";
import {
  AUTO_CLOSE_HOURS,
  dkpGuideValues,
  featureEnabled,
  featureInTesting,
  FEATURE_LEVEL_LABEL,
  MAX_TICKS,
  TRACKING_MAX_HOURS,
  type DkpGuideValues,
  type GuideColumn,
  type PayoutTrigger,
} from "@tn/core";
import { LiveRefresh } from "@/components/LiveRefresh";
import { scoped } from "@/lib/site";
import { requireDkpGuide } from "@/lib/viewer";

/** Each payout in members' words (officers get PAYOUT_DESCRIPTION on DKP Values). */
const PAYOUT_FOR_MEMBERS: Record<PayoutTrigger, { when: string; who: string } | null> = {
  on_time: { when: "Once, at the event's start time.", who: "Everyone in the voice channel at the start." },
  hourly: { when: `At every full hour after the start, up to ${MAX_TICKS} hours. The clock stops while the raid is paused and when it ends.`, who: "Everyone in the voice channel at that check." },
  kill: { when: "Each time an officer or the event's creator records a raid mob kill. One event can have several.", who: "Everyone in the voice channel when the kill is recorded." },
  tod: { when: "Once per event, when the mob's time of death is first recorded. Only for mobs with a variable spawn window.", who: "Everyone in the voice channel when it is recorded." },
  no_kill: { when: `Once, if the event closes (${AUTO_CLOSE_HOURS} hours after it starts) without a recorded kill.`, who: "Everyone who was on any attendance check at the event." },
  manual: null,
};

/** True North's bidding rules (Dustin, 2026-12-22). The site doesn't enforce them. */
const MIN_BID = 1;
const CLOSING_CALLS = [
  { when: "1 minute left", call: "closing in 1 minute" },
  { when: "30 seconds left", call: "closing in 30 seconds" },
  { when: "10 seconds left", call: "closing in 10 seconds" },
  { when: "Last call", call: "LAST CALL" },
];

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
        <strong className="own-value">Gold</strong> marks a value set for that mob; the rest are the event type&apos;s usual amounts.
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

function TrackingValues({ values }: { values: DkpGuideValues }) {
  if (!values.tracking.length) return <p className="muted">No raid mobs pay for tracking yet.</p>;
  return (
    <div className="panel table-scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">Raid mob</th>
            <th scope="col" className="dkp-amount">
              DKP per hour
            </th>
          </tr>
        </thead>
        <tbody>
          {values.tracking.map((m) => (
            <tr key={m.id}>
              <td>{m.name}</td>
              <td className="dkp-amount">{m.perHour}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function DkpGuidePage() {
  const { guild, access } = await requireDkpGuide();
  const values = await scoped((db) => dkpGuideValues(db));
  const settings = guild.settings;
  const pooled = settings.dkp.spending === "pooled";
  const showTracking = featureEnabled(settings, "timers", access);
  const showSchedule = featureEnabled(settings, "events", access);
  const schedule = showSchedule ? <Link href="/schedule">Schedule</Link> : <>Schedule</>;
  const payouts = values.columns.filter((c) => PAYOUT_FOR_MEMBERS[c.trigger]);

  const index = [
    { id: "overview", title: "Overview", sub: [{ id: "how-it-works", title: "How it works" }, { id: "your-balance", title: "Your balance" }] },
    {
      id: "earning",
      title: "Earning DKP",
      sub: [
        { id: "event-payouts", title: "Event payouts" },
        { id: "attendance", title: "Attendance" },
        { id: "bonuses", title: "Bonuses and adjustments" },
        ...(showTracking ? [{ id: "tracking", title: "Tracking raid mobs" }] : []),
      ],
    },
    { id: "spending", title: "Spending DKP", sub: [{ id: "bidding", title: "Bidding on an item" }, { id: "winning-items", title: "After you win" }, { id: "what-you-can-spend", title: "What you can spend" }] },
    {
      id: "values",
      title: "DKP values",
      sub: [
        { id: "event-values", title: "Event types" },
        { id: "mob-values", title: "Raid mobs" },
        ...(showTracking ? [{ id: "tracking-values", title: "Tracking" }] : []),
      ],
    },
  ];

  return (
    <div className="dkp-guide">
      <nav className="guide-index panel" aria-label="On this page">
        <strong>On this page</strong>
        <ol>
          {index.map((s) => (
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
          <p className="panel small guide-preview">
            <strong>Preview.</strong> DKP is set to {FEATURE_LEVEL_LABEL[settings.features.dkp]} in Settings, so only they can see this page. Applicants and
            Members get it when DKP is set to {FEATURE_LEVEL_LABEL.everyone}.
          </p>
        ) : null}

        <section id="overview">
          <h2>1. Overview</h2>
          <p>
            DKP are points you earn by showing up for the guild and spend on the items you win. The bot takes attendance and does the math, and every
            point earned or spent is kept on record.
          </p>
          <h3 id="how-it-works">How it works</h3>
          <ol className="steps">
            <li>
              <strong>Sign up.</strong> Find an event on the {schedule} tab, click Going in its Discord channel, and pick the character you&apos;re bringing.
            </li>
            <li>
              <strong>Be in voice.</strong> The bot records who is in the event&apos;s voice channel at the start, every hour, and at each kill.
            </li>
            <li>
              <strong>Check your attendance.</strong> If a check missed you, add yourself with My attendance.
            </li>
            <li>
              <strong>Get paid.</strong> The event is archived {settings.events.archiveDays} {settings.events.archiveDays === 1 ? "day" : "days"} after it
              starts. That&apos;s when its awards and item costs reach your balance. Until then they are pending.
            </li>
            <li>
              <strong>Spend it.</strong> When you win an item with a bid, the bid comes out of your DKP.
            </li>
          </ol>
          <h3 id="your-balance">Your balance</h3>
          <p>
            Your balance is everything you&apos;ve earned minus everything you&apos;ve spent. See yours, with your recent awards and purchases, on{" "}
            <Link href="/characters">My characters</Link>. Everyone&apos;s is on the <Link href="/roster">Roster</Link>, and <code>/who</code> shows it in Discord.
          </p>
        </section>

        <section id="earning">
          <h2>2. Earning DKP</h2>
          <h3 id="event-payouts">Event payouts</h3>
          <p>
            An event can pay at several points, and you earn each one you&apos;re there for. How much depends on the event type and the raid mob:
            see <a href="#values">DKP values</a>.
          </p>
          {payouts.length ? (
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
          ) : (
            <p className="muted">Officers haven&apos;t set any event values yet.</p>
          )}
          <h3 id="attendance">Attendance</h3>
          <ul>
            <li>Attendance comes from the voice channel, not from your signup. Clicking Going doesn&apos;t earn DKP on its own.</li>
            <li>
              Missed a check you were there for? Click <strong>My attendance</strong> on the event&apos;s panel in Discord and tick it. You can do this until
              the event is archived.
            </li>
            <li>
              DKP goes to the character you signed up with. For non-RSVP, immediate events (e.g. batphone events), your highest-level character is used.
            </li>
          </ul>
          <h3 id="bonuses">Bonuses and adjustments</h3>
          <p>
            Officers can put a bonus on one attendance check or on all of them: either a multiplier (×1.5) or a flat amount (+5). They can also give
            an award or take DKP away by hand. These all show in your history.
          </p>
          {showTracking ? (
            <>
              <h3 id="tracking">Tracking raid mobs</h3>
              <p>
                Some raid mobs spawn at an unknown time inside a window. Watching for one pays by the hour. Once its window is open, click{" "}
                <strong>Start Tracking</strong> on the {schedule} tab or use <code>/track start</code>, and stay in place with eyes on the spawn.
              </p>
              <ul>
                <li>You can track one mob at a time.</li>
                <li>
                  Tracking stops when you stop it, when the mob pops or its time of death is recorded, or after {TRACKING_MAX_HOURS} hours. The bot sends you a DM when it does.
                </li>
                <li>Pay is by the minute, rounded down for each session. At 6 DKP per hour, every full 10 minutes pays 1.</li>
                <li>It goes to your highest-level character and reaches your balance right away.</li>
                <li>
                  When the guild moves from a single tracker to &ldquo;socking&rdquo; a spawn, the tracker should log out with <strong>Stop Tracking</strong> or{" "}
                  <code>/track stop</code>. That responsibility is now shared among everyone socking.
                </li>
              </ul>
            </>
          ) : null}
        </section>

        <section id="spending">
          <h2>3. Spending DKP</h2>
          <h3 id="bidding">Bidding on an item</h3>
          <ul>
            <li>Bids must be for at least {MIN_BID} DKP.</li>
            <li>There are no need rolls at DKP events. An item nobody bids on is looted by an officer or their proxy to disenchant.</li>
            <li>
              <strong>The high bidder closes the bid.</strong> If that&apos;s you, make each of these four calls in guild chat:
            </li>
          </ul>
          <div className="panel table-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Call</th>
                </tr>
              </thead>
              <tbody>
                {CLOSING_CALLS.map((c) => (
                  <tr key={c.when}>
                    <td className="nowrap">{c.when}</td>
                    <td>
                      <code>/Guild [item link] to [winner name] {c.call}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3 id="winning-items">After you win</h3>
          <ol className="steps">
            <li>
              <strong>Add the item to the event yourself.</strong> The high bidder does this, with <code>/event item add</code> in the event&apos;s Discord channel or thread.
              Name the item and your character, and put your winning bid in <code>cost</code>. That is what the item costs you.
            </li>
            <li>Check the bot&apos;s reply shows the right cost. If it&apos;s wrong, delete the item and add it again. An officer can also fix it for you.</li>
            <li>The cost comes out of your balance when the event is archived, together with what you earned there.</li>
          </ol>
          <p>
            Items lock when the event closes, {AUTO_CLOSE_HOURS} hours after it starts, so add yours during the raid. If one was recorded by mistake, deleting it
            from the event refunds its cost.
          </p>
          <h3 id="what-you-can-spend">What you can spend</h3>
          {pooled ? (
            <p>
              Your DKP is <strong>pooled</strong>. Each award is recorded on the character who earned it, but any of your characters can spend from the
              total across all of them.
            </p>
          ) : (
            <p>
              DKP is kept <strong>per character</strong>. Each of your characters spends only what it earned itself, so sign up with the one you want to gear.
            </p>
          )}
          <p>
            Pending DKP isn&apos;t in your balance yet, and neither are pending costs. If you won something at a recent event, allow for it before you bid again.
          </p>
        </section>

        <section id="values">
          <h2>
            4. DKP values <LiveRefresh seconds={30} title="Changes officers make show up here within 30 seconds" />
          </h2>
          <p>
            These are the current values, straight from what officers have set. An event locks in its values when it starts, so later changes don&apos;t
            affect it.
          </p>
          <h3 id="event-values">Event types</h3>
          <EventTypeValues values={values} />
          <h3 id="mob-values">Raid mobs</h3>
          <MobValues values={values} />
          {showTracking ? (
            <>
              <h3 id="tracking-values">Tracking</h3>
              <TrackingValues values={values} />
            </>
          ) : null}
        </section>
      </div>
    </div>
  );
}
