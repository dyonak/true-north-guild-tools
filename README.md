# True North Guild Tools

Roster, events, and DKP for the True North guild in Monsters & Memories: a Discord bot, a web app, and a Postgres database, all run with Docker Compose.

This release covers **Phase 0 (foundation)** and **Phase 1 (roster)** of the spec:

- Log in with Discord. Access comes from your Discord roles (Applicant, Member, Recruiter, Officer) plus the Guild Leader and Guild Admin lists in Admin > Settings.
- Roles are kept current at login, in real time by the bot, and by a daily sync. Role grants and removals are kept as role history. Members who lose their roles or leave are marked departed, never deleted.
- Characters with level, class, race, skills, keys (with wiki links; raid keys marked with crossed swords), and an informational original owner. Members manage their own characters; officers manage anyone's.
- Roster browsing with filters by name, class, race, level, and skill value ("Carpentry 150 or more").
- Officer pages for member records (guild join date, notes, departed), the class, race, and skill lists, the sign-up sheet import, and the audit log.
- Discord commands: `/character add | edit | remove | list`, `/character skill set | remove`, `/character key add | remove | list`, `/who`, and `/polarishelp` (command list; pick a category for details and examples).
- Every action, from Discord or the web, is stored in the audit log and posted to a private audit channel.
- Daily backups with a retention count, optional upload to Google Drive, backup on demand, download, upload, and restore (which always takes a fresh backup first and needs a typed confirmation).

The data model for later phases (mobs, events, attendance, tracking, items, DKP ledger) is already in the schema, so later phases add features without reshaping existing data.

## Setup

### 1. Create the Discord application

1. Go to <https://discord.com/developers/applications> and create an application.
2. **Bot** tab: reset and copy the token. Under *Privileged Gateway Intents*, turn on **Server Members Intent** (needed to see roles and joins). Also turn on **Message Content Intent** if you want item links posted in Discord read into the item list (Settings > Features > Item links from Discord); without it the bot still runs, it just skips that.
3. **OAuth2** tab: copy the Client ID and Client Secret. Add the redirect `https://YOUR-SITE/api/auth/callback/discord` (for local use: `http://localhost:3000/api/auth/callback/discord`).
4. Invite the bot with this URL (replace `CLIENT_ID`). It asks for View Channels, Send Messages, Embed Links, Read Message History, and slash commands:

   `https://discord.com/oauth2/authorize?client_id=CLIENT_ID&scope=bot+applications.commands&permissions=84992`

   For **events and signups** the bot also needs Manage Channels, Manage Roles (to make event channels bot-only), Manage Messages (to pin the panel), Create Public Threads, Send Messages in Threads, Manage Threads, and Create Events plus Manage Events (for the matching Discord event), and Mention @everyone (for `/batphone` and `/pop`). To invite with everything at once use `permissions=17927462153232`, or add those to the bot's role in Server Settings.
5. Make a private text channel for the audit feed and give the bot access to it.

### 2. Configure

```sh
cp config.example.yml config.yml        # then fill it in
echo "POSTGRES_PASSWORD=$(openssl rand -hex 16)" > .env
```

`config.yml` holds the Discord token and app credentials, the server ID and starting guild settings, and the backup schedule. Roles, Guild Leaders and Guild Admins, channels, time zone, and feature switches are managed in the web app's Admin > Settings tab. Turn on Developer Mode in Discord (Settings > Advanced) to copy IDs with a right click.

The app can serve many guilds (see "Guilds" in `docs/ARCHITECTURE.md`). The guild settings in `config.yml` (server ID, roles, leaders, admins, channels, time zone) belong to guild 1 and are copied into the database at every start while `discord.guildId` is set, until someone saves Admin > Settings; after that the database is the only source. Leave `platform.baseDomain` unset to run a single guild. To run as DKPHall (landing page and central login on dkphall.com, guild sites on subdomains and custom domains), follow `docs/DEPLOY-DKPHALL.md`.

### 3. Run

```sh
docker compose up -d --build
docker compose logs -f bot web
```

Open the web app on port 3000 (set `WEB_PORT` in `.env` to change it). Behind a reverse proxy, set `web.url` to the public address exactly as people type it, including `https://`: login redirects are built from it, not from what the container sees. On first start the bot registers its slash commands in your server and reads every member's roles.

### 4. Import the sign-up sheet

After the bot's first sync, an officer opens **Import** in the web app and uploads the Google Form responses exported as CSV (File > Download > Comma-separated values). Rows are matched to members by Discord handle. Review the unmatched rows, pick their member or skip them, then press Import.

## Backups

- A daily dump runs at `backups.time` and the newest `backups.retention` are kept in `./backups`.
- To copy backups to Google Drive, create an OAuth client (type *Web application*) in Google Cloud with the redirect URI `https://YOUR-SITE/api/drive/callback`, enter its ID and secret on the Backups page (or under `google:` in `config.yml`), then press **Connect Google Drive** on the Backups page. The app creates its own folder and only sees files it created.
- Moving to a new server: copy `docker-compose.yml`, `config.yml`, `.env`, and a backup file. Start the stack, upload the backup on the Backups page, and restore it.

## Development

Requirements: Node 22+, pnpm 10, and a local Postgres.

```sh
pnpm install
cp config.example.yml config.yml   # set database.url, or export DATABASE_URL
pnpm db:migrate
pnpm dev:web    # http://localhost:3000
pnpm dev:bot
pnpm dev:backup
pnpm test       # needs a database at TEST_DATABASE_URL (default postgres://truenorth:devpass@localhost:5432/truenorth_test)
pnpm typecheck
```

After changing `packages/db/src/schema.ts`, run `pnpm db:generate` to create a migration.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the pieces fit together.
