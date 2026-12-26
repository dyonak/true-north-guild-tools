import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LegalPage } from "@/components/Legal";
import { getSite } from "@/lib/site";

export const metadata: Metadata = { title: "Terms of Service" };

/**
 * Public terms for a guild's site. Google's OAuth branding page links here, so
 * it must stay reachable without logging in and keep this address.
 */
export default async function TermsPage() {
  const site = await getSite();
  if (site.kind !== "guild") notFound();
  const name = site.guild.name;
  return (
    <LegalPage title="Terms of Service">
      <p>
        {name} Guild Tools is the private website and Discord bot of the {name} guild in Monsters &amp; Memories. It is
        run by the guild&apos;s leaders, free of charge, for the guild&apos;s own members. By logging in or using the
        bot, you agree to these terms.
      </p>

      <h2>Who may use it</h2>
      <p>
        You need a Discord account and a guild role in the {name} Discord server. Access follows your Discord roles: if
        you lose your guild roles or leave the server, your access ends. Guild leaders may remove anyone&apos;s access at
        any time.
      </p>

      <h2>Your account</h2>
      <p>
        You log in with Discord. You are responsible for your Discord account and for what is done here with it. You must
        follow Discord&apos;s own terms when you use the bot or log in.
      </p>

      <h2>Acceptable use</h2>
      <ul>
        <li>Enter accurate information about your characters, sign-ups and attendance.</li>
        <li>Do not use another person&apos;s account, or try to reach pages or tools your role does not allow.</li>
        <li>Do not try to break, overload, scrape or interfere with the site or the bot.</li>
        <li>Do not copy other members&apos; information out of the site for use outside the guild.</li>
        <li>Follow the guild&apos;s rules and its officers&apos; decisions.</li>
      </ul>

      <h2>DKP and guild records</h2>
      <p>
        DKP, attendance and loot records are the guild&apos;s own bookkeeping. They have no cash value, cannot be sold or
        transferred outside the guild&apos;s rules, and are not in-game currency. Officers may correct or adjust them,
        and the guild may change its DKP rules, including decay. If you think a record is wrong, raise it with an
        officer.
      </p>

      <h2>What you add</h2>
      <p>
        You keep ownership of what you enter. You allow the guild to store it and show it to guild members and officers
        as described in the <Link href="/privacy">Privacy Policy</Link>.
      </p>

      <h2>No affiliation</h2>
      <p>
        This is an independent, fan-run tool. It is not affiliated with, endorsed by or sponsored by the makers of Monsters
        &amp; Memories, or by Discord or Google. Game names and item names belong to their owners.
      </p>

      <h2>No warranty</h2>
      <p>
        The site and bot are provided as they are, by volunteers, with no promise that they will always be available,
        correct or free of errors. Data is backed up, but records can still be lost or wrong. To the extent the law
        allows, the guild and the people who run this site are not liable for any loss that comes from using it.
      </p>

      <h2>Changes and closing</h2>
      <p>
        These terms may change. The new version is posted here with a new date, and continuing to use the site means you
        accept it. The guild may change or shut down the site or the bot at any time.
      </p>

      <h2>Contact</h2>
      <p>Questions go to a {name} guild leader or officer in the guild&apos;s Discord server.</p>
    </LegalPage>
  );
}
