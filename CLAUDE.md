# CLAUDE.md — Life Tracker

Caveman rules for Claude Code in this repo. Read `AGENTS.md` first (one page of truth), then `docs/HANDOFF.md`.

## Now

- **Latest release = v4.4.0** (DudiAri name and logo, Notes, feature switches, open-repo files; **migration 0015**). `app/package.json` = 4.4.0. **A published release deploys itself to production, majors included** (`docs/DEPLOYMENT.md`).
- Earlier: v4.0.0 (2026-12-02, one release holding v3.2 + v3.3 + Pages overhaul, migrations 0011 + 0012) + owner review fixes (2026-12-01). See BUILD-NOTES.
- Live = `https://planner.example.org` (homelab Docker Compose + Cloudflare Tunnel). The server installs each new release by itself within about 5 minutes. Never touch live data.
- **A published release deploys itself to production, majors included** (within about 5 minutes, no approval on the server). What it needs: `docs/DEPLOYMENT.md` §What the updater needs.
- Last migration = **0015** (`users.features_json`); 0014 = `users.week_start`; 0013 gave every planner block an item and added `items.page_id`; 0012 (`pages.is_template`, `pages.cover_attachment_id`, `reminders.source_type` for `page_todo`); 0011 added `repeat_from_completion`, `ics_uid`, `types.on_calendar`, `users.digest_time`. No migration in v4.1.0 and v4.1.1.
- Tests at v4.4.0: **2223 unit (1 skipped) · desktop e2e 1131 · phone e2e 581 + 507 landscape (74 skipped)**.
- Known bugs before you touch anything: `AGENTS.md` §Known issues. Next = milestone **5.0** (cycle tracker). 5.0 to 8.0 are planned as issues and draft PRs: one draft PR per step, each says what it needs first; `gh pr list --draft`, `gh issue list --milestone 5.0`. Left from 4.4: #552 #557 #559 #815. v2.1 backlog (`docs/v2/CHAT-HANDOFF.md`) + `docs/REVIEW.md` Open items are parked. One branch + PR per issue off `main`.

## Docs

- v2/v3 truth: `docs/v2/PRD.md` → `FEATURES.md` → `DESIGN.md`. Decisions list = PRD §12 (D-xx). Don't guess an open D-xx — ask.
- Must keep: `docs/v2/RELEASE-PARITY.md` (every v1.1.0 feature). UX rules: `UX-AUDIT.md`. De-hard-wiring: `SYSTEM-AUDIT.md` + DESIGN §5b.
- Wireframes: `wireframes/v2/canvas.json` + `*.dc.html` (desktop rows, phone rows `M*.dc.html`). `wireframes/*.dc.html` at top level = v1, reference only.
- v1 docs = history: `docs/TECHNICAL.md`, `docs/REQUIREMENTS.md`, `docs/PSEUDOCODE.md`. Current behaviour: `docs/BUILD-NOTES.md`. Ops: `docs/SERVICE-HANDOFF.md` — update it when env, outbound calls or backups change.
- Write docs caveman style: short lines, no filler. If a doc disagrees with code, code wins — then fix the doc.

## Code rules

- Node 22. SvelteKit 2 + Svelte 5 runes. SQLite better-sqlite3 (pinned 12.11.1). Drizzle, forward-only migrations. zod `.strict()`.
- Repo layer owns SQL + scoping. Routes never build SQL. Never trust client owner/user ids.
- One access check: `level()`/`need()` in `lib/server/repo/shares.ts`. It returns null for soft-deleted rows — don't route restore paths through it.
- Item `date/time` = owner-local; blocks + `*_at` = UTC. Never `new Date('YYYY-MM-DD')`.
- No behaviour keyed on a type *name* — use `item_types` flags.
- New setting default = old behaviour. Every mutation gets an undo entry.
- Every drag has a click/keyboard path. Hit targets ≥ 24 px. No visible scrollbars.
- E2E and dev share `.svelte-kit`: never run two Vite servers on the same checkout.

## Phone rules (Mobile overhaul, #106)

- Phone layout = width < 700 px OR (pointer: coarse and max-height 500 px).
- Hit areas ≥ 48 dp on phone (desktop rule stays 24 px).
- Swipe = peers only (days, weeks, months, row actions). Never between tabs.
- Long press = pick up / select. Never delete, never a menu.
- Row swipe right = done, left = delete (Keep: archive). Always Undo.
- One shared bottom sheet (`BottomSheet.svelte`). Back closes the top layer first: new sheet / dialog / menu root gets `use:backCloses` (`lib/client/layers.ts`).
- `invalidateAll` only from `$lib/client/refresh` (lint rule): Back drops a refresh in flight, layers redo it.
- No "Click" / "Ctrl" / "Esc" / "PC view" text on phone. Phone e2e `noDesktopHints` checks it.
- Test in the phone projects (`npm run test:e2e:phone`, `tests/e2e/phone/`).

## Done per phase

lint + types + unit + e2e (desktop + phone) green · docs updated (`AGENTS.md`, this file, `HANDOFF.md`, `BUILD-NOTES.md`, `PHASES.md`) · PR into `main` · PHASES.md status row filled.
