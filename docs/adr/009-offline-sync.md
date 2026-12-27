# ADR-009 — Offline

Status: **Accepted (P8, 2026-11-14)**, rewritten 2026-11-23 to match the shipped design (#105 in v3.0.0, #205, #304). Implements D-06 ("keep both copies") for Keep notes. The P8 first cut (shell only, Keep notes only) is replaced by the text below.

## Decision
- Service worker (`app/static/sw.js`) has two caches.
  - `lt-shell-v2`: hashed build files (`/_app/immutable/*`), manifest, icons, `/offline.html`.
  - `lt-data-v1`: last-seen page navigations, `__data.json` and GET `/api/*` (not `/api/reminders/inbox`, not `/healthz`), so the app opens with no signal. Capped at 300 entries and 14 days. Never `/login` or `/setup`.
  - Sign-out wipes `lt-data-v1`; so does a 401 / 403 / redirect to `/login` (the device must not keep another viewer's data); a 404 for something stored (also one inside a `__data.json` reply, which is never stored) drops only what can belong to it: pages / databases / records → all stored ones and files; Keep note → stored notes and files; else only itself (v4.1.1).
- Navigation with no network and no cached copy → offline page. Writes with no network: Keep and planner (below) wait on the device; any other write → "You're offline. Not saved." (never fake success). Badge at the top: "offline", then "Waiting to sync".
- Queues (`lib/client/offline.ts`, localStorage), sent in order when back online:
  - Keep notes: one entry per note (latest text, first base revision, `editedAt`).
    - 409 (the server copy changed later than `editedAt`, or the revision is stale) → server copy kept, mine saved as a new note "… (offline copy)". Both kept (D-06). The toast says how many.
    - 400 / 403 / 404 → dropped (unshared, deleted).
  - Planner: adds, ticks and field edits of items and blocks (`ActionOp`, each with `editedAt`; a PATCH joins only the last unsent entry of its series with the same path and scope, else it queues behind). Server rule (`repo/items.ts`, `repo/blocks.ts`): if the row's `updatedAt` is later than `editedAt`, the server version stays and the offline edit is dropped. One date of a series leaving it (own row, deleted) does not raise the series' `updatedAt`. "All items" / "following" does: the PATCH answer carries the row's `updatedAt` before and after (`queued`), and the client stamps its later edits of that series made since `before` with `after`, never with its own clock, so a stored answer sent again cannot beat someone else's newer change. The same answer says where the sent date went (moved day, own row), and later entries follow it. Same 400 / 403 / 404 drop.
  - Network, 401, 408, 429 and 5xx keep the rest of the queue for next time.
  - Each entry and draft belongs to one account: only that account sees, counts or sends it. Every `/api` request carries `x-lt-user` (`apiFetch`, or `apiRaw` for files and keepalive); the server answers 401 when the session is another account's. A tab whose account is no longer the one signed in stores what is typed, sends nothing (forms too) and goes to `/`. Add drafts are keyed by account; 4.1.0 drafts are claimed at the first signed-in load, by the account last signed in if one is recorded. Item notes and a non-repeating title still being typed join the queue before the tab leaves; other half-typed boxes keep the tab where it is. A page draft based on a newer revision is never replaced by text from an older copy. Entries saved by 4.1.0 go to who is signed in at the first page load; else they are held, and each account that signs in is asked whether they are its own (never shown the text; focus on "No"; only pressing "No" declines for good, closing asks again at the next page load).
  - On 401, open editors store what the server may not have before the page goes to `/login`: Keep and desktop quick add use the queues, a page keeps one draft (revision it was based on; a newer server copy = "changed elsewhere"; a copy on screen older than the draft = the draft waits). If the device cannot store it, the page stays.
  - Sign-out removes that account's queue entries and drafts (after a successful sign-out only), in every open tab.
- Pages, databases: online only (FEATURES §10 "Offline Pages = later"), except what the data cache shows read-only.

## Why localStorage, not IndexedDB (DESIGN §17 said IndexedDB)
Text notes are small; one sync API, no wrapper library. `shortcut:` comment in `lib/client/offline.ts`. Move to IndexedDB if files/images ever go offline.
