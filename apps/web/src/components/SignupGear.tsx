"use client";

import { startTransition, useActionState, useEffect, useRef } from "react";
import { signupOfficerAction } from "@/app/schedule/actions";
import { GearIcon } from "./icons";

/** Officers: change someone's role on an event, hold them a spot, or remove their signup. */
export function SignupGear({
  signup,
  roles,
}: {
  signup: { id: number; name: string; going: boolean; groupId: number | null; forced: boolean };
  roles: { id: number; name: string }[];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, action, pending] = useActionState(signupOfficerAction, {});
  useEffect(() => {
    if (state.ok) dialog.current?.close();
  }, [state.at, state.ok]);
  const run = (op: string) => {
    const fd = new FormData();
    fd.set("signupId", String(signup.id));
    fd.set("op", op);
    startTransition(() => action(fd));
  };
  return (
    <>
      <button type="button" className="icon-button" aria-label={`Change ${signup.name}'s signup`} title="Change signup" onClick={() => dialog.current?.showModal()}>
        <GearIcon size={14} />
      </button>
      <dialog ref={dialog} className="modal signup-modal">
        <form action={action}>
          <h3 style={{ marginTop: 0 }}>{signup.name}</h3>
          <input type="hidden" name="signupId" value={signup.id} />
          {signup.going ? (
            <>
              <label>
                Role
                <select name="groupId" defaultValue={signup.groupId ?? ""} key={signup.groupId}>
                  <option value="">No role</option>
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
              <p className="muted small">{signup.forced ? "They hold a guaranteed spot." : "A guaranteed spot keeps them in even past a full role or the cap."}</p>
            </>
          ) : null}
          {state.error ? <p className="msg error">{state.error}</p> : null}
          <div className="modal-actions">
            <button type="button" className="danger small" disabled={pending} onClick={() => window.confirm(`Remove ${signup.name}'s signup?`) && run("remove")}>
              Remove signup
            </button>
            {signup.going ? (
              <button type="button" className="secondary small" disabled={pending} onClick={() => run(signup.forced ? "unplace" : "place")}>
                {signup.forced ? "Undo guaranteed spot" : "Guarantee a spot"}
              </button>
            ) : null}
            <span className="spacer" />
            <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            {signup.going ? <button disabled={pending}>{pending ? "Saving…" : "Save role"}</button> : null}
          </div>
        </form>
      </dialog>
    </>
  );
}
