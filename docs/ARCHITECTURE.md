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
- `computeAccess()` turns stored roles plus the config lists into an access level. Guild Leaders get officer rights; Guild Admins get system rights (backups, restore, settings) and officer rights only if they hold the Officer role.
- Roles are refreshed at web login (user OAuth token, `guilds.members.read`), live from bot gateway events, and by a daily full sync at 04:00 guild time. Each web request re-reads the stored roles, so losing a role takes effect immediately.
- Role history: a grant the system witnessed is dated; roles someone already held when first seen have an unknown start date. Time in guild is `guild_joined_at` (earliest known Applicant or Member date, from role history, the import, or an officer) or else the Discord server join date.
- A member with none of the four roles, or who left the server, is marked departed. Their characters and history stay. An officer can also mark someone departed; that sticks until their Discord roles change.

## Audit feed

`recordAudit()` inserts into `audit_log`. The bot polls for rows with no `posted_at` every 5 seconds and posts them to the audit channel, so web actions and Discord actions share one feed and nothing is lost while the bot is offline.

## Backups

- `pg_dump --format=custom` of everything except `backups`, `backup_jobs`, and `backup_state` (and their sequences). Leaving those out means a restore never rewinds the list of backups, the job that is running the restore, or the Google Drive connection.
- The web app queues jobs in `backup_jobs`; the worker claims them with `FOR UPDATE SKIP LOCKED`.
- Restore: take a `pre_restore` backup, then `pg_restore --clean --if-exists --single-transaction`. If anything fails the database is left as it was.
- Google Drive uses OAuth with the `drive.file` scope; the refresh token lives in `backup_state`.

## Data model

All tables are defined in `packages/db/src/schema.ts`. Phase 0 and 1 use members, role_history, classes, races, skills, characters, character_skills, audit_log, settings, backups, backup_jobs, backup_state, and import_rows. The later-phase tables (event_categories, mobs, event_templates, event_series, events, attendance, tracking_sessions, items, item_awards, dkp_ledger) exist but are unused. `dkp_ledger` has a trigger that rejects updates and deletes, so it can only be appended to.
