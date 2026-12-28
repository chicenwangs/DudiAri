# Release notes

Two readers, two texts. Never mix them.

| | For people | For AI agents |
|---|---|---|
| Where | `docs/releases/vX.Y.Z.md`, shown on the GitHub release page | the release's section in `docs/BUILD-NOTES.md` |
| Answers | What is new for me? Do I have to do something? | What changed, where, which issue, which migration, test counts |
| Length | read in one minute | as long as needed |

## Past releases

| Version | Date | Database | What it was |
|---|---|---|---|
| v4.4.0 | 2026-12-29 | 0015 | DudiAri, Notes, feature switches ([notes](v4.4.0.md)) |
| v4.3.0 | 2026-12-28 | 0014 | Better pages and Keep ([notes](v4.3.0.md)) |
| v4.2.1 | 2026-12-28 | 0014 | Data safety ([notes](v4.2.1.md)) |
| v4.2.0 | 2026-12-28 | **0014** | New Add, one item for calendar and planner ([notes](v4.2.0.md)) |
| v4.1.1 | 2026-12-23 | 0012 | Undo, saving and repeating items ([notes](v4.1.1.md)) |
| v4.1.0 | 2026-12-11 | 0012 | Offline, saving and phone fixes ([new-format sample](v4.1.0.md)) |
| v4.0.0 | 2026-12-02 | **0012** | Planner, Keep and Pages overhaul |
| v3.1.2 | 2026-11-24 | 0010 | Bug fixes |
| v3.1.1 | 2026-11-20 | 0010 | Removed a page added by mistake |
| v3.1.0 | 2026-11-20 | 0010 | Bug fixes, accessibility |
| v3.0.0 | 2026-11-18 | **0010** | Phone overhaul, repeating items, security |
| v2.0.4 | 2026-11-14 | 0008 | Better widgets, phone fixes |
| v2.0.3 | 2026-11-14 | 0008 | First Android app |
| v2.0.2 | 2026-11-14 | 0008 | Phone and notification fixes |
| v2.0.1 | 2026-11-13 | 0008 | Fixes |
| v2.0.0 | 2026-11-13 | **0008** | Keep, Pages, databases, reminders, sharing |
| v1.1.0 | 2026-11-09 | 0002 | See the GitHub page |
| v1.0.0 | 2026-11-08 | 0002 | First release |

Database = last migration in that version; **bold** = this release changed it. Dates = GitHub publish date (UTC).
Full text of v2.0.0 to v4.1.0: `docs/v2/RELEASE-NOTES.md` (closed: add nothing there). Exactly what GitHub shows: `gh release view v4.0.0`.

## Format for people

Copy this. Drop any section that would be empty. Keep the order.

```markdown
# vX.Y.Z: two to five plain words

One or two sentences: what this release is about and who notices it.

> [!IMPORTANT]
> Only if the reader must do something, or something they use goes away. Say what to do.

## Highlights
- **The best thing.** What you can do now, in one sentence.

## New
- **Keep:** …

## Better
- **Phone:** …

## Fixed
- **Pages:** … ([#123](https://github.com/chicenwangs/DudiAri/issues/123))

## How to update
- **Server:** back up, then set `APP_VERSION=X.Y.Z` and run `docker compose pull app && docker compose up -d app`.
- **Android:** the app offers the update, or install the APK below.
- **Database:** no change. To go back, set the old version. / Changes your database. To go back, restore the backup.

<details>
<summary>All changes</summary>

- Every other fix, one line each, with its issue number.

</details>
```

## Rules

1. First line = the title, `# vX.Y.Z: two to five plain words`. The release stops without it.
2. One change per line, 20 words at most. Two changes = two lines.
3. Start with the part of the app in bold: Home, Planner, Keep, Pages, Databases, Sharing, Phone, Android, Server.
4. Write what the person sees, not how it was built. "Notes written offline no longer disappear", not "the queue takes a lock".
5. Highlights: 3 at most, and none for a small fix release. New, Better, Fixed: 7 lines each at most. The rest goes under "All changes".
6. Never in here: file names, migration numbers, test counts, card or finding ids, milestones, what is *not* in the release.
7. Security: "Security fixes. Please update soon." No details: the repo is public.
8. One picture at most, only for a big visual change.
9. No list of pull requests, no AI credit, no emoji headings.
10. Read it aloud once. If a friend who uses the app would not understand a line, rewrite it.

## When

- In the release pull request, with the version bump: write `docs/releases/vX.Y.Z.md`, the `BUILD-NOTES.md` section, and a row in the table above.
- `release.yml` takes the title and text from this file (PR 903). No file, a wrong title or another app version: the release stops before it builds anything.
