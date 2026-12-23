# Architecture

## Layout

```
apps/
  bot/       discord.js bot: slash commands, role sync, audit channel feed
  web/       Next.js app: Discord login (Auth.js), roster and officer pages
  backup/    worker: scheduled pg_dump, Google Drive upload, restore jobs
packages/
  config/    loads and validates config.yml (zod)
  db/        Drizzle schema, SQL migrations, seed catalog, connection
  core/      business rules shared by bot and web (access, roles, roster, import, audit)
```

The bot and the web app call the same functions in `packages/core`, so a rule (who can edit a character, how a role change is recorded) behaves the same wherever the action starts. Every write in `core` checks permissions from an `Actor` and records an audit entry in the same transaction.

## Guilds (multi-tenant)

One web app, one bot service, and one database serve every guild.

- `guilds` holds each guild: slug, name, Discord server, time zone, settings (roles, leaders, admins, channels), status, and plan. `guild_domains` lists custom domains such as truenorth.page; `guild_bots` holds a guild's own bot token, encrypted.
- Every guild-owned table has `guild_id`. Its default is `current_guild_id()`, the guild set for the transaction, and a row-level security policy on each table hides other guilds' rows.
- `withGuild(guildId, fn)` (packages/db) opens a transaction, sets the guild, and switches to the `tn_app` role, which row-level security applies to. All guild work runs inside it; `packages/core` never names a guild id. `platformDb()` is the unrestricted connection, used only to find guilds, for the bot's cross-guild audit feed, and for backups.
- The app role's grants are not part of backups (`--no-privileges`), so `ensureAppRole()` runs after every migration and every restore.
- The web app picks the guild from the Host header (`resolveHost`): with no `platform.baseDomain` every address is guild 1; otherwise the base domain is the DKPHall site, `<slug>.<base>` is that guild, and a verified custom domain is its guild. Sessions record the guild they were made on.
- Central login: with a base domain, Auth.js runs only on the platform site (`platform.url`). A guild site's login button goes to `<platform>/login?site=<host>`; after Discord login, `/api/handoff` there signs a 60-second, single-use ticket for that host (HMAC with `web.authSecret`), and the guild site's `/api/session/handoff` checks it, records its nonce in `login_tickets`, syncs roles, and sets its own session cookie. Platform sessions carry `platform: true` and never open a guild site; guild sessions carry `guildId`. A custom domain with `guild_domains.direct_login` (the domain in `web.url` gets it automatically) runs the Discord login itself instead; for that, Auth.js has no fixed AUTH_URL in multi-guild mode and takes the address from Host and X-Forwarded-Proto, and the auth route rebuilds the request URL from them. The platform site has the landing page and `/account` (your guilds; super admins see all).
- The bot runs one Discord connection per token: the shared bot from config.yml and each guild's own bot. The guild list is re-read every minute. Every connection registers the same command list (`apps/bot/src/commands/index.ts`), so a guild's own bot and the shared bot stay in feature parity.
- While config.yml still has `discord.guildId`, its guild settings are copied to guild 1 at every start (`syncLegacyConfig`), so a single-guild install needs no config changes. Once someone saves Admin > Settings (`settings.editedInWeb`), the copy stops and the database is the only source.
- Backups still cover the whole database. With more than one guild (base domain set), only `platform.superAdmins` can run or restore them.

## Services (docker-compose.yml)

| Service | What it does |
| --- | --- |
| `db` | PostgreSQL 17 with a named volume |
| `migrate` | Applies migrations and seeds the catalog once, then exits. The others wait for it. |
| `bot` | Discord gateway connection |
| `web` | Next.js on port 3000 |
| `backup` | Runs backup and restore jobs; mounts `./backups` (shared with `web` for download and upload) |

All services use one image built from the `Dockerfile` and read the same `config.yml`.

## Identity and access

- A member is a Discord user ID. `members.roles` mirrors the four guild roles.
- `computeAccess()` turns stored roles plus the guild's leader and admin lists into an access level. Guild Leaders get officer rights; Guild Admins get system rights (backups, restore, settings) and officer rights only if they hold the Officer role.
- Roles are refreshed at web login (user OAuth token, `guilds.members.read`), live from bot gateway events, and by a daily full sync at 04:00 guild time. Each web request re-reads the stored roles, so losing a role takes effect immediately.
- View as a role: officers and above can pick a lower role from the gear in the web header. A cookie holds the choice, and `getViewer()` swaps in `viewAsAccess()` for that request, so pages, server actions, and API routes all get the lower role's access. It only applies when the role is below the person's own (Guild Admin > Guild Leader > Officer > Recruiter > Member > Applicant). Changes made meanwhile are real and logged under their own name. Discord commands are not affected.
- Role history: a grant the system witnessed is dated; roles someone already held when first seen have an unknown start date. Time in guild is `guild_joined_at` (earliest known Applicant or Member date, from role history, the import, or an officer) or else the Discord server join date.
- A member with none of the four roles, or who left the server, is marked departed. Their characters and history stay. An officer can also mark someone departed; that sticks until their Discord roles change.

## Audit feed

`recordAudit()` inserts into `audit_log`. The bot polls for rows with no `posted_at` every 5 seconds and posts them to the audit channel, packing as many entries as fit into each message (Discord allows about five messages per five seconds per channel), so web actions and Discord actions share one feed and nothing is lost while the bot is offline.

## Discord rate limits

Discord's limits are per bot token, and refused calls (401, 403, 429) also count toward a per-IP invalid-request limit that bans the server for a while, so both apps avoid sending calls Discord would refuse.

- Web: every Discord REST call goes through `apps/web/src/lib/discord-rest.ts`. It tracks each route's bucket from Discord's headers and waits for a short reset instead of sending, retries a 429 once when the wait is short (a global 429 pauses that token), shares identical GETs already in flight, and throws `DiscordRateLimitError` with the wait when it's long. Reads many page views share are cached per guild with `DiscordCache`, which serves the last good value if a reload is refused: server roles (5 minutes, used by login and Settings) and channels (1 minute).
- Bot: discord.js queues around rate limits itself; `rateLimited` events are logged per connection. Guild activations (command registration and startup member sync) run one guild at a time per connection, and a guild whose server can't be reached is retried with backoff (1 minute doubling to 30). The role map is built from discord.js's gateway-fed role cache instead of a REST call on every role change. A missing audit channel is looked up again only every 10 minutes.

## Restarts

Any container (or the whole server) can stop at any moment without duplicating or losing anything:

- All state lives in Postgres (named volume `pgdata`) or `./backups`. The web app is stateless (JWT sessions, login tickets in the database); its caches are only in memory and refill.
- The bot's work is driven by database columns, not memory. Each Discord side effect is saved right after it happens: an event's channel id before its panel, the panel id before its thread, the synopsis flag before the channel is deleted. A restart part way through finishes the set instead of starting over. A new event channel carries `tn-event:<id>` in its topic and a Discord event links its channel, so one made just before a crash is found and reused.
- Messages that might be retried (panel, reminder, checkpoint notes, synopsis, audit feed) are sent with a Discord nonce, which makes Discord return the first message instead of posting a second one for a few minutes.
- The panel is only reposted when Discord says it was deleted (Unknown Message); any other error is retried.
- Attendance checkpoints that came due while the bot was offline are recorded as missed (nobody credited from voice) so members add themselves with My attendance; only the current checkpoint reads voice.
- The Interested DM is remembered per person and event in `event_interest_nudges`.
- A guild goes active only after its role map is loaded, so early member updates can't mark everyone departed.
- On SIGTERM the bot and backup worker finish the step or backup in progress (Compose runs them under `init` with a 30 s grace period). The backup worker removes half-written `.part` dumps, marks interrupted jobs failed, and takes the daily backup at start if it was down when one was due.

## Backups

- `pg_dump --format=custom` of everything except `backups`, `backup_jobs`, and `backup_state` (and their sequences). Leaving those out means a restore never rewinds the list of backups, the job that is running the restore, or the Google Drive connection.
- The web app queues jobs in `backup_jobs`; the worker claims them with `FOR UPDATE SKIP LOCKED`.
- Restore: take a `pre_restore` backup, then `pg_restore --clean --if-exists --single-transaction`. If anything fails the database is left as it was.
- Google Drive uses OAuth with the `drive.file` scope; the refresh token lives in `backup_state`.

## Data model

All tables are defined in `packages/db/src/schema.ts`. Phase 0 and 1 use members, role_history, classes, races, skills, characters, character_skills, audit_log, settings, backups, backup_jobs, backup_state, and import_rows. The later-phase tables (event_categories, mobs, event_templates, event_series, events, attendance, tracking_sessions, items, item_awards, dkp_ledger) exist but are unused. `dkp_ledger` has a trigger that rejects updates and deletes, so it can only be appended to.

## Events and signups

Behind the per-guild feature switch `features.events` (Off / Guild Admins only / Everyone, set in Admin > Settings). While it is "Guild Admins only", new events are `test_mode` and their channels go to the test category.

- Tables: `class_groups` (Tank/Healer/Crowd Control/DPS; `classes.group_id`), `event_templates` (event types: default `role_slots`, `signup_cap`), `event_series` (weekly repeat), `events`, `event_signups` (one per member per event; `waitlisted`, `forced`, `queued_at`), `event_ticks` and `tick_attendance` (voice checkpoints: idx 0 = On time, then hourly).
- Rules live in `packages/core/src/events.ts`. `rebalance` decides who is Going vs waitlisted (forced first, then queue order, within the cap and each role's allowed count) and reports promotions.
- Lifecycle: scheduled → live (at start; next week's event is created then) → closed → archived (`events.archiveDays` after start). Cancelled events lose their channel.
- The bot's `EventRunner` (apps/bot/src/events.ts) runs every 30 seconds per guild and asks `nextEventStep` what is due: create the channel (bot-only, pinned panel, discussion thread), send the reminder, start, take a voice checkpoint, delete the reminder (`reminder_message_id`) once the event is live, redraw the panel when `panel_dirty_at` is set, or archive (synopsis to the archive channel, then delete). The web only writes the database and marks the panel dirty.
- Pause, resume and end (`controlRaid`; panel buttons and `/event end`): a paused raid's hourly clock stands still (`checks_paused_at`), and finished pauses add up in `checks_paused_ms`, which moves the checks still to come (`checkDueAt`). `ended_at` stops the checks for good; when the last one was over 30 minutes ago (paused time left out) and the event isn't a Single Raid Event, ending also inserts one final hourly check with `voice_pending` set, which the bot reads like a kill. Neither moves the 24-hour close, and kills are still recorded.
- Panel buttons use custom ids `ev:<action>:<eventId>[:<extra>]`. The signup buttons are only there until the start time (`signupsOpen`); after that just My attendance stays, and `setSignup` refuses. Batphone events start right away, so they never take signups.
- Discord events: when `events.discordEvents` is on (and, for test events, `events.discordEventsForTests`), the bot also creates an external Discord scheduled event once the channel exists. It carries the cover image (`event_images`) and links to the channel. `discordEventStep` keeps it in step: edits clear `discord_event_synced_at` to trigger an update, start sets it Active, close/archive set it Completed, cancel sets it Cancelled. `discord_event_id = ''` means none (for example, deleted by hand). Discord can't disable Interested, so `GuildScheduledEventUserAdd` DMs people who aren't signed up a link to the channel. The Events calendar hides Discord events that mirror one of ours.
