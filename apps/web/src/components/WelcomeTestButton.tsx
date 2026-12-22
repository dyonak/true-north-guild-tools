"use client";

import { useState, useTransition } from "react";

type Result = { ok?: string; error?: string };

/**
 * The Applicant welcome panel's Test button. It sits inside the Settings form,
 * so it calls its server action directly instead of submitting a form.
 */
export function WelcomeTestButton({ action }: { action: () => Promise<Result> }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<Result>({});
  return (
    <div>
      <button
        type="button"
        className="secondary"
        disabled={pending}
        onClick={() => start(async () => setResult(await action()))}
      >
        {pending ? "Working…" : "Test"}
      </button>
      {result.error ? <p className="msg error">{result.error}</p> : null}
      {result.ok ? <p className="msg ok">{result.ok}</p> : null}
    </div>
  );
}
