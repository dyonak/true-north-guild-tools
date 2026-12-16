"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Lock, LOCK_TEXT, type LockLevel } from "./Lock";

/** A nav or tab link that highlights when its section is open and shows a lock for restricted pages. */
export function NavLink({
  href,
  match,
  lock,
  className,
  children,
}: {
  href: string;
  /** Path prefixes that count as "this tab is open". Defaults to href. */
  match?: string[];
  lock?: LockLevel;
  className?: string;
  children: React.ReactNode;
}) {
  const path = usePathname();
  const active = (match ?? [href]).some((m) => path === m || path.startsWith(`${m}/`));
  return (
    <Link
      href={href}
      className={[className, active ? "active" : ""].filter(Boolean).join(" ") || undefined}
      aria-current={active ? "page" : undefined}
      title={lock ? LOCK_TEXT[lock] : undefined}
    >
      {children}
      {lock ? <Lock level={lock} /> : null}
    </Link>
  );
}
