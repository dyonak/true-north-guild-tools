/** Who a page is restricted to. Officer = yellow lock, Guild Leader & Admin = red lock. */
export type LockLevel = "officer" | "leader";

export const LOCK_TEXT: Record<LockLevel, string> = {
  officer: "Officer only",
  leader: "Guild Leader & Admin only",
};

export function Lock({ level }: { level: LockLevel }) {
  return (
    <svg className={`lock ${level}`} viewBox="0 0 16 16" width="12" height="12" role="img" aria-label={LOCK_TEXT[level]}>
      <title>{LOCK_TEXT[level]}</title>
      <path
        fill="currentColor"
        d="M8 1a3.5 3.5 0 0 0-3.5 3.5V7H4a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V8a1 1 0 0 0-1-1h-.5V4.5A3.5 3.5 0 0 0 8 1Zm2 6H6V4.5a2 2 0 1 1 4 0V7Z"
      />
    </svg>
  );
}
