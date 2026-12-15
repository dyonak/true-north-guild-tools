/** "2 years, 3 months", "5 months", "12 days", "today". */
export function durationSince(start: Date | null | undefined, now = new Date()): string {
  if (!start) return "unknown";
  let months = (now.getUTCFullYear() - start.getUTCFullYear()) * 12 + (now.getUTCMonth() - start.getUTCMonth());
  if (now.getUTCDate() < start.getUTCDate()) months -= 1;
  if (months >= 1) {
    const years = Math.floor(months / 12);
    const rem = months % 12;
    const parts = [];
    if (years) parts.push(`${years} year${years === 1 ? "" : "s"}`);
    if (rem) parts.push(`${rem} month${rem === 1 ? "" : "s"}`);
    return parts.join(", ");
  }
  const days = Math.floor((now.getTime() - start.getTime()) / 86_400_000);
  if (days <= 0) return "today";
  return `${days} day${days === 1 ? "" : "s"}`;
}

/** "3 minutes ago", "2 hours ago", "4 days ago", "never". */
export function timeAgo(when: Date | null | undefined, now = new Date()): string {
  if (!when) return "never";
  const s = Math.max(0, Math.floor((now.getTime() - when.getTime()) / 1000));
  const units: [number, string][] = [
    [86_400 * 365, "year"],
    [86_400 * 30, "month"],
    [86_400, "day"],
    [3600, "hour"],
    [60, "minute"],
  ];
  for (const [size, name] of units) {
    if (s >= size) {
      const n = Math.floor(s / size);
      return `${n} ${name}${n === 1 ? "" : "s"} ago`;
    }
  }
  return "just now";
}

export function formatDate(d: Date | null | undefined, timeZone: string): string {
  if (!d) return "—";
  return new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "short", day: "numeric" }).format(d);
}

export function formatDateTime(d: Date | null | undefined, timeZone: string): string {
  if (!d) return "—";
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(d);
}
