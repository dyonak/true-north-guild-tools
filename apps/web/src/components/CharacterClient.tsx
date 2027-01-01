"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { renameCharacterAction, setSkillAction, updateCharacterAction } from "@/lib/character-actions";

type Option = { id: number; name: string };

function capitalizeAsTyped(el: HTMLInputElement) {
  const v = el.value;
  if (v && v[0] !== v[0]!.toUpperCase()) {
    const pos = el.selectionStart;
    el.value = v[0]!.toUpperCase() + v.slice(1);
    if (pos !== null) el.setSelectionRange(pos, pos);
  }
}

/**
 * First name and optional last name inputs. Each capitalizes its first letter
 * as you type (the game requires it). The two together are the character's name.
 */
export function CharacterNameInput({ first, last }: { first?: string; last?: string | null } = {}) {
  return (
    <>
      <label>
        First name
        <input
          name="name"
          defaultValue={first}
          required
          minLength={3}
          maxLength={32}
          pattern="[A-Za-z]+"
          title="Letters only: no spaces, numbers, or special characters"
          autoComplete="off"
          onChange={(e) => capitalizeAsTyped(e.currentTarget)}
        />
      </label>
      <label>
        Last name (optional)
        <input
          name="lastName"
          defaultValue={last ?? undefined}
          minLength={2}
          maxLength={32}
          pattern="[A-Za-z]+"
          title="The character's surname, if it has one. Letters only."
          autoComplete="off"
          onChange={(e) => capitalizeAsTyped(e.currentTarget)}
        />
      </label>
    </>
  );
}

/** "I am the original owner" checkbox; when unchecked, asks for the owner's Discord handle. */
export function OriginalOwnerField({ label }: { label: string }) {
  const [isOwner, setIsOwner] = useState(true);
  const ref = useRef<HTMLLabelElement>(null);
  useEffect(() => {
    // Follow the form's own reset (after a successful add) back to checked.
    const form = ref.current?.closest("form");
    const onReset = () => setIsOwner(true);
    form?.addEventListener("reset", onReset);
    return () => form?.removeEventListener("reset", onReset);
  }, []);
  return (
    <>
      <label ref={ref} className="check">
        <input
          type="checkbox"
          name="isOriginalOwner"
          checked={isOwner}
          onChange={(e) => setIsOwner(e.currentTarget.checked)}
        />
        {label}
      </label>
      {!isOwner ? (
        <label>
          Original owner&apos;s Discord handle
          <input name="originalOwner" required maxLength={64} placeholder="discord_handle" autoFocus />
        </label>
      ) : null}
    </>
  );
}

/**
 * The character's name as the card's heading, with a Rename link for whoever
 * can edit it: the link swaps the heading for first and last name boxes.
 */
export function CharacterNameHeading({ id, name, canEdit }: { id: number; name: string; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  if (!open) {
    return (
      <h3>
        {name}
        {canEdit ? (
          <>
            {" "}
            <button type="button" className="link small" title={`Change ${name}'s first or last name`} onClick={() => setOpen(true)}>
              Rename
            </button>
          </>
        ) : null}
      </h3>
    );
  }
  const [first = "", last] = name.split(" ");
  return (
    <form
      className="rename-char"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        const fd = new FormData(e.currentTarget);
        fd.set("id", String(id));
        startTransition(async () => {
          const r = await renameCharacterAction({}, fd);
          if (r.error) setError(r.error);
          else {
            setError(null);
            setOpen(false);
          }
        });
      }}
    >
      <div className="row">
        <CharacterNameInput first={first} last={last} />
      </div>
      <div className="row">
        <button type="submit" className="small" disabled={pending}>{pending ? "Saving…" : "Save name"}</button>
        <button type="button" className="link small" onClick={() => { setError(null); setOpen(false); }}>Cancel</button>
      </div>
      {error ? <p className="msg error" role="alert">{error}</p> : null}
    </form>
  );
}

type SaveState = { kind: "idle" | "saving" | "saved" | "error"; message?: string };

/** Level, class and race (plus officer-only fields) that save as soon as they change. */
export function CharacterAutoSave({
  id,
  level,
  classId,
  raceId,
  classes,
  races,
  officer,
}: {
  id: number;
  level: number | null;
  classId: number | null;
  raceId: number | null;
  classes: Option[];
  races: Option[];
  officer?: { memberId: string; members: { discordId: string; displayName: string }[]; originalOwner: string | null };
}) {
  const [state, setState] = useState<SaveState>({ kind: "idle" });
  const [, startTransition] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);

  function save(field: string, value: string) {
    const fd = new FormData();
    fd.set("id", String(id));
    fd.set(field, value);
    const mine = ++seq.current;
    setState({ kind: "saving" });
    startTransition(async () => {
      const r = await updateCharacterAction({}, fd);
      if (mine !== seq.current) return; // a newer save is in flight
      setState(r.error ? { kind: "error", message: r.error } : { kind: "saved" });
    });
  }

  function saveLater(field: string, value: string) {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => save(field, value), 600);
  }

  useEffect(() => {
    if (state.kind !== "saved") return;
    const t = setTimeout(() => setState({ kind: "idle" }), 2500);
    return () => clearTimeout(t);
  }, [state]);

  return (
    <div className="autosave">
      <div className="row core">
        <label>
          Level
          <input
            type="number"
            min={1}
            max={60}
            required
            defaultValue={level ?? ""}
            onChange={(e) => {
              const el = e.currentTarget;
              if (el.value && el.checkValidity()) saveLater("level", el.value);
            }}
          />
        </label>
        <Picker label="Class" value={classId} options={classes} onPick={(v) => save("classId", v)} />
        <Picker label="Race" value={raceId} options={races} onPick={(v) => save("raceId", v)} />
      </div>
      {officer ? (
        <div className="row" style={{ marginTop: "0.5rem" }}>
          <label>
            Current player
            <select defaultValue={officer.memberId} onChange={(e) => save("memberId", e.currentTarget.value)}>
              {officer.members.map((m) => (
                <option key={m.discordId} value={m.discordId}>{m.displayName}</option>
              ))}
            </select>
          </label>
          <label>
            Original owner (blank if current player)
            <input
              defaultValue={officer.originalOwner ?? ""}
              maxLength={64}
              placeholder="discord_handle"
              onBlur={(e) => {
                const v = e.currentTarget.value.trim();
                if (v !== (officer.originalOwner ?? "")) save("originalOwner", v);
              }}
            />
          </label>
        </div>
      ) : null}
      {state.kind === "error" ? <p className="msg error">{state.message}</p> : <SaveStatus state={state} />}
    </div>
  );
}

function Picker({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: number | null;
  options: Option[];
  onPick: (v: string) => void;
}) {
  return (
    <label>
      {label}
      <select required defaultValue={value ?? ""} onChange={(e) => onPick(e.currentTarget.value)}>
        {value === null ? (
          <option value="" disabled>
            Pick one
          </option>
        ) : null}
        {options.map((x) => (
          <option key={x.id} value={x.id}>{x.name}</option>
        ))}
      </select>
    </label>
  );
}

function SaveStatus({ state }: { state: SaveState }) {
  const text: Record<SaveState["kind"], ReactNode> = {
    idle: null,
    saving: "Saving…",
    saved: "✓ Saved",
    error: null,
  };
  return (
    <span className={`save-status ${state.kind}`} aria-live="polite">
      {text[state.kind]}
    </span>
  );
}

/** "Add skill" (or "Add key") button that reveals a one-row add form. */
export function AddSkillToggle({ children, label = "+ Add skill" }: { children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button type="button" className="secondary small" onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  }
  return (
    <div className="add-skill">
      {children}
      <button type="button" className="link small" onClick={() => setOpen(false)}>
        Done
      </button>
    </div>
  );
}

/**
 * A tradeskill's value shown as the number itself; clicking it opens a list of 1-300
 * with the current value selected, and picking one saves it.
 */
export function SkillValueSelect({
  characterId,
  skillId,
  skillName,
  value,
}: {
  characterId: number;
  skillId: number;
  skillName: string;
  value: number;
}) {
  const [shown, setShown] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  useEffect(() => setShown(value), [value]);
  return (
    <>
      <select
        className="skill-value"
        aria-label={`${skillName} value`}
        title={error ?? `Change ${skillName} value`}
        value={shown}
        disabled={pending}
        onChange={(e) => {
          const next = Number(e.currentTarget.value);
          const before = shown;
          setShown(next);
          setError(null);
          startTransition(async () => {
            const fd = new FormData();
            fd.set("id", String(characterId));
            fd.set("skillId", String(skillId));
            fd.set("value", String(next));
            const r = await setSkillAction({}, fd);
            if (r.error) {
              setShown(before);
              setError(r.error);
            }
          });
        }}
      >
        {/* Older entries can be 0; keep it listed so the number still shows. */}
        {value === 0 ? <option value={0}>0</option> : null}
        {Array.from({ length: 300 }, (_, i) => (
          <option key={i + 1} value={i + 1}>{i + 1}</option>
        ))}
      </select>
      {error ? <span className="msg error small" role="alert">{error}</span> : null}
    </>
  );
}
