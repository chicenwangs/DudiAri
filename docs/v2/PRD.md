# Life Tracker — PRD (what + why)

Caveman doc. Rev 1.1, 2026-11-12. Compact of PRD v1.0 + error fixes (see FIX LOG end).
Owner: Jeremy (`chicenwangs`). Repo `github.com/chicenwangs/lifetracker`. TZ default `Asia/Kuala_Lumpur`.
Set: **PRD.md** (what) → **FEATURES.md** (behaviour) → **DESIGN.md** (how). Decisions list lives HERE only (§12). Milestones live HERE only (§13).

## 0. State now

- **Latest release = v4.0.0** (2026-11-26; the one release holding the v3.2 + v3.3 + Pages overhaul scope; owner tags and deploys). Earlier: v3.1.2 2026-11-24, v3.1.1 + v3.1.0 2026-11-20, v3.0.0 2026-11-18, v2.0.0 2026-11-14. Release table = PHASES.md.
- **Live:** `https://planner.jeremyjosh.org`, homelab Docker + Cloudflare Tunnel. Last verified 2026-11-19 at v3.0.0. Ops contract = repo `docs/SERVICE-HANDOFF.md`.
- **Rule: every v1.1.0 feature stays** (core loop tested 1 week). Parity list = RELEASE-PARITY.md.
- v1.1.0 baseline (what the parity list covers) = Life Planner only: auth + open sign-up (admin can set invite-only), Home (month 2/3 + planner 1/3), Week, item peek, N quick add, trash, view-only calendar sharing by `LT-` code, light/dark theme ("gradient C").
- Test counts disagree across old docs (237 / 258 / 260). **Truth = CI.** Don't quote a number without checking.
- Dormant data in DB (no UI): goals, courses, places, lists, list_items, people, person_facts, ideas, workout_split/logs. Keep it. See D-22.

## 1. Product

One self-hosted app, three parts, one account, one deploy:

| Part | Is | Route |
|---|---|---|
| Life Planner | calendar + day planner (exists) | `/` Home, `/week` |
| Keep | quick notes, checklists, labels, binders, files, reminders | `/keep` |
| Pages | Notion-style pages, blocks, tables, databases, graph | `/pages` |

Rules:
- Modular monolith. Keep + Pages = routes in same app. Not services.
- Pages = general tool. Workout tracker = a Page user builds. No Workouts module. No per-tracker code.
- Private by default. Calendar share ≠ note share ≠ page share.
- Desktop + mobile both designed on purpose. Mobile = own layout (PWA), same data.
- Core must work with no paid SaaS. No telemetry.

Supersedes old docs: "phone = afterthought", "Places/Lists/People/Ideas/Workouts = separate services", "Keep/Pages excluded".

Non-goals: microservices, native iOS (the Android shell in `mobile/` shipped from v2.0.3), spreadsheet engine/macros, social/public publishing by default, AI features, Workouts module, auto calendar-view switching by time.

## 2. Users

| Who | Can |
|---|---|
| Admin (Jeremy) | everything + users, sign-up mode, import |
| Member | own planner/Keep/Pages + what's shared to them |
| Collaborator | role on one shared Page/note (view/edit), not an account type |

## 3. Navigation

- Desktop header: app mark · **Home · Week · Keep · Pages** · 0–3 pinned Pages · Search (Ctrl+K) · quick add · ? shortcuts · theme · avatar.
- Pages link always there (fix: v1.0 header had no way into Pages when 0 pins).
- Pins: per user (all devices), max 3 hard cap, reorder, unpin ≠ delete, title follows Page, lost access → pin gone/unavailable, no leak.

## 4. Life Planner

- PL-1 **No regression.** Home, Week, peek, quick add, sharing, trash, theme keep working. Item dates stay local dates; blocks stay UTC.
- PL-2 **Fix missing ⊗/X.** Every deletable chip/block/row shows delete on hover + focus; touch gets visible action. Not clipped/covered. Label "Delete <title>".
- PL-3 **Global undo.** Ctrl+Z (Cmd+Z mac) outside text fields = undo last app action, all modules. In text fields = native text undo. Toast centre-ish: "Undid: moved 'X'". No false success. Permanent delete not undoable. No redo (yet).
- PL-4 **Alt-drag = duplicate.** Source unchanged, new copy at drop, one undo step. Which objects + which fields copy = D-09. Minimum safe: plain planner block.
- PL-5 Theme schedule changes theme only, never calendar view.
- PL-6 **Custom item types (owner 2026-11-12).** 5 defaults (Work, Deadline, Event, Hobby, Date) + user types, **max 10 total** (D-24); "No type" always exists, not counted. Type bar on Month + Week shows every type (colour + name = legend, click = show/hide) with **+** to add one fast. Settings › Item types: rename, recolour, reorder, quick-add slug, share default, delete (custom only; items moved to a chosen type, undoable). Defaults can be renamed/recoloured, not deleted. Each type has a **counts down** flag; quick add with no `/type` = No type (owner 2026-11-16, was ★ default) (shows `5d`/`Today`/`2d late`; on for Deadline). Behaviour never keys off a type name.
- PL-7 **Defaults, not hard-wiring (SYSTEM-AUDIT, owner 2026-11-12).** Preferences adds: timezone, **region style** (Malaysia/UK: Mon · 24 h · D/M — or US: Sun · 12 h · M/D), **quick add goes to** (Timeline/Calendar), **default block length** (15–90, 60). Visible hours saved on the user (all devices). Badge colours: one list of 8. Every default = v1.1.0 behaviour, so nothing changes for existing users.

## 5. Theme + timezone

- Modes: Light · Dark · Auto. Header sun/moon still works, stays consistent with the saved mode.
- Auto default: Light 07:00–16:59, Dark 17:00–06:59. Start-inclusive (07:00 = Light, 17:00 = Dark). User can move both starts. Overnight dark works.
- Timezone per user (existing `users.timezone`, reuse it, no 2nd setting). Default Malaysia KL. Change → theme recalculates now. Never shifts stored dates.
- Manual Light/Dark ignores schedule; editing schedule while manual saves it, doesn't switch.
- Default for new accounts = D-07. Existing users keep current theme.

## 6. Keep

Own route + layout. No Pages tree. Note in 1 click, no title/label needed. Reference = Kept web feature set (behaviour only, no code/branding).

- K-1 Notes: create, edit, autosave, optional title, duplicate, trash/restore/permanent delete, created/edited info.
- K-2 Checklists: add/edit/delete/reorder items, check/uncheck, nested (depth = D-10, rec 4), collapse. Check parent ≠ check children.
- K-3 Content: images, drawings, links (+safe preview, D-23), file attachments. Unknown type = name card, no preview.
- K-4 Labels: many per note, filter. Delete label keeps notes.
- K-5 Binders: named collections, note in many binders, reorder. Delete binder keeps notes. Binder ≠ label.
- K-6 Look: colours, backgrounds (D-11), pin, grid/list, drag reorder. Colour never only signal.
- K-7 Archive (hidden from default, searchable, restore). Trash (restore, explicit permanent delete). Retention = D-17.
- K-8 Search title/body/checklist text + filters (label, binder, type, has-attachment, pinned, archived/trash). Permission-filtered.
- K-9 Reminders on notes via shared reminder system (§8).
- K-10 Later: share note view/edit, live co-edit (D-05), offline edit + sync (D-06), Google Keep Takeout import with report, export, backup.
- Android shell shipped (`mobile/`): 6 widgets, share into a new Keep note (#117), reminder alarms. Out: iOS, device-only mode, geofence reminders, Apple Reminders.

## 7. Pages

- PG-1 Workspace: tree, create, rename, move, reorder, delete/restore (D-18), search. Stable ids (links survive rename/move).
- PG-1b **Archive (owner 2026-11-12).** Pages are a long-lived second brain, so old pages get archived, not deleted. Archived page: gone from sidebar tree, pins and default search; **stays in the graph** (dashed node, toggle) and links to it keep working; opens read/write like normal with an "Archived · Restore" bar. Archiving a parent archives its subpages. Archive view lists all with Restore. App suggests pages not opened in 90+ days; never archives on its own. Archive ≠ trash, never purged.
- PG-2 Nesting: child pages. No self-parent, no move under own descendant.
- PG-3 Block editor. Page = ordered typed blocks, not one HTML blob. First set: paragraph, H1–H3, bullet, numbered, to-do, divider, simple table, image, file, link/bookmark, internal page link, database. Later: quote, callout, toggle, code, embed.
- PG-4 `/` menu: filter, arrows, Enter, Esc. Not inside URL/code.
- PG-5 Blocks: edit, insert, reorder (drag + menu), duplicate, delete, convert, copy/paste. Multi-select later. Removing a file block never deletes a file used elsewhere.
- PG-6 Inline: bold, italic, underline, strike, code, link.
- PG-7 Simple table = content block. No types/sort/filter/views. ≠ database.
- PG-8 Database: inline or full page. Props: title, text, number, date, checkbox, select, multi-select, url. Records open as Pages. Table view first; board, calendar, list, gallery later. Sort, filter, hide/reorder columns, saved views. Type change = D-19.
- PG-9 Later: relations, rollups, formulas (no arbitrary code).
- PG-10 Internal links by id. Target renamed/moved → still works. Target gone/no access → "unavailable", no leak.
- PG-11 Knowledge graph = read-only view generated from: parent-child, internal links, later DB relations. Pan/zoom/drag (layout only), click node → open page. Files not nodes. Local graph + filters later. Pages work without graph.
- PG-12 Pin to header (§3).
- PG-13 Share page view/edit with registered users, revoke. Files follow page access. No inheritance guessed: D-01..D-04. Live co-edit = D-05.

## 8. Reminders + push

- One shared reminder system for planner items/blocks, Keep notes, dated DB records. Page to-dos cut (v2.1).
- Commands (exact): `/remind 1w` `/remind 3d` `/remind 2d` `/remind 1d` `/remind 2h` = that long **before the item's time**, not before now. Many per item. Bad value = clear error.
- Reschedule item → relative reminders recalc. Delete item → reminders stop. Restore → recalc.
- Channels: in-app + browser Web Push (needs permission, HTTPS, subscription). Deny = app still works. Never claim "delivered" without proof.
- Open: all-day time D-13, past-due/missed D-14, quiet hours + per-kind toggles D-15, archived notes D-16.
- Note: owner earlier wanted `/remind15min` and per-kind toggles (timeline vs calendar). Not in v1.0 list. Add with D-15 if still wanted.

## 9. Mobile + PWA

- **Phone = glance + capture, not planning.** Plan week/day on PC. Phone answers "what now, what next" and grabs notes fast. (Owner, 2026-11-12.)
- Opens on **Today**: Now card, scrollable timeline wheel centred on now ("To do today" list removed, owner 2026-11-16).
- Bottom bar (5, Material/HIG pattern): Today · Calendar · **+ Add** (centre) · Keep · Pages (#88, v3.0.0). Add sheet has two tabs: Plan it / Quick note. Calendar tab has a Week | Month switch.
- Avatar opens the account sheet: Settings, Shared with me, Keep archive, Trash, Help + tour (the old More tab).
- Own phone layout, same data/account. Not a shrunk desktop.
- Everything touch-doable. Drag always has a tap/menu alternative. No hover-only.
- Installable PWA, standalone, icons. Offline shell. Offline status shown. Never fake success offline.
- Offline Keep view + queued edits (D-06). Offline Pages edit not in first PWA.

## 10. Onboarding

- Tour once per user (completed/skipped saved server-side). Spotlight, Next/Back/Skip/Finish. Skips missing targets.
- Settings > Help: guides per module + restart tour. Docs only describe shipped stuff.

## 11. Non-functional

- Self-host, data in deploy, backup covers DB **and** uploads.
- Server-side access checks everywhere (search, graph, export, notifications, files too).
- A11y: keyboard, focus ring, labels, WCAG AA (4.5:1 text, 3:1 large/controls), colour never alone, reduced motion.
- No silent data loss: save state visible, failed save keeps text, migrations keep all data.
- Perf: Home < 1.5 s LAN / < 3 s tunnel. Keep/Pages/DB/graph targets set in DESIGN once real data size known.
- Node 22, current Chrome/Edge/Firefox desktop + current mobile browsers. Feature-detect push/PWA/offline.
- Lint, types, unit + e2e gates stay.

## 12. Decisions (single list — FEATURES + DESIGN point here)

Nobody guesses these. Block the feature until closed. Rec = suggestion only.

| ID | Question | Blocks | Rec |
|---|---|---|---|
| D-01 | Parent page share → children too? | page share, graph | explicit only |
| D-02 | Internal link exposes target to collaborator? | links, graph | no, needs own grant |
| D-03 | Per-record DB permissions? | DB share | no, whole DB (#717: a share of one record page covers that record's values only) |
| D-04 | Public/anon page links? | share | no |
| D-05 | Concurrent edit policy (CRDT/OT) | co-edit Keep/Pages | spike Yjs first |
| D-06 | Offline conflict policy | offline Keep | keep both copies |
| D-07 | ~~New-account theme~~ **CLOSED 2026-11-12: Auto** for new accounts; existing users keep their theme | theme | — |
| D-08 | Same light/dark start time allowed? | theme | reject |
| D-09 | Alt-drag: which objects + field copy map | PL-4 | blocks + items; drop reminders/shares |
| D-10 | Keep checklist max depth | K-2 | 4 |
| D-11 | Note background images in first Keep? | K-6 | later |
| D-12 | Upload max size, allowed types, orphan cleanup grace | files | 25 MB, allowlist, 7 d |
| D-13 | Reminder time for all-day items | reminders | 09:00 local, day before |
| D-14 | Past-due / missed reminders | reminders | show once late, mark missed |
| D-15 | Quiet hours, per-kind toggles, extra durations (15min…) | reminders | toggles yes, no quiet hours v1 |
| D-16 | Reminders on archived/trashed notes | Keep reminders | archived yes, trash no |
| D-17 | Keep trash retention | K-7 | 30 d |
| D-18 | Pages delete/trash + retention (archive part closed 2026-11-12, PG-1b) | PG-1 | trash 30 d |
| D-19 | DB property type change with bad values | PG-8 | warn, keep raw value |
| D-20 | Pins: custom label/icon? | §3 | no, use page title |
| D-21 | ~~Mobile nav~~ **CLOSED 2026-11-12:** bottom bar was Today · Week · + Add · Keep · More; **now** Today · Calendar · + Add · Keep · Pages, More → account sheet (#88, v3.0.0); opens on Today | §9 | — |
| D-22 | Dormant data (lists, date ideas, people facts, places, ideas, workouts) → import into Keep/Pages? | migration | yes, one-time importer, later |
| D-23 | Outbound calls (link previews, Web Push) — changes "no outbound calls" ops contract | K-3, §8 | push yes; previews server-side, SSRF-guarded, opt-in |
| D-24 | Type cap = 10 total incl. 5 defaults, or 10 custom on top? | PL-6 | 10 total (as drawn) |
| UX-1..4 | **CLOSED 2026-11-12:** type label Exam → **Deadline** (data value stays `Exam`); header owns Home/Week (no in-card toggle); week title "Week of 9 Nov"; global search **Ctrl+K pulled into M3** | UX-AUDIT.md | — |

**CLOSED 2026-11-13 (owner: "take all recs", answers = PHASES.md table):**
D-01 explicit only · D-02 no, target needs own grant · D-03 whole DB · D-04 no · D-05 Yjs spike decides (ADR-008) · D-06 keep both copies · D-08 reject · D-09 items + blocks; never copy reminders, shares, secret flag · D-10 4 · D-11 later · D-12 25 MB; image/pdf/office/zip/txt; orphan grace 7 d · D-13 09:00 local, day before · D-14 show once late, mark missed · D-15 per-kind toggles + `15min`, no quiet hours · D-16 archived yes, trash no · D-17 30 d · D-18 trash 30 d · D-19 warn, keep raw value · D-20 no, page title · D-22 yes, one-time importer in P7 · D-23 push yes; link previews off by default · D-24 10 total incl. 5 defaults.

**v4 (2026-11-26, merged cards 00–31 + F-378/F-379):** `O-1`…`O-12` → `D-25`…`D-36`, then `D-V4-01`…`D-V4-58` → `D-37`…`D-94`, in order. One line each: source id, choice, cards.

| ID | Source | Choice | Cards |
|---|---|---|---|
| D-25 | O-1 | PLAN §7 items 1–8 hold: Slipped one-off/from-completion only; `on_calendar = 0` hidden on Month only; visibility per type; ICS private = Busy, own items; digest text + counts; 10-type cap + starter pack; Markdown `#` = child; voice plugin + `RECORD_AUDIO` note | 03–14, 27 |
| D-26 | O-2 | One release v4.0.0 holds v3.2 + v3.3 + v4.0 scope; no v3.2/v3.3 tags | R1 |
| D-27 | O-3 | Duplicate page copies the database schema only, no records | 17, 22, 26 |
| D-28 | O-4 | Slipped strip starts collapsed on phone landscape only | 04 |
| D-29 | O-5 | Today hides a repeating entry's linked planner block row, keeps "Skip this one" | 03, 09 |
| D-30 | O-6 | Keep `+` while viewing Trash/Archive switches to Notes | — |
| D-31 | O-7 | Voice permission text: "Speech is turned into text by Android's speech service, on your phone when it can." | 13 |
| D-32 | O-8 | Owner does one real-phone dictation test before release; `NEEDS_REAL_PHONE: voice dictation`; never claim it works | 13, R1 |
| D-33 | O-9 | Repeat from completion is hidden for UNTIL or COUNT rules | 09 |
| D-34 | O-10 | A phone toast/snackbar never covers an open BottomSheet's button row | 04, F-378 |
| D-35 | O-11 | Finishing one occurrence resets the series status to `todo` (normal and from-completion) | 09 |
| D-36 | O-12 | Phone landscape with the keyboard open leaves the editor space as is | — |
| D-37 | D-V4-01 | Journeys handle `/setup` and `/login`; desktop asserts Home and uses `/today`; edit a made page | 00 |
| D-38 | D-V4-02 | Keep restore = the #244 route fix; card = tests + docs; restore stays owner-only | 01 |
| D-39 | D-V4-03 | Hints gated on `pointer: fine`; sweep tabs and every sheet; keep the Android title | 02 |
| D-40 | D-V4-04 | No `tz` in `targetDate`; Skip cancels due reminders; undated hides Postpone; postpone queues offline; one combined toast | 03 |
| D-41 | D-V4-05 | Respect `hidden_types`; one bulk endpoint in one undo batch; "N more" count; toast errors; top placement; server-rendered | 04 |
| D-42 | D-V4-06 | `ahead` keeps `getCalendar`; 62-day cap until card 07; own calendars only; `agenda` returns DTOs; native keeps its mapping | 05 |
| D-43 | D-V4-07 | Week `⋯` → Print week; keep the title, hide rail/stats/hints; global + scoped print CSS; desktop only; A4 assertion; `window.print()` | 06 |
| D-44 | D-V4-08 | Calendar feed Settings section; UTC `...Z`, no VTIMEZONE; 120/15 min per IP; no blocks; earliest block length; `maxDays` 400 | 07 |
| D-45 | D-V4-09 | Partial UNIQUE `(calendar_id, ics_uid)`; loose `HH:MM` CHECK; hand-written 0011 + snapshot; owner real-data copy | 08 |
| D-46 | D-V4-10 | Any daily/weekly/monthly rule with no BYDAY qualifies; a PATCH clears it; one reminder per date; whole-row edit; EXDATEs dormant | 09 |
| D-47 | D-V4-11 | Never filter partner rows; type settings have Undo since 4.1.1 (not the Month calendar switch); one `shownOnMonth` helper; 48 dp label | 10 |
| D-48 | D-V4-12 | Admin-only import into the admin's calendar; DTEND/re-import rules; one `undoable()` with created; 2 000-event cap; re-post the File | 11 |
| D-49 | D-V4-13 | "first" = earliest timed/block start; done excluded; push title = digest text; mark attempted only after a live send (amended by D-V4-19); accept 15 min; items+blocks | 12 |
| D-50 | D-V4-14 | Journey adds a timed item; Undo deletes via ItemView; handles setup/login; waits for Saved; no alert | 00 |
| D-51 | D-V4-15 | Gate hints + `N` on phone; coarse test at 900×700 `hasTouch`; hint regex includes double/right click | 02 |
| D-52 | D-V4-16 | Postpone detaches an occurrence; set lives in ItemView + Today sheet; extra C lines; `Needs: 02` | 03 |
| D-53 | D-V4-17 | O-10 toast lift 8 px; bulk move all matching rows; offline toast; query returns `{items,total}` | 04 |
| D-54 | D-V4-18 | Print forces 7 columns at any width; tests 1123×794; no failed-dialog state | 06 |
| D-55 | D-V4-19 | Mark a digest attempted only after a push to a live subscription; an app-only user keeps the Android alarm (**amends D-V4-13**) | 12 |
| D-56 | D-V4-20 | "Life Tracker only listens while this button is on." + O-7; no device check (`NEEDS_REAL_PHONE`); text notes only; `speech.ts`; fixed unavailable toast | 13 |
| D-57 | D-V4-21 | One preset endpoint; `bad_slug` toast; phone `BottomSheet` 48 dp; Study = next unused swatch | 14 |
| D-58 | D-V4-22 | Desktop icon left of the title; phone page-`⋯` row; journal the pages row but keep `revision`; shared `IconPicker`; icon above the title | 16, 18, 21 |
| D-59 | D-V4-23 | Toast Undo trashes the copy (no journal); copy keeps only owned images; remap view configs; hide Duplicate on records/archived/trashed | 17 |
| D-60 | D-V4-24 | Unknown-node line = Markdown mapping only; Colour stays until card 29; defaults Yellow + 💡; new toggle closed; TOC lists all H1–H3 | 18 |
| D-61 | D-V4-25 | Group the feed by `seriesId`; all-day UNTIL/EXDATE date values, timed UTC; every error = 404; one-time URL via form action; `maxDays` 400; UID = series id; private Busy; `/cal/` exempt from CORP | 07 |
| D-62 | D-V4-26 | Drop the `db:generate` clause; snapshot skip note; upgraded-column check; plain owner note; partial UNIQUE index (**amends D-V4-09**) | 08 |
| D-63 | D-V4-27 | Daily/monthly only; shift `end_date`; journal the done copy; `recalcOwner` on `/cycle`; recreate a fired reminder; full copy fields/strings; update DESIGN | 09 |
| D-64 | D-V4-28 | Phone hides Order/Used columns; `shownOnMonth(items)`; filter when the `on_calendar = false` set is non-empty; label "Month calendar" | 10 |
| D-65 | D-V4-29 | First UID wins; trashed rows untouched; Untitled + 300 cap; unknown TZID skipped; inline preview; 1 MB client + server; UTC UNTIL to local; `undoable()` | 11 |
| D-66 | D-V4-30 | Mark after a sent live push; text = local date of `at`; `agenda` counts; alarm id re-added each sync; "Nothing on today." preview; retry on failure | 12 |
| D-67 | D-V4-31 | Create row = child of the edited page; toast Undo trashes and removes the link; empty Recent copy; shared page = own pages, no create; `recent?n=10`; fixed popover | 19 |
| D-68 | D-V4-32 | One row per source page; server snippet, client bolds the title; newest link first; refresh on autosave; show on every page with links | 20 |
| D-69 | D-V4-33 | Link + parent edges; `Depth 1 \| 2` default 2, not saved; empty copy; archived/record pages included; `Needs: 16`; extract `GraphView` | 21 |
| D-70 | D-V4-34 | Owner-only template flag route; `Put under` picker; recent excludes, find/search include; Blank + From template; hide on records/archived/trashed; remove pins | 22 |
| D-71 | D-V4-35 | Empty copy + Add a select property; toast Undo writes the old value; 500 + `Showing N of M`; thread access; Table + Board only; card body opens; first two props | 23 |
| D-72 | D-V4-36 | "Add a date property"; day click creates and leaves a chip; chip/row opens; toast Undo; 220 px rail; gone-property message; 500 cap | 24 |
| D-73 | D-V4-37 | One batched `notesFor` lookup; a VEVENT without UID is skipped "no ID"; a block counts on its start day | 07, 11, 12 |
| D-74 | D-V4-38 | R1 merge = release point; version 4.0.0; RELEASE-NOTES dated 2026-11-26; owner tags; voice wording with no "works" claim; CHAT-HANDOFF v4.0.0; build.gradle derives | R1 |
| D-75 | D-V4-39 | F-378 shield only (since 4.1.1 note creation and typing have Undo); touch/coarse only; toast exempt; 250 ms | F-378 |
| D-76 | D-V4-40 | Every `cycleRow` caller uses the shared shield; touch/coarse; 250 ms; a deliberate double-tap counts once | F-379 |
| D-77 | D-V4-41 | Gallery cover = page cover, else `--ground` + record icon; "No records yet." + New record | 25 |
| D-78 | D-V4-42 | Starter = hidden template copied per tap; `pages.trash` several roots; Rating 1–5 not enforced; Workout title Exercise | 26 |
| D-79 | D-V4-43 | 1 MB; page-`⋯` entry; four-way tone map + `<details>`; file-name root; one batch trash; `[[Title]]` resolves existing first; second import = second tree | 27 |
| D-80 | D-V4-44 | One concatenated `.md`; no `# Title` line; images as links; underline plain; database first-view snapshot; phone BottomSheet + Copy | 28 |
| D-81 | D-V4-45 | `⋮⋮` only; no Move to page; phone long press, no drag; Alt+↑↓ moves the whole selection; editor history only; Shift extends an existing selection | 29 |
| D-82 | D-V4-46 | Add block `id`; `source_id = pageId:nodeId`; absolute reminders only; unticking restores nothing (4.1.1: a deleted to-do that comes back unticked has its reminder again); owner only | 30 |
| D-83 | D-V4-47 | Upload only; a copy keeps the cover only when the copier owns the file; decorative banner + "Page cover" name | 31 |
| D-84 | D-V4-48 | Starter definitions are code; each tap makes a normal page; nothing leaks; one batch Undo (**amends D-V4-42**) | 26 |
| D-85 | D-V4-49 | Callout tone map both directions (`note`/`tip`/`info`/`warning`/`caution`/`danger` keywords); a zero-content file is refused; export uses the first view by position | 27, 28 |
| D-86 | D-V4-50 | Toast lift clamps in phone landscape; the invariant is "never covers the button row" (**amends D-V4-17**) | 04 |
| D-87 | D-V4-51 | A digest is due late after downtime until the local date is marked; an unmarked 23:50 sends once | 12 |
| D-88 | D-V4-52 | Omit zero segments; "Nothing on today." sends nothing | 12 |
| D-89 | D-V4-53 | Microphone rationale copy lives once in the Keep sheet; keep the plugin alias; remove unused res strings | 13 |
| D-90 | D-V4-54 | "(have it)" = exact, case-sensitive name; a slug clash is a separate `bad_slug` check | 14 |
| D-91 | D-V4-55 | A copy of a shared page goes to my root; my own page copies below the source (**clarifies D-V4-23**) | 17 |
| D-92 | D-V4-56 | The page being edited never appears in Recent or search; no self-link | 19 |
| D-93 | D-V4-57 | CI-only generous waits (10 s/90 s/2 retries); the local gate keeps 5 s/60 s/0 | 24 |
| D-94 | D-V4-58 | Drag drop line = `--accent`; DESIGN line 124 updated | 29 |

**CLOSED 2026-11-26 (owner O-1…O-12 + every sprint decision):** the 70 rows above are D-25…D-94 — 12 owner decisions then 58 sprint decisions in order, no id skipped or reused. Amendments: D-V4-19 → D-V4-13, D-V4-26 → D-V4-09, D-V4-48 → D-V4-42, D-V4-50 → D-V4-17; D-V4-55 clarifies D-V4-23 and D-V4-58 changes DESIGN §2.8 only.

## 13. Milestones (single numbering — M0..M8)

| M | Ships | Needs closed |
|---|---|---|
| M0 | Spikes: Tiptap + Svelte 5, graph lib, file streaming, Web Push. ADRs. Baseline from CI. | — |
| M1 | X fix, global undo, Alt-drag, Auto theme + schedule, custom item types + type bar + type flags, Preferences planner defaults (timezone, region, quick-add target, block length), visible hours on user, 8 badge colours, header (Keep/Pages links + pins table), attachment store, reminder skeleton | D-08, D-09, D-12, D-24 |
| M2 | Keep core: notes, checklists, labels, binders, pin, archive, trash, search, images/files · **phone Today screen + bottom bar** (glance + quick add + quick note) | D-10, D-11, D-17 |
| M3 | Pages core: tree, editor, blocks, `/` menu, links, search, pins, archive + suggestions · global Ctrl+K search (pages, notes, items, actions) | D-18 |
| M4 | Databases: props, records, table view, sort/filter, saved views, record pages | D-19 |
| M5 | Graph | — |
| M6 | Reminders + Web Push, all modules | D-13..D-16, D-23 |
| M7 | Sharing (Keep + Pages + files), co-edit, Keep import/export | D-01..D-06 |
| M8 | Rest of mobile (Week/month/Pages read views), PWA install, offline Keep, tour, help, a11y/perf pass | D-06 |

**Release plan (owner 2026-11-13):** no per-milestone releases. Live stays v1.1.0; all M0–M8 built on branch `v2`, then release prep + one big **v2.0.0** deploy. Build order + gates = `PHASES.md` (P0 = M0, P1 = M1 … P8 = M8, P9 release prep, P10 v2.0.0). Mobile considered in every phase; P8 = finished, not first look.

## 14. Done checklist (product level)

Planner: no regressions · X fixed · Ctrl+Z global with toast · Alt-drag dup.
Theme: 3 modes · KL default · schedule editable · no view switching.
Keep: route · notes + nested checklists · images/drawings/links/files · labels ≠ binders · pin/archive/trash/search · reminders.
Pages: nest · blocks · `/` · tables ≠ DBs · records as pages · links survive moves · graph from real links · workout tracker buildable · ≤3 pins · no leaks.
Reminders: 5 commands · many per item · recalc on move · push degrades OK.
Mobile: opens on Today · + Add and Keep 1 tap · touch · installs · honest offline.
Onboarding: once · skippable · saved · help page.

## 15. Change control

Scope change = say what, why, what it touches, which test changes, migration needed. Update this file before treating it as baseline. Implementation convenience never deletes a requirement.

## FIX LOG (v1.0 → rev 1.1)

1. State: v1.0 said "deploy next"; site live on v1.1.0 → §0.
2. Header had no Pages entry when 0 pins (PRD 5.2 vs FS 2.3) → added Pages link.
3. Three decision lists with clashing ids (PRD D-01..15, FS D-01..20, TDD T-01..15; e.g. D-05 = co-edit in one, Alt-drag in other) → one list §12.
4. Three release schemes (PRD Release 1–8, FS M1–M8, TDD Phase 0–8) disagreed on where reminders/sharing land → one M0–M8 §13.
5. FS priority labels P0–P3 clash with repo phases P1/P2/P3 → FEATURES uses KEEP/CORE/EXT/LATER.
6. Keep R2 "integrates notifications" before the reminder system existed → reminders all in M6.
7. Test-count quote removed → CI is truth.
8. Outbound calls (push, link previews) break the SERVICE-HANDOFF "no outbound calls" contract → D-23.
9. Old dormant module data had no plan → D-22.
10. Memory: owner wanted `/remind15min` + per-kind toggles; v1.0 silent → noted under D-15.
12. Page archive added (PG-1b): second-brain graph keeps archived pages; sidebar stays short.
11. Mobile direction set: phone = Today glance + capture, not calendar planning; Today screen moved up to M2 (D-21 closed).
