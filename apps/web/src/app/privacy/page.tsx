import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { loadConfig } from "@tn/config";
import { LegalPage } from "@/components/Legal";
import { getSite } from "@/lib/site";

export const metadata: Metadata = { title: "Privacy Policy" };

/**
 * Public privacy policy for a guild's site. Google's OAuth branding page links
 * here, so it must stay reachable without logging in and keep this address.
 * Keep the wording in step with what the code collects, stores and sends.
 */
export default async function PrivacyPage() {
  const site = await getSite();
  if (site.kind !== "guild") notFound();
  const name = site.guild.name;
  const keep = loadConfig().backups.retention;
  return (
    <LegalPage title="Privacy Policy">
      <p>
        {name} Guild Tools is the private website and Discord bot of the {name} guild in Monsters &amp; Memories. It keeps
        the guild&apos;s roster, event schedule, raid attendance, DKP and item history. It is run by the guild&apos;s
        leaders for the guild&apos;s own members. This page explains what information it holds, where that information
        comes from, and who it is shared with.
      </p>

      <h2>Who this covers</h2>
      <p>
        People who hold a guild role in the {name} Discord server (for example Applicant or Member), and anyone who logs
        in to this site. The bot keeps the roster in step with those Discord roles, so the roster can list you before you
        have ever logged in here.
      </p>

      <h2>Information we hold</h2>
      <ul>
        <li>
          <strong>From Discord.</strong> Your Discord user ID, username, server nickname or display name, avatar, the
          guild roles you hold and when they changed, when you joined the server, and whether you are still in it. When
          you log in, Discord asks you to share who you are and your membership of the guild&apos;s server. We do not ask
          for your Discord email address, and we never see your Discord password.
        </li>
        <li>
          <strong>Activity in the guild&apos;s Discord server.</strong> The time of your most recent message, shown to
          the guild as &quot;last seen&quot;. The bot also reads messages in the server to find in-game item links and
          saves the item, not your message. During a raid, the bot records who is in the raid&apos;s voice channel at
          each attendance check. Commands you give the bot and buttons you press, such as event sign-ups, are saved.
        </li>
        <li>
          <strong>What you or officers enter.</strong> Your characters (name, class, race, level, tradeskills and keys),
          event sign-ups, attendance, DKP earned and spent, items you won or bid on, mob timers you tracked or reported,
          and officer notes on your member record.
        </li>
        <li>
          <strong>Audit log.</strong> Every change made on the site or through the bot is logged with who made it and
          when. Officers can read the log, and it is posted to a private officer channel in Discord.
        </li>
        <li>
          <strong>Cookies.</strong> A login cookie keeps you signed in for up to 30 days. A few short-lived cookies
          support logging in and site features. We do not use advertising or analytics cookies.
        </li>
      </ul>

      <h2>How we use it</h2>
      <p>
        Only to run the guild: showing the roster, scheduling events, recording attendance, awarding and spending DKP,
        recording loot, and keeping an audit trail. The bot may send you direct messages about guild business, such as a
        welcome message when you become an Applicant or a reminder about an event you showed interest in. We do not sell
        your information, show ads, or use it for anything unrelated to the guild.
      </p>

      <h2>Who can see it</h2>
      <p>
        Guild members who are logged in can see the roster, characters, events, attendance, DKP and item history.
        Officers and guild leaders can also see officer notes, the audit log and admin tools. People who are not in the
        guild see only the login page, this policy and the terms.
      </p>

      <h2>Who we share it with</h2>
      <ul>
        <li>
          <strong>Discord.</strong> The bot posts event, timer, DKP and audit information into the guild&apos;s Discord
          server, where Discord&apos;s own privacy policy applies.
        </li>
        <li>
          <strong>Google Drive.</strong> If a guild administrator turns on off-site backups, a copy of each database
          backup is uploaded to a folder in that administrator&apos;s own Google Drive. See the next section.
        </li>
        <li>
          <strong>Hosting.</strong> The site and its database run on a server managed by the guild&apos;s administrator.
        </li>
      </ul>
      <p>We do not share your information with anyone else unless the law requires it.</p>

      <h2 id="google">Google user data</h2>
      <p>
        Only a guild administrator who connects Google Drive for backups signs in with Google. Ordinary members are never
        asked to. For that administrator:
      </p>
      <ul>
        <li>
          <strong>What we access.</strong> The Google account&apos;s email address, and the files and folders this app
          itself creates in that Drive (Google&apos;s <code>drive.file</code> permission). The app cannot see, read or
          change any other file in the Drive.
        </li>
        <li>
          <strong>How we use it.</strong> To create one backup folder, upload database backup files to it, list those
          backups on the Backups page, download one when an administrator restores it, and delete backups that are past
          the retention limit. The email address is shown on the Backups page and in the audit log, which is also
          posted to the guild&apos;s private officer channel in Discord, so administrators know which account holds the
          backups.
        </li>
        <li>
          <strong>What we store.</strong> The email address, the backup folder&apos;s ID, and the access token Google
          issues so that nightly backups can upload without someone signing in each time. These stay in the site&apos;s
          database on the guild&apos;s server and are left out of the backup files.
        </li>
        <li>
          <strong>Sharing.</strong> Apart from that audit entry, we do not share, sell or transfer Google user data
          to anyone, and we do not use it for advertising or to train AI models.
        </li>
        <li>
          <strong>Removing access.</strong> An administrator can choose Disconnect on the Backups page, which deletes
          the stored token, or remove the app at{" "}
          <a href="https://myaccount.google.com/connections">myaccount.google.com/connections</a>. Backup files already
          in the Drive stay there until the account owner deletes them.
        </li>
      </ul>
      <p>
        Our use of information received from Google APIs follows the{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy">
          Google API Services User Data Policy
        </a>
        , including its Limited Use requirements.
      </p>

      <h2>Backups and how long we keep things</h2>
      <p>
        The database is backed up every day. The newest {keep} backups are kept on the guild&apos;s server and, when
        Google Drive is connected, in the administrator&apos;s Drive. Older ones are deleted. Backups contain the same
        roster, event and DKP information described above.
      </p>
      <p>
        Roster, attendance, DKP and audit records are kept for as long as the guild uses this site, including after a
        member leaves, because DKP and loot history depend on them. Members who leave are marked as departed.
      </p>

      <h2>Your choices</h2>
      <p>
        You can add, change or remove your own characters at any time. To ask what we hold about you, to correct it, or
        to have your information removed, contact a guild leader. Removing your information also removes your DKP and
        attendance history. A removed record can remain in existing backups until those backups are replaced.
      </p>

      <h2>Children</h2>
      <p>
        This site is for people who are old enough to use Discord under Discord&apos;s terms, which is at least 13 and
        higher in some countries. We do not knowingly hold information about anyone younger.
      </p>

      <h2>Changes</h2>
      <p>If this policy changes, the new version is posted here with a new date.</p>

      <h2>Contact</h2>
      <p>
        Questions and requests go to a {name} guild leader or officer in the guild&apos;s Discord server. See also our{" "}
        <Link href="/terms">Terms of Service</Link>.
      </p>
    </LegalPage>
  );
}
