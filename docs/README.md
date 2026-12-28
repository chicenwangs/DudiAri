# DudiAri Documentation

Start with the [repository README](../README.md) for an overview and quick start. When an older document disagrees with the running app, the source code under `app/` and CI tests are the source of truth.

> **No standalone API reference yet:** there is no `docs/API.md`. HTTP API routes live under `app/src/routes/api/`, health checks under `app/src/routes/healthz/`, and ICS calendar feeds under `app/src/routes/cal/`.

---

## Current docs

| Document                                 | What it covers                                                                               |
| ---------------------------------------- | -------------------------------------------------------------------------------------------- |
| [releases/README.md](releases/README.md) | Release note format and index of releases (including [v4.1.0](releases/v4.1.0.md) and [v4.1.1](releases/v4.1.1.md)). |
| [DEPLOYMENT.md](DEPLOYMENT.md)           | Local development, release image pipeline, and what the automatic updater expects.           |
| [SERVICE-HANDOFF.md](SERVICE-HANDOFF.md) | Production operations: Docker Compose deploy, upgrades, rollbacks, backups, troubleshooting. |
| [STRUCTURE.md](STRUCTURE.md)             | Repository directory tree and key module responsibilities.                                   |
| [THEME.md](THEME.md)                     | Visual themes, CSS tokens, and dark-mode rules.                                              |
| [adr/README.md](adr/README.md)           | Architecture Decision Records (`001`–`009`): SQLite, Tiptap, storage, push, graph, offline.  |
| [../mobile/README.md](../mobile/README.md)| Android Capacitor shell build, signing, release, and emulator notes.                        |
| [BUILD-NOTES.md](BUILD-NOTES.md)         | Newest-first implementation notes (top section is current; older sections are **history**).  |

## Active planning and design (v4)

| Document                         | Status                                                                 |
| -------------------------------- | ---------------------------------------------------------------------- |
| [v4/PLAN.md](v4/PLAN.md)         | Partially **history** — v4.0.0–v4.1.1 shipped; retained for context.   |
| [v4/DESIGN.md](v4/DESIGN.md)     | v4 technical and UI design reference.                                  |
| [v4/UX-GUIDE.md](v4/UX-GUIDE.md) | UX writing and interaction conventions.                                |
| [v4/UX-AUDIT.md](v4/UX-AUDIT.md) | v4 UX audit findings (**history** where fixes have already shipped).   |
| [v4/BREAKDOWN.md](v4/BREAKDOWN.md)| v4 implementation breakdown (**history**).                            |

---

## Historical and archived docs

These files are kept for context and decision history. Do **not** assume they describe the current UI or behavior verbatim.

| Path                                                                                 | Status & notes                                                                                   |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| [v2/](v2/) (`PRD.md`, `FEATURES.md`, `DESIGN.md`, `PHASES.md`, `RELEASE-NOTES.md`, `RELEASE-PARITY.md`, `SYSTEM-AUDIT.md`, `UX-AUDIT.md`, `UX-MOTION-AUDIT.md`) | **History** — v2/v3 product specs, phase logs, and audits. `v2/PRD.md` and `v2/FEATURES.md` still capture foundational rules. |
| [v2/CHAT-HANDOFF.md](v2/CHAT-HANDOFF.md)                                             | **History** — superseded v2.0.4 snapshot.                                                        |
| [v2/source/README.md](v2/source/README.md)                                           | **History** — original v1 specification source files.                                            |
| [v3/MOBILE-SPRINT.md](v3/MOBILE-SPRINT.md), [v3/QA-LOOP.md](v3/QA-LOOP.md)           | **History** — v3 mobile sprint tracker and QA process notes.                                     |
| [v3/QA-RUN-2026-11-19.md](v3/QA-RUN-2026-11-19.md), [v3/QA-RUN-2026-11-23.md](v3/QA-RUN-2026-11-23.md) | **History** — dated QA run reports.                                              |
| [REQUIREMENTS.md](REQUIREMENTS.md), [TECHNICAL.md](TECHNICAL.md), [PSEUDOCODE.md](PSEUDOCODE.md) | **History** — original v1 specifications.                                            |
| [REVIEW.md](REVIEW.md)                                                               | **History** — past review notes and resolved decisions.                                          |
| [HANDOFF.md](HANDOFF.md)                                                             | **History** / internal maintainer session snapshot.                                              |
| [security/SECURITY-AUDIT-2026-11-15.md](security/SECURITY-AUDIT-2026-11-15.md), [security/AUDIT-DEEP-DIVE-2026-11-15.md](security/AUDIT-DEEP-DIVE-2026-11-15.md) | **History** — dated 2026-11-15 security audit snapshots. |

> **Removed directories:** `sprint/` and `spikes/` (early v4 sprint planning artifacts and throwaway technical experiments) were removed from the working tree to keep the repo uncluttered. Their full contents remain in git history.

---

## Glossary

Plain-language definitions of the core concepts in DudiAri:

- **Item** — A planned entry such as a task, event, or deadline. It has a title, type, status, optional date, optional repeat rule, and can appear on the calendar, in the day planner, or both.
- **Block** — A scheduled time slot on the day or week planner (start time and duration, snapped to 15 minutes). A block belongs to an item and places that item on the timeline.
- **Note** — A quick, free-form note with optional nested checklists, labels, binders, pinning, archive/trash, and attachments. Called **Keep** before 4.4; code, database and API still say `keep`.
- **Page** — A structured wiki document in a nested page tree, built from reorderable content blocks (headings, lists, to-dos, callouts, toggles, tables, images, and embedded databases) with internal links to other pages.
- **Database** — A structured collection embedded inside a page, with configurable properties (text, number, date, checkbox, select, multi-select, URL) and views (table, board, calendar, gallery).
- **Record** — A single entry (row) in a database. Every record also opens as its own full page so it can hold rich content alongside its property values.
- **Share** — Explicit view-only or edit access granted to another registered user for a calendar (including via share codes), page, or note. Hidden item types appear as **Busy** to users who are not allowed to see their titles.
- **Repeat / Series** — A recurrence rule (daily, weekly, monthly, or yearly, with optional weekdays, intervals, end date, or occurrence count) that generates multiple occurrences of an item. Editing one occurrence can apply to just that item, that item and following ones, or the whole series.
