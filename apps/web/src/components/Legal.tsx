import Link from "next/link";

/** Date shown on the privacy policy and terms. Change it whenever their wording changes. */
export const LEGAL_UPDATED = "December 26, 2026";

/** Shared frame for the public privacy policy and terms pages. */
export function LegalPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <article className="legal">
      <h1>{title}</h1>
      <p className="muted">Last updated {LEGAL_UPDATED}</p>
      {children}
    </article>
  );
}

/** Links every visitor can reach, signed in or not. */
export function SiteFooter() {
  return (
    <footer className="site-footer">
      <Link href="/privacy">Privacy Policy</Link>
      <span aria-hidden="true">·</span>
      <Link href="/terms">Terms of Service</Link>
    </footer>
  );
}
