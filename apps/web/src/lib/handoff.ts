import "server-only";

/** A Host value as typed in a URL: letters, digits, dots, dashes, optional port. */
export function cleanSiteHost(raw: string | null | undefined): string | null {
  const v = raw?.trim().toLowerCase() ?? "";
  return /^[a-z0-9.-]{1,253}(:\d{1,5})?$/.test(v) ? v : null;
}

/** Only same-site paths, never another origin ("//evil.example" or "https:..."). */
export function safeNext(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return "/";
  return raw;
}

/** A redirect with a relative Location, so it stays on the address the browser used. */
export function redirectTo(location: string, status = 303) {
  return new Response(null, { status, headers: { Location: location, "Cache-Control": "no-store" } });
}
