"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { rsvpAction, type RsvpResult } from "@/app/schedule/actions";

export interface RsvpCharacter {
  id: number;
  name: string;
  level: number | null;
  className: string | null;
}

export interface MyRsvp {
  status: "going" | "tentative" | "declined";
  waitlisted: boolean;
  characterName: string | null;
}

/** What the three places that take RSVPs need to know about one event and the viewer. */
export interface RsvpView {
  eventId: number;
  /** Signups are taken until the event starts. */
  open: boolean;
  mine: MyRsvp | null;
}

function statusText(m: MyRsvp) {
  const as = m.characterName ? ` as ${m.characterName}` : "";
  if (m.status === "declined") return "❌ Not Going";
  if (m.status === "tentative") return `❔ Tentative${as}`;
  return m.waitlisted ? `⏳ On the waitlist${as}` : `✅ Going${as}`;
}

/**
 * The viewer's own RSVP for one event: Going, Tentative and Not Going with a
 * character to pick, or, once they've answered, their answer and Remove Signup.
 * The same rules as the buttons in the event's Discord channel.
 */
export function EventRsvp({ rsvp, characters, className = "" }: { rsvp: RsvpView; characters: RsvpCharacter[]; className?: string }) {
  // Opens on the highest-level character, the one the roster leads with.
  const lead = characters.reduce<RsvpCharacter | null>((best, c) => (!best || (c.level ?? 0) > (best.level ?? 0) ? c : best), null);
  const [picked, setCharacterId] = useState<number | null>(null);
  const characterId = picked !== null && characters.some((c) => c.id === picked) ? picked : (lead?.id ?? null);
  const [result, setResult] = useState<RsvpResult | null>(null);
  const [pending, start] = useTransition();
  const { mine, open, eventId } = rsvp;
  if (!mine && !open) return null;

  const send = (answer: "going" | "tentative" | "declined" | "remove") =>
    start(async () => {
      setResult(await rsvpAction(eventId, answer, answer === "going" || answer === "tentative" ? characterId : null));
    });
  // A select or button here must not also open or close whatever it sits in (a calendar item, a link).
  const stop = (e: { stopPropagation(): void }) => e.stopPropagation();

  return (
    <div className={`rsvp ${className}`} onClick={stop}>
      <div className="rsvp-controls">
        {mine ? (
          <>
            <span className={`rsvp-status rsvp-${mine.status}`}>{statusText(mine)}</span>
            {open ? (
              <button type="button" className="secondary small" disabled={pending} onClick={() => send("remove")}>
                {pending ? "Working…" : "Remove Signup"}
              </button>
            ) : null}
          </>
        ) : (
          <>
            {characters.length ? (
              <select aria-label="Character" value={characterId ?? ""} disabled={pending} onChange={(e) => setCharacterId(Number(e.target.value))}>
                {characters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.level || c.className ? ` (${[c.level ? `${c.level}` : null, c.className].filter(Boolean).join(" ")})` : ""}
                  </option>
                ))}
              </select>
            ) : (
              <span className="muted small">
                Add a character on <Link href="/characters">My characters</Link> to sign up.
              </span>
            )}
            <button type="button" className="rsvp-go small" disabled={pending || !characters.length} onClick={() => send("going")}>
              Going
            </button>
            <button type="button" className="secondary small" disabled={pending || !characters.length} onClick={() => send("tentative")}>
              Tentative
            </button>
            <button type="button" className="danger small" disabled={pending} onClick={() => send("declined")}>
              Not Going
            </button>
          </>
        )}
      </div>
      {result?.error ? <p className="msg error small">{result.error}</p> : null}
      {/* The level check: the signup counts either way, as in Discord. */}
      {mine && result?.levelNote ? (
        <p className="rsvp-note small">
          ℹ️ {result.levelNote} If the roster level is out of date, fix it on <Link href="/characters">My characters</Link>.
        </p>
      ) : null}
      {mine?.status === "going" && mine.waitlisted && result?.ok ? <p className="rsvp-note small">That role or the event is full. You move up to Going if a spot opens.</p> : null}
    </div>
  );
}
