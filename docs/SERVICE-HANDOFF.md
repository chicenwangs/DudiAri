# Life Tracker planner — service handoff (for the deploy / ops side)

You run this service. You do not need the source code or its history. Everything to deploy, operate, upgrade, roll back and recover it is here plus the files in `deploy/` (also attached to every GitHub Release).

**State:** latest release = **v4.4.0** (2026-12-29, migration 0015, one new column; v4.3.0 before it: schema 0014, going back to v4.2.1 needs no restore, but 4.2.1 cannot show pages that have columns). **v4.2.0** (2026-12-28) brought migrations **0013 + 0014** (to go back to v4.1.1, restore the backup from before the update; never start it on the new database). Before it: **v4.1.1** (schema 0012). v3 adds the Android app, repeating items, reminder actions and offline; migrations 0009 + 0010 (§5). v3.1.x adds no migration. v4.0.0 adds migrations **0011 + 0012**, a public ICS feed, the daily digest and an Android-only microphone permission (§5, §8). v4.1.0 moves automatic pre-migrate backups to `data/pre-migrate/` and updates `restore.sh` rollback handling (§5).

Owner: Jeremy (`chicenwangs`). Target: Ubuntu homelab, Docker Compose, public at `https://planner.example.org` through a Cloudflare Tunnel. Learning goal: run it the way a company ops team would.

## 1. What it is

- Web app: personal calendar + day planner. Users sign up, plan their days, and can share a read-only view of their calendar with each other by swapping codes.
- One container (Node 22, SvelteKit server) + one SQLite file. No other database, no cache, no queue. **v2: one kind of outbound call** - Web Push to the browsers' push services over HTTPS 443 (`*.notify.windows.com`, `fcm.googleapis.com`, `*.push.apple.com`, `updates.push.services.mozilla.com`), only when VAPID keys are set (D-23). The app refuses any other push host (no requests to URLs a user picks). Link previews stay off. **v4 (card 12):** the reminder tick also sends one **daily agenda digest** push per user per local day through the same allowlist (title = "4 items · 2 blocks · first 09:00", route `/today`, no body); no new outbound host, no new env var, and turning `digest_time` off, turning `notify_planner` off, or a day with nothing on stops it.
- Public routes, no login: `GET /healthz` (ops health, nothing private) and `GET /cal/<token>.ics` (v4, card 07: one user's read-only calendar feed). The feed token is a random 256-bit URL segment; the DB stores only its SHA-256, the Settings page shows the URL once (Rotate / Turn off), and every bad or rotated token gets the same `404 {}`. It is rate-limited per client IP (120 requests per 15-minute window, every request counts, over = `429`), makes no outbound call, needs no env var, and sends `Cache-Control: private, max-age=300`. Calendar apps re-fetch on their own schedule; 5 minutes is the minimum freshness, not a promise of instant sync. Disabling an account revokes its feed (the stored hash is cleared and the route answers `404`); the app's service worker never caches `/cal/`.
- Expected load: a handful of users. One replica only (SQLite = one writer). Do not scale horizontally.
- Second container `cloudflared` publishes it. No inbound ports on the router.

```
browser ──https──> Cloudflare edge ──tunnel──> cloudflared ──http:3000──> app ──> /app/data/app.db
```

## 2. Artifact

| | |
|---|---|
| Image | `ghcr.io/chicenwangs/lifetracker:<version>` (public, no login needed; the updater relies on that. The name stays `lifetracker`) |
| Tags | `1.0.0` (exact, use this), `1.0` (moving minor), `sha-<short>` (exact commit). No `latest`. |
| Versioning | SemVer. PATCH = fixes, MINOR = features, MAJOR = breaking (read the release notes). |
| Release page | `github.com/chicenwangs/DudiAri/releases`: notes + this file + `deploy-vX.Y.Z.tar.gz` (flat: `compose.yaml`, `.env.example`, `tunnel.env.example`, `backup.sh`, `restore.sh`, this file). |
| How a release is made | Dev pushes tag `vX.Y.Z` → GitHub Actions runs lint, type check, unit, desktop + phone e2e tests (and a CI Android build) → builds the image → pushes to GHCR → creates the Release. A red pipeline = no image. |
| Contents | Built app, prod `node_modules`, SQL migrations, `scripts/reset-password.mjs`. **No personal data, no secrets.** |

## 3. Runtime contract

| Item | Value |
|---|---|
| Port | 3000/tcp, HTTP only (TLS ends at Cloudflare) |
| User | `node` uid 1000. The data folder on the host must be owned by 1000:1000. |
| Filesystem | Read-only root in compose. Writable: `/app/data` (volume), `/tmp` (tmpfs). |
| State | `/app/data/app.db` (+ `-wal`, `-shm` while running). `/app/data/seed/` = optional Notion import input. `/app/data/backups/` = from `backup.sh`. **v2:** `/app/data/uploads/` = attached files (`<2 chars>/<key>`, temp files in `uploads/.tmp/`). Back it up with the DB. |
| Health | `GET /healthz` → `200 {"ok":true,"db":true,"version":"…","jobs":true,"reminderBacklog":0}`; 503 if the DB is unusable. A backlog that keeps growing = the runner is stuck (check logs for `[job]`). No auth. Image HEALTHCHECK every 30 s. |
| Start | Runs DB migrations on boot (forward only), then listens. Logs `[boot] v<version> db ready, origin=…, secureCookies=…, proxyHeader=…`. Bad env = exits with `Bad env:` lines, no partial start. |
| Stop | SIGTERM → finishes in-flight requests (30 s) → waits for a running reminder send (11 s) → closes DB (`[shutdown] db closed`). `init: true`, `stop_grace_period: 45s` in compose. |
| Logs | stdout/stderr, plain lines. Errors: `[error] <status> <method> <path>: <message>`. Never logs bodies, cookies, passwords or tokens. json-file driver, 10 MB × 3. |
| Timezone | `TZ=Asia/Kuala_Lumpur` (app also stores per-user tz). |

### Environment variables (`.env` next to `compose.yaml`, `chmod 600`)

| Var | Required | Example / rule |
|---|---|---|
| `APP_VERSION` | yes (compose) | `1.0.0`. The image tag. Change to upgrade/roll back. |
| `ORIGIN` | yes | `https://planner.example.org`. Must equal the browser URL exactly (scheme, host, port). No trailing slash. https → cookies get `Secure` + `__Host-` prefix. |
| `APP_SECRET` | yes | ≥ 32 chars, `openssl rand -base64 48`. HMAC key for share codes, invite codes, busy ids. Rotating it voids unused codes only (sessions and passwords survive). Store in a password manager. |
| `SETUP_TOKEN` | first run only | Random string, 20+ chars (shorter = app won't start). `/setup` (create admin) needs it. Sign-up stays closed until setup is done. Remove after setup + restart. |
| `ADDRESS_HEADER` | behind tunnel | `CF-Connecting-IP`. Real client IP for rate limits/lockout. With it set, any request **without** that header gets `400` (except `/healthz`). **Required** when `ORIGIN` is https (app refuses to start without it). Leave unset for a LAN test (http ORIGIN) without the tunnel. |
| `TUNNEL_TOKEN` | tunnel | From Cloudflare Zero Trust. Goes in **`tunnel.env`** (not `.env`), so only `cloudflared` gets it, never the app. |
| `CLOUDFLARED_VERSION` | tunnel | Dated tag, e.g. `2026.10.7`. Unset = the dated default in `compose.yaml` (`2026.10.7`), never `latest`. Pin your own to upgrade cloudflared. |
| `TZ`, `PORT`, `HOST` | defaults ok | `Asia/Kuala_Lumpur`, `3000`, `0.0.0.0`. |
| `DATABASE_PATH`, `SEED_DIR` | set by compose | `/app/data/app.db`, `/app/data/seed`. Do not change. |
| `UPLOAD_DIR` | v2, optional | Empty = `/app/data/uploads`. Must be on the data volume (temp files are written inside it, so rename never crosses filesystems). |
| `MAX_UPLOAD_BYTES` | v2, optional | Default `26214400` (25 MB, D-12). Allowed types: png jpg jpeg gif webp pdf zip docx xlsx pptx doc xls ppt txt md csv. |
| `UPLOAD_QUOTA_BYTES` | optional | Default `2147483648` (2 GB). Total of one person's files. Over it = upload refused with a clear message. |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | v2, optional | Both or neither (boot fails on one). Make once: `docker compose run --rm app npx web-push generate-vapid-keys`. Keep the private one in the password manager. Unset = push off; reminders still show inside the app. Changing them breaks every device's push until it re-subscribes. |
| `VAPID_SUBJECT` | with VAPID | `mailto:you@example.com` (push services contact this if something is wrong). |
| `JOBS_ENABLED` | v2, default `true` | In-process reminder runner. One replica only (two would double-send). |
| `REMINDER_POLL_INTERVAL_MS` | v2, default `30000` | How often due reminders are checked. |
| `BODY_SIZE_LIMIT` | set by the image | `26M` so uploads reach the app. The app itself refuses any other request body over 1 MB, and any write with a chunked body (no Content-Length). Don't lower it below `MAX_UPLOAD_BYTES`. |

v4 public route: `GET /cal/<token>.ics` — no login, read-only, per-IP rate-limited, no outbound calls (§1).

v4 background work: the daily digest job runs inside the app and sends through the same push allowlist (web push), or hands the digest alarm to the Android app through `/api/native`; no new outbound host. The APK asks for `RECORD_AUDIO` on the first mic tap — Android only; the web app has no microphone button.

## 4. First deploy

Host prep (Ubuntu): Docker Engine + compose plugin, `sqlite3` (`apt install sqlite3`), a GitHub PAT with `read:packages`.

```bash
sudo mkdir -p /opt/life-tracker && sudo chown $USER /opt/life-tracker && cd /opt/life-tracker
gh release download vX.Y.Z -R chicenwangs/DudiAri -p 'deploy-*.tar.gz' && tar -xzf deploy-vX.Y.Z.tar.gz
cp .env.example .env && chmod 600 .env && nano .env      # APP_VERSION, ORIGIN, APP_SECRET, SETUP_TOKEN
cp tunnel.env.example tunnel.env && chmod 600 tunnel.env # TUNNEL_TOKEN (Stage C); compose needs the file to exist
mkdir -p data && sudo chown -R 1000:1000 data && sudo chmod 700 data
echo "$GHCR_PAT" | docker login ghcr.io -u chicenwangs --password-stdin
```

**Stage B, LAN smoke test (optional, before the tunnel):** in `.env` set `ORIGIN=http://<homelab-ip>:3000` and leave `ADDRESS_HEADER` empty; in `compose.yaml` uncomment `ports: "3000:3000"`. `docker compose up -d`, check `curl http://<ip>:3000/healthz`. Then undo both changes before Stage C. Do not create real accounts on the LAN URL if you will switch ORIGIN later (cookies are per origin; accounts are fine, sessions are not).

**Stage C, tunnel:**
1. Cloudflare: domain `example.org` on Cloudflare DNS. Zero Trust → Networks → Tunnels → Create (Cloudflared) → name `life-tracker` → copy token into `TUNNEL_TOKEN` in `tunnel.env`.
2. Public hostname: `planner.example.org` → `http://app:3000` (compose service name).
3. `.env`: `ORIGIN=https://planner.example.org`, `ADDRESS_HEADER=CF-Connecting-IP`, `CLOUDFLARED_VERSION=<dated tag>`. No published port.
4. `docker compose --profile tunnel up -d` → `docker compose ps` shows app `healthy`, cloudflared up.
5. Cloudflare: SSL/TLS "Full", "Always Use HTTPS" on. Optional WAF rate-limit rule on `/login` and `/signup` (e.g. 10 req/min per IP).

**First run of the app:**
1. Open `https://planner.example.org/setup` → enter `SETUP_TOKEN` → create admin `jeremy`. `/setup` returns 404 forever after.
2. Remove `SETUP_TOKEN` from `.env`, `docker compose up -d`.
3. Data, pick one:
   - **Move the existing DB from Jeremy's PC (keeps everything he did in dev):** stop the dev server, on the PC `sqlite3 app.db "PRAGMA wal_checkpoint(TRUNCATE)"`, copy `app.db` to `/opt/life-tracker/data/app.db`, `sudo chown 1000:1000 data/app.db`, `docker compose restart app`. (Do this instead of step 1–2; the copied DB already has the admin.)
   - **Fresh import from Notion:** copy the seed folder (has `_report.json`) to `data/seed/`, `chown -R 1000:1000 data/seed`, then in the app Settings → Import → Run import.
4. Settings → Users: new installs start **Invite only**. Make invite codes there, or switch to **Open** while the intended users sign up. (Installs from before 3.0.0 keep the mode they had.)

## 5. Operations

**Automatic updates (since 2026-12-22):** a timer runs `/usr/local/sbin/lt-auto-update` on the server every 5 minutes. **A published release deploys itself to production, majors included. Nobody approves it on the server.** It finds releases by repo ID (`repositories/1447937925`), then by the name `chicenwangs/DudiAri`.

1. Checks the SHA-256 and the file paths of the deploy bundle, then pulls the image. If that fails, nothing changes and it tries again 5 minutes later.
2. Stops the app, runs `backup.sh`, unpacks the bundle, sets `APP_VERSION`, runs `docker compose --profile tunnel up -d`.
3. Waits up to 5 minutes for `/healthz` to show the new version.
4. If that fails: old files, old version and the backup go back. That version is never tried again: fix it and release the next number, never re-tag.

`/healthz` only proves that the app starts and the database opens. A release that starts with a broken feature stays live. What a release must keep for this to work: `docs/DEPLOYMENT.md` §What the updater needs.

**Upgrade by hand (only when the timer is off):** read the release notes → `sudo ./backup.sh` → set `APP_VERSION=X.Y.Z` in `.env` → `docker compose pull app && docker compose up -d app` → watch `docker compose logs -f app` for `[boot] vX.Y.Z` → `curl -s https://planner.example.org/healthz` shows the new version.

**v3.1.2 → v4.0.0:** **migrations 0011 + 0012** (forward-only: items `repeat_from_completion`, `ics_uid` + index; item types `on_calendar`; users `digest_time`; pages `is_template`, `cover_attachment_id`; reminders rebuild for `page_todo`). `sudo ./backup.sh` first (that backup is the rollback point), unpack `deploy-v4.0.0.tar.gz`, `APP_VERSION=4.0.0` → pull + up. First boot runs the two migrations (seconds). `/healthz` → `"version":"4.0.0"`. Rollback = `APP_VERSION=3.1.2` **and** `sudo ./restore.sh <that backup>` (3.1.2 cannot read the v4 schema). Android: install `life-tracker-4.0.0.apk`; it asks for `RECORD_AUDIO` on the first mic tap. New public route `GET /cal/<token>.ics` (§1) and the daily digest need no env var. Any v3.x goes straight to v4.0.0.

**v3.1.1 → v3.1.2:** **no migration**, no env change. Normal upgrade with `APP_VERSION=3.1.2`. Rollback = `APP_VERSION=3.1.1` + `up -d` (no restore needed). Bug fixes (offline data loss, repeat rules, undo, accessibility). `/healthz` → `"version":"3.1.2"`. Any v3.x goes straight to 3.1.2.

**v3.1.0 → v3.1.1:** **no migration**. Normal upgrade with `APP_VERSION=3.1.1`. Rollback = `APP_VERSION=3.1.0` + `up -d` (no restore needed). Removes the `/timetable` page. `/healthz` → `"version":"3.1.1"`.

**v3.0.0 → v3.1.0:** **no migration**. Normal upgrade with `APP_VERSION=3.1.0`. Rollback = `APP_VERSION=3.0.0` + `up -d` (no restore needed). QA-loop fixes (repeat end, Keep restore, accessibility). `/healthz` → `"version":"3.1.0"`. Going from v3.0.0 straight to 3.1.1 is fine too.

**v2.0.4 → v3.0.0:** **migration 0009 + 0010** (forward-only add-column: `users.hints_seen`, `users.default_reminder`). `sudo ./backup.sh` first (that backup is the rollback point), unpack `deploy-v3.0.0.tar.gz` (new `backup.sh`/`restore.sh`), `APP_VERSION=3.0.0` → pull + up. Optional env `UPLOAD_QUOTA_BYTES` (default 2 GB per person). Rollback = `APP_VERSION=2.0.4` **and** `sudo ./restore.sh <that backup>`. Android: install `life-tracker-3.0.0.apk` from the release (older apps update themselves).

**v2.0.3 → v2.0.4:** **no migration**. Normal upgrade with `APP_VERSION=2.0.4`. Rollback = `APP_VERSION=2.0.3`. `/api/native` gains fields (old app versions ignore them).

**v2.0.2 → v2.0.3:** **no migration**. Normal upgrade line with `APP_VERSION=2.0.3`. Rollback = `APP_VERSION=2.0.2` + `up -d` (the Android app then can't fill widgets/alarms until 2.0.3 is back). Adds `GET /api/native` (app only).

**v2.0.1 → v2.0.2:** fixes only, **no migration**. Normal upgrade line with `APP_VERSION=2.0.2`. Rollback = `APP_VERSION=2.0.1` + `up -d`. Deploy bundle unchanged except `.env.example` version. Push: phones that had it on re-register by themselves on next app open.

**v2.0.0 → v2.0.1:** fixes only, **no migration**. Normal upgrade line above with `APP_VERSION=2.0.1`. Rollback = `APP_VERSION=2.0.0` + `up -d` (no restore needed). Deploy bundle unchanged except `.env.example` version.

**v1.1.0 → v2 (one time, migration release; go straight to the newest release, e.g. 4.0.0):**
1. `sudo ./backup.sh` and copy `data/backups/app-<ts>.db.gz` off the box. This is the rollback point.
2. Unpack `deploy-v4.0.0.tar.gz` (or the newest) over `/opt/life-tracker` (new `backup.sh`/`restore.sh` also back up `data/uploads`). Keep your `.env`.
3. Optional new env (all can stay unset): `VAPID_*` for push, `UPLOAD_DIR`/`MAX_UPLOAD_BYTES`, `JOBS_ENABLED`, `REMINDER_POLL_INTERVAL_MS`. With VAPID keys: allow outbound 443 to the push services (§1).
4. `APP_VERSION=4.0.0` → pull + up. First boot runs migrations 0003–0012 (seconds), then `[boot] v4.0.0 db ready … jobs=true push=on|off`.
5. `/healthz` → `"version":"4.0.0"`, `"jobs":true`. Run §8 incl. the v2 lines.
6. Rollback: `APP_VERSION=1.1.0` **and** `sudo ./restore.sh <the backup from step 1>`. v1.1.0 cannot read the v2 schema.

**Roll back:** set `APP_VERSION` back in `.env` **first**, then `sudo ./restore.sh <the backup taken before the upgrade>` (restore.sh recreates the app container from `.env`: it starts the old image on the restored DB, never the new image on the old DB). If no migration ran, `docker compose up -d app` alone is enough. Migrations are forward-only.

**Automatic pre-upgrade backup (v4.0.0+).** On boot, if the new release has migrations to run and the DB already holds data, the app first writes `data/pre-migrate/pre-migrate-<NNNN>-<ISO time>.db` (`VACUUM INTO`, mode 600, `quick_check`ed; NNNN = migrations applied before; v4.1.0 moved it out of `data/backups/`, where backup.sh's root-owned folder could be unwritable). If it cannot write or check that copy it refuses to migrate and exits: the app stays down on the old schema, nothing changed. Fix disk space or `data/` permissions and start again. Log line: `[migrate] backup before migration: <path>`. If the migration itself fails, it is rolled back whole and that fresh copy is deleted (the database is unchanged). This covers auto-pulled upgrades where nobody ran `backup.sh`. It is a plain, unencrypted `.db`: `backup.sh` does not prune or encrypt it, so move it off the box or delete it once the upgrade is checked. Roll back with it: set the old `APP_VERSION` **and** `sudo ./restore.sh data/pre-migrate/pre-migrate-….db` (restore.sh takes a plain `.db`). Uploads are not in it; they are not changed by migrations.

**Backup:** `backup.sh` = online SQLite backup + integrity check + gzip, **plus (v2) `uploads-<ts>.tar.gz` of `data/uploads` with the same timestamp**, keeps 14 days in `data/backups/`. Runs as root (`data/` is owned by uid 1000; the script refuses otherwise). Root cron (`sudo crontab -e`): `15 3 * * * /opt/life-tracker/backup.sh >> /var/log/life-tracker-backup.log 2>&1`. Set `LT_OFFSITE=/mnt/nas/life-tracker` (or another host via rsync) so one copy lives off the box. **Encrypt them:** `sudo apt install age`, `age-keygen -o key.txt` on another machine, set `LT_AGE_RECIPIENT=age1…` (the public key) for the cron job. Backups become `*.gz.age`, plain copies are removed. If `age` fails the run exits non-zero, keeps nothing of that run and sends nothing off the box. Restore: `sudo LT_AGE_IDENTITY=/path/key.txt ./restore.sh data/backups/app-<ts>.db.gz.age`. Keep `key.txt` off the server; lose it = backups unreadable. Both scripts refuse if anything under `data/` they touch is a symlink; restore extracts only plain files under `uploads/`. `backup.sh` refuses an install path with a quote or newline in it.

**Restore (drill it monthly):** `sudo ./restore.sh data/backups/app-<ts>.db.gz` → checks the DB and the uploads archive (corrupt, links, paths outside `uploads/` or with `..` = refused before anything stops), stops app, keeps the current DB as `app.db.pre-restore-<ts>`, swaps (and, v2, swaps `data/uploads` from `uploads-<ts>.tar.gz` if present, old folder kept as `uploads.pre-restore-<ts>`), starts app. If a step fails after the swap, the old DB (with its WAL/SHM) and the old uploads are put back before the app starts. Then log in and check recent items.

**Locked-out user / forgot password:** `docker compose exec -it app node scripts/reset-password.mjs <username>` (asks for the new password twice, signs that user out everywhere). Login lockout itself clears after 15 minutes.

**Sign-ups:** Settings → Users → Open / Invite only (admin). Invite-only mode makes 7-day single-use invite codes there.

**Disable a user:** Settings → Users → Disable (members only). They are signed out everywhere and can't log in; their data stays. Undo = `scripts/reset-password.mjs` (sets a new password).

**Logs:** `docker compose logs --since 1h app`. Interesting lines: `[boot]`, `[shutdown]`, `[error]`. Failed logins are rate-limited in-app (not logged per attempt).

**Android app (v2.0.3+):** `life-tracker-X.Y.Z.apk` on each GitHub Release (signed in CI, `mobile/README.md`). Nothing to run on the server: the app loads the site and calls `GET /api/native` (signed-in user's widget rows, notes, next 48 h of reminders) every 15 min. **v4 (card 12):** `/api/native` also returns `digest: { at, text } | null`; the app sets one extra exact alarm under the fixed id `digest` for the next local digest time (same reminders channel, tap opens `/today`) and re-adds it on every 15-minute sync and after boot. **v4 (card 13, O-1 item 8):** the APK now asks for `RECORD_AUDIO`. The Keep note composer's mic turns speech into text with Android's own speech service (on-device when it can); text only, nothing recorded, stored, uploaded or sent to Life Tracker, and the web has no mic. The permission is requested on the first tap of a session after a short in-app rationale. The phone, not the server, asks `api.github.com` for updates. Server outbound calls unchanged.

**Monitoring (suggested):** uptime check on `https://planner.example.org/healthz` expecting 200 + `"ok":true` (Uptime Kuma), disk usage of `/opt/life-tracker/data`, container restart count, backup job success line in `backup.log`.

## 6. Security notes

- Secrets live only in `.env` / `tunnel.env` (chmod 600) and the password manager. Never in git, images, or chat logs.
- No published port in Stage C. With `ADDRESS_HEADER` set, a request whose header is missing or not a single IP gets 400. A client that reaches the port directly **can** still fake a valid IP in that header and dodge per-IP limits, so the port must stay closed and nothing else should share the compose network.
- Container: non-root uid 1000, read-only rootfs, all capabilities dropped, `no-new-privileges`.
- App: argon2id passwords, HttpOnly + Secure + SameSite=Lax `__Host-` session cookie, CSP (`self` only), Origin check on every non-GET, X-Frame-Options DENY, login lockout (5 tries per user+IP, 30 per IP, 50 per username, all per 15 min; IPv6 counted per /64), password change limited to 5 wrong tries, open sign-up capped at 5 per IP and 20 overall per 15 min, 50k items/blocks, 20 open share codes (50 made per day), 500 waiting reminders, 10 push devices, 2 GB of files per account, push only to browser push services with a 10 s send timeout, share-by-username capped at 10 unknown names per 15 min, HSTS + COOP/CORP same-origin headers, compose limits (app: 1 GB memory, 2 CPUs, 256 processes; cloudflared: 256 MB memory, 128 processes, no CPU cap), share and invite codes stored as HMAC only, shared calendars filtered server-side (hidden items reach other users only as "Busy" with no title).
- Files: the app makes `app.db` mode 600; `backup.sh`/`restore.sh` use umask 077. Run once after creating it: `sudo chmod 700 data`.
- A stranger can lock one username for 15 min with 50 wrong tries. Fix for the owner: `reset-password` (§5, clears it) or wait.
- Accepted for now (from the 2026-11-08 security review): two low SvelteKit advisories fixed only in Kit 3 (enhanced-form redirect to a foreign URL, prerender cache-control XSS; the app has neither foreign redirects nor prerendered pages). `/healthz` shows the version (ops needs it). One `APP_SECRET` keys all HMACs (codes are random 60-bit, no practical clash). GitHub Actions pinned by major tag, not SHA.
- Accepted after the check of 2026-12-28 (audit of 2026-11-15): no second factor in the app (use Cloudflare Access below if you want one); users can be disabled, not deleted, and passwords are reset on the command line; failed sign-ins are not logged; base images are pinned by tag (Dependabot watches them); opening a page writes its "last opened" time.
- Optional extra layer: Cloudflare Access in front (email one-time PIN for the known users).

## 7. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Every POST/form → 403 | `ORIGIN` ≠ the URL in the browser (scheme/host/port, trailing slash). |
| Every request → 400 | `ADDRESS_HEADER` set but traffic not via the tunnel (LAN port, wrong hostname target). |
| Everyone locked out together | `ADDRESS_HEADER` unset behind the tunnel → all users share cloudflared's IP. |
| Login works on LAN but loops on https (or the reverse) | `ORIGIN` scheme wrong; cookies are Secure only when ORIGIN is https. |
| App exits at start with `Bad env:` | The listed variable is missing/invalid (e.g. APP_SECRET < 32 chars). |
| `SQLITE_CANTOPEN` / `EACCES` on `/app/data` | Host `data/` not owned by 1000:1000. |
| `EROFS` read-only filesystem error | Something writes outside `/app/data` or `/tmp`; report it to dev. Short-term: remove `read_only: true`. |
| `pull access denied` | `docker login ghcr.io` missing/expired, PAT lacks `read:packages`, or wrong `APP_VERSION`. |
| cloudflared never starts | app not `healthy` yet (`depends_on`), check `docker compose ps` and app logs. |
| Import page says no seed | `data/seed/_report.json` missing or not readable by uid 1000. |

## 8. Acceptance checks (after first deploy and each upgrade)

- [ ] `docker compose ps`: app healthy, cloudflared running, no published ports (`docker compose port app 3000` empty).
- [ ] `https://planner.example.org/healthz` → 200 with the expected version.
- [ ] Browser: log in; cookie `__Host-lt_session` is Secure + HttpOnly.
- [ ] `curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Origin: https://evil.example' https://planner.example.org/api/items` → 403.
- [ ] Create a planner block, reload, it stays. Delete it, Undo works.
- [ ] Second account: sign up (or invite), swap share codes in Settings → Sharing, each sees the other's calendar striped with a badge; types not shared show only as "Busy".
- [ ] `sudo ./backup.sh` run by hand succeeds; restore drill into a scratch folder passes integrity check.
- [ ] 5 wrong passwords → lockout message with minutes; other users unaffected (real IPs work).
- [ ] v2: old items, blocks, share-code partners and each person's theme look the same as before the upgrade.
- [ ] v2: Keep note with an image saves + reopens after reload; `data/uploads/` gets a file, owned by uid 1000.
- [ ] v2: new page, type, `/` → Table; reload keeps it. Share it with the second account (view); they open it from "Shared with me", can't edit; Remove → their reload = 404.
- [ ] v2: quick add `test /remind 15min` at a time 16 min ahead → in-app reminder ~1 min later. With VAPID: Settings › Notifications → Turn push on → Send a test arrives on a phone.
- [ ] v2: phone browser opens on Today; "Add to Home Screen" installs it.
- [ ] v2.0.2: phone (Chrome) → Settings › Notifications → Send a test pops up with the screen off. Fail → `docker compose logs app | grep push` (403 = keys, 410 = device expired).
- [ ] v2.0.1: Pages page shows the bar (Pin · Share · ⋯); Settings › Preferences › Header pins ↑ ↓ changes the header order.
- [ ] v2: `sudo ./backup.sh` writes both `app-<ts>.db.gz` and `uploads-<ts>.tar.gz`.
- [ ] v4: Settings › Calendar feed → Create feed link; the URL fetches `200` + `text/calendar` in a private window (no login), contains a known item, hides a private item as `Busy`, and Rotate turns the old URL into `404`.
- [ ] v4: Settings › Notifications → `Daily agenda` 2 minutes ahead → one push arrives (`N items · M blocks · first HH:MM`); an empty day sends nothing; on the Android app the digest alarm fires at the same local time and opens Today.
- [ ] v4: Android app: the first mic tap in a Keep note asks for the microphone once and inserts dictated text; denying it still saves typed text; the web app has no mic button.
- [ ] v4: after the upgrade a page opens with its icon/cover, a database `Board` · `Calendar` · `Gallery` view loads, a template + `[[` link and a Slipped strip still work.

- [ ] v2.0.3+: Android app installs from the release, signs in, Today + Keep widgets fill within a minute, a `/remind 15min` reminder rings on the phone.

## 9. Known limits

- Single instance, single SQLite file. Backups are the DR plan.
- No email: password resets are the `reset-password` script.
- Desktop-first. Phone = Today, Keep, add, read-first Week/Month; plan the week on a PC.
- v2: no live co-edit (a clash says "changed elsewhere", text kept). Push verified on Edge only before release.
- v2: offline = Keep edits only (they wait in the browser); everything else needs the server.
- DB tables `goals`, `courses` and column `items.course_id` are unused leftovers (data kept on purpose).
