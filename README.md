# DudiAri

An open-source, self-hosted calendar, day planner, notes, and wiki workspace in one app. It runs as a single Node 22 service with one SQLite file — no separate database, queue, or external broker to manage.

DudiAri is built to be forked and adapted to your own workflow, whether you edit it by hand or customize it with AI coding tools.

**[Latest release](https://github.com/chicenwangs/DudiAri/releases/latest)** · **[Docs map & glossary](docs/README.md)** · **[Release notes](docs/releases/README.md)** · **[Contributing](CONTRIBUTING.md)**

![Version](https://img.shields.io/github/v/release/chicenwangs/DudiAri) [![CI](https://github.com/chicenwangs/DudiAri/actions/workflows/ci.yml/badge.svg)](https://github.com/chicenwangs/DudiAri/actions/workflows/ci.yml)

> **Naming note:** DudiAri is the product and repository name (`chicenwangs/DudiAri`). For backwards compatibility with existing installs, the Docker image (`ghcr.io/chicenwangs/lifetracker`) and internal package metadata still use `lifetracker`.

---

![Month calendar with the day planner beside it](docs/images/home.png)

<p>
  <img src="docs/images/notes.png" alt="Notes and checklists in colours" width="68%">
  <img src="docs/images/phone-today.png" alt="Today on a phone" width="22%">
</p>

## Features

### Calendar and day planner

- **Month and week calendars** with colour-coded item types, status squares, and drag-and-drop.
- **Day planner** with 15-minute snapping, drag to create, move, and resize, midnight-crossing blocks, and an unscheduled tray.
- **Quick add** in one line: `Class tomorrow 3pm to 4pm /hobby /calendar` — type dates, times, types, destinations, and reminders instead of clicking through a long form.
- **Command palette** (`Ctrl+K` / `Cmd+K`) to jump to pages, notes, and items or run actions.
- **Undo** (`Ctrl+Z` / `Cmd+Z`) across planner, notes, pages, and databases.
- **Keyboard and screen-reader support:** drag actions have button equivalents, touch targets meet WCAG 2.2 minimums, and screens are checked with axe in light and dark themes.

### Repeating items

- Daily, weekly, monthly, and yearly recurrence rules with selected weekdays, intervals, end dates (`UNTIL`), and occurrence counts.
- Plain-language summaries (**Never / On date / After N**) without opening a separate rule editor.
- Editing a recurring item prompts for **This item / This and following / All items**, so changing one occurrence never silently rewrites the series.

### Notes, pages, and databases

- **Notes** with autosave, nested checklists, labels, binders, pinning, archive, trash, search, and attachments.
- **Pages** with a nested page tree, reorderable blocks, a `/` insert menu, inline formatting, internal links, tables, embedded databases, archive/trash, and a link graph.
- **Databases** with title, text, number, date, checkbox, select, multi-select, and URL properties; every record opens as its own page.
- **Unified search** across pages, notes, and planner items with access checks applied.

### Reminders and sharing

- Relative reminders (`1w`, `3d`, `2d`, `1d`, `2h`, `15min`) or exact times, with in-app actions (**Done**, **Snooze 10 min**, **Tomorrow**).
- Optional Web Push notifications using your own VAPID keys (outbound calls restricted to standard browser push services).
- Share calendars and pages with other registered users with view-only or edit access; revocation takes effect on the next request.
- Hidden item types appear as **Busy** to users who do not have permission to view their titles.
- Passwords are hashed with argon2id, sessions use HttpOnly cookies, and state-changing requests enforce Origin checks.

### Desktop, phone, and Android

- Responsive layout with a dedicated phone navigation bar and full desktop workspace.
- Installable PWA with a service worker and offline queue for edits and quick adds.
- Light, dark, and automatic themes, editable schedule hours, per-user timezone, and 12/24-hour clocks.
- Optional Capacitor 8 Android shell in [`mobile/`](mobile/README.md) with six home-screen widgets, exact-alarm reminders (no Firebase required), and an in-app updater.

---

## Quick start: Docker Compose

You need Docker Engine with the Compose plugin.

```bash
sudo mkdir -p /opt/dudi-ari && sudo chown "$USER" /opt/dudi-ari && cd /opt/dudi-ari
curl -L -o deploy.tar.gz \
  https://github.com/chicenwangs/DudiAri/releases/download/v4.4.0/deploy-v4.4.0.tar.gz
tar -xzf deploy.tar.gz
cp .env.example .env && chmod 600 .env
mkdir -p data && sudo chown -R 1000:1000 data && sudo chmod 700 data   # container runs as uid 1000
```

Configure `.env` (all values are validated at boot by [`app/src/lib/server/env.ts`](app/src/lib/server/env.ts)):

| Variable             | Required                | Notes                                                                                                      |
| -------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| `APP_VERSION`        | Yes                     | Release tag without `v`, e.g. `4.4.0`.                                                                     |
| `ORIGIN`             | Yes                     | Exact browser origin (scheme + host + optional port), lowercase, **no trailing slash** or path.            |
| `APP_SECRET`         | Yes                     | 32+ random characters. Generate with `openssl rand -base64 48`.                                            |
| `SETUP_TOKEN`        | First run only          | 20+ random characters to unlock `/setup`. Remove and restart after creating the first account.             |
| `TZ`                 | No                      | Default timezone, e.g. `UTC` or `Asia/Kuala_Lumpur`.                                                       |
| `ADDRESS_HEADER`     | Yes for prod `https://` | Client IP header from your reverse proxy/tunnel (e.g. `CF-Connecting-IP`). Leave empty for plain HTTP LAN. |
| `VAPID_*`            | No                      | Optional Web Push (`VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` must be set together, plus `VAPID_SUBJECT`). |
| `UPLOAD_DIR`         | No                      | Defaults to `uploads/` next to `DATABASE_PATH`.                                                            |
| `MAX_UPLOAD_BYTES`   | No                      | Per-file upload limit in bytes (default 25 MiB).                                                           |
| `UPLOAD_QUOTA_BYTES` | No                      | Per-user upload quota in bytes (default 2 GiB).                                                            |
| `JOBS_ENABLED`       | No                      | `true` (default) or `false` to disable the in-process reminder scheduler.                                  |

- **Local network test (HTTP):** leave `ADDRESS_HEADER` empty, set `ORIGIN=http://<server-ip>:3000`, uncomment the `ports:` section in `compose.yaml`, and run `docker compose up -d`.
- **Behind Cloudflare Tunnel (HTTPS):** keep `ports:` commented, set `ADDRESS_HEADER=CF-Connecting-IP`, create `tunnel.env` (`cp tunnel.env.example tunnel.env && chmod 600 tunnel.env`) with your `TUNNEL_TOKEN`, and run:

```bash
docker compose --profile tunnel up -d
```

Open your `ORIGIN` URL, visit `/setup`, enter `SETUP_TOKEN`, and create the first account. Then remove `SETUP_TOKEN` from `.env` and restart the container.

Verify health at `GET /healthz` — it returns JSON including `"ok":true`, `"db":true`, `"version":"4.4.0"`, `"jobs"`, and `"reminderBacklog"`.

To upgrade: run `sudo ./backup.sh`, update `APP_VERSION` in `.env`, then run `docker compose pull app && docker compose up -d app`. See [`docs/SERVICE-HANDOFF.md`](docs/SERVICE-HANDOFF.md) for backup, restore, and rollback details.

---

## Quick start: Run from source

Requires **Node 22** (`>=22 <23`).

```bash
git clone https://github.com/chicenwangs/DudiAri.git
cd DudiAri
mkdir -p data/seed
cp .env.example app/.env
```

Generate random values for `APP_SECRET` (32+ chars) and `SETUP_TOKEN` (20+ chars):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Install dependencies and start the dev server:

```bash
cd app
npm ci
npm run dev
```

Open `http://localhost:5173`. Database migrations run automatically on boot. To load sample phone-friendly dev data into a separate throwaway database (`../data/phone-dev.db`), run `npm run db:seed:phone`.

### Common commands (from `app/`)

| Command                  | What it does                                                 |
| ------------------------ | ------------------------------------------------------------ |
| `npm run dev`            | Start the Vite dev server (`http://localhost:5173`)          |
| `npm run build`          | Build the production SvelteKit Node server                   |
| `npm run start`          | Run the built server (`node --env-file=.env build`)          |
| `npm run check`          | Run `svelte-kit sync` and `svelte-check` TypeScript checks   |
| `npm run lint`           | Check formatting and linting (`prettier --check` + `eslint`) |
| `npm run format`         | Format code with Prettier                                    |
| `npm run db:generate`    | Generate a new Drizzle SQL migration                         |
| `npm run db:seed`        | Import seed data (`-- --owner <username> [--dir <path>]`)    |
| `npm run db:seed:phone`  | Seed sample data into a fresh `../data/phone-dev.db`         |
| `npm run reset-password` | Reset a user password from the CLI                           |
| `npm run test:unit`      | Run Vitest unit tests                                        |
| `npm run test:e2e`       | Run Playwright desktop end-to-end tests                      |
| `npm run test:e2e:phone` | Run Playwright phone and landscape end-to-end tests          |

### Android shell (optional)

Requires JDK 21 and the Android SDK. Set your own server URL in `mobile/capacitor.config.json` and `mobile/android/app/src/main/res/values/strings.xml`, then:

```bash
cd mobile
npm ci
npx cap sync android
cd android && ./gradlew assembleDebug
```

See [`mobile/README.md`](mobile/README.md) for signing, release, and emulator instructions.

---

## Project layout

| Path                 | What it contains                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| `app/`               | SvelteKit app: calendar, planner, quick add, notes, pages, databases, reminders, sharing, PWA.    |
| `mobile/`            | Capacitor 8 Android shell: widgets, exact-alarm reminders, system-bar theming, and updater.       |
| `deploy/`            | Production Docker Compose file, `.env.example`, `backup.sh`, and `restore.sh`.                    |
| `docs/`              | Guides, architecture decisions, release notes, and historical specs ([docs map](docs/README.md)). |
| `scripts/`           | Helper scripts (e.g. raw Notion export transformation).                                           |
| `.github/workflows/` | CI (`ci.yml`) and tagged release pipeline (`release.yml`).                                        |

All user data lives under `data/`, which is gitignored. Never commit it.

---

## Documentation and community

- **[Docs map & glossary](docs/README.md)** — index of current docs, historical archives, and key terms.
- **[Release notes](docs/releases/README.md)** — human-readable release history and note format.
- **[Deployment guide](docs/DEPLOYMENT.md)** — local development, image builds, and updater contract.
- **[Operations guide](docs/SERVICE-HANDOFF.md)** — deploy, upgrade, rollback, backup, and recovery.
- **[GitHub repository](https://github.com/chicenwangs/DudiAri)** — issues, discussions, releases, and source code.
- **[Contributing](CONTRIBUTING.md)** — how to fork, set up sample data, run checks, and submit changes.
- **[License](LICENSE)** · **[Trademark](TRADEMARK.md)** — MIT code license and DudiAri name/logo notice.
