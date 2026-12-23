import Link from "next/link";
import type { ReactNode } from "react";
import { canEditEvent, signupsByRole, type EventView, type SignupView } from "@tn/core";
import { SignupGear } from "@/components/SignupGear";
import type { Viewer } from "@/lib/viewer";

function Names({ signups, gear }: { signups: SignupView[]; gear: (s: SignupView) => ReactNode }) {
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
          {gear(s)}
        </li>
      ))}
    </ul>
  );
}

/** Who answered an event: the characters going under each role, then everyone tentative and not going. Officers and the event's creator get a gear on each. */
export function EventRsvps({ view, viewer }: { view: EventView; viewer: Viewer }) {
  const by = signupsByRole(view);
  const canChange = canEditEvent(viewer.access, viewer.discordId, view.event) && view.event.status !== "archived" && view.event.status !== "cancelled";
  const roles = view.groups.filter((g) => g.active).map((g) => ({ id: g.id, name: g.name }));
  const gear = (s: SignupView) =>
    canChange ? (
      <SignupGear signup={{ id: s.id, name: s.characterName ? `${s.characterName} (${s.memberName})` : s.memberName, going: s.status === "going", groupId: s.groupId, forced: s.forced }} roles={roles} />
    ) : null;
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
            <Names signups={r.signups} gear={gear} />
          </section>
        ))}
        {by.other.length ? (
          <section>
            <h3>
              No role <span className="muted small">{by.other.length}</span>
            </h3>
            <Names signups={by.other} gear={gear} />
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
            <Names signups={signups} gear={gear} />
          </section>
        ),
      )}
    </>
  );
}
