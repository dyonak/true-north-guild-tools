import Link from "next/link";
import { signupsByRole, type EventView, type SignupView } from "@tn/core";

function Names({ signups }: { signups: SignupView[] }) {
  if (!signups.length) return <p className="muted small">Nobody yet.</p>;
  return (
    <ul className="rsvp-names">
      {signups.map((s) => (
        <li key={s.id}>
          {s.characterName ? (
            <>
              {s.characterName} <span className="muted">(<Link href={`/members/${s.memberId}`}>{s.memberName}</Link>)</span>
            </>
          ) : (
            <Link href={`/members/${s.memberId}`}>{s.memberName}</Link>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Who answered an event: the characters going under each role, then everyone tentative and not going. */
export function MemberRsvps({ view }: { view: EventView }) {
  const by = signupsByRole(view);
  return (
    <>
      <div className="rsvp-roles">
        {by.roles.map((r) => (
          <section key={r.group.id}>
            <h3>
              {r.group.name}{" "}
              <span className="muted small">
                {r.signups.length}
                {r.slot ? `/${r.slot.allowed ?? `${r.slot.required}+`}` : ""}
              </span>
            </h3>
            <Names signups={r.signups} />
          </section>
        ))}
        {by.other.length ? (
          <section>
            <h3>
              No role <span className="muted small">{by.other.length}</span>
            </h3>
            <Names signups={by.other} />
          </section>
        ) : null}
      </div>
      {(
        [
          ["Waitlist", by.waitlist],
          ["Tentative", by.tentative],
          ["Not going", by.declined],
        ] as const
      ).map(([label, signups]) =>
        // The waitlist only matters once a role or the raid is full.
        label === "Waitlist" && !signups.length ? null : (
          <section key={label} className="rsvp-rest">
            <h3>
              {label} <span className="muted small">{signups.length}</span>
            </h3>
            <Names signups={signups} />
          </section>
        ),
      )}
    </>
  );
}
