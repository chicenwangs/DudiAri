# Contributing to Dudi Ari

Thank you for helping improve Dudi Ari (formerly Life Tracker). This guide covers setup, checks, and pull request conventions.

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). For security issues, read [SECURITY.md](SECURITY.md) instead of opening a public issue. For brand and naming rules on forks, see [TRADEMARK.md](TRADEMARK.md).

## Fork and branch

1. Fork the repository on GitHub and clone your fork.
2. Create a topic branch off `main`:
   - `fix/123-short-name`
   - `feat/short-name`
   - `docs/short-name`
   - `chore/short-name`
3. Keep each pull request focused on one topic.

## Local setup with sample data

**Node.js 22** is required (`engines.node` is `>=22 <23`). Newer majors break the native `better-sqlite3` build.

```bash
mkdir -p data/seed
cp .env.example app/.env
```

Set `APP_SECRET` (32+ characters) and `SETUP_TOKEN` (20+ characters, or leave empty after seeding) in `app/.env`, then install dependencies and create a throwaway database with sample data:

```bash
cd app
npm install
npm run db:seed:phone
```

`npm run db:seed:phone` creates a fresh SQLite database at `../data/phone-dev.db` and writes a generated throwaway login to `../data/TEST-LOGIN.txt`. Both files live under `data/`, which is gitignored — never commit anything from `data/`.

Start the dev server against the sample database:

```bash
DATABASE_PATH=../data/phone-dev.db npm run dev
```

On PowerShell:

```powershell
$env:DATABASE_PATH = '../data/phone-dev.db'
npm run dev
```

The app runs at `http://localhost:5173`. Avoid running two Vite servers on the same checkout because they share `.svelte-kit`.

## Checks before pushing

Run these from `app/`:

| Command | What it does |
| --- | --- |
| `npm run lint` | Prettier check and ESLint |
| `npm run check` | `svelte-kit sync` and `svelte-check` type check |
| `npm run test:unit` | Vitest unit tests |
| `npm run test:e2e` | Playwright desktop end-to-end tests |
| `npm run test:e2e:phone` | Playwright phone and landscape end-to-end tests |

Run `npm run format` to apply Prettier formatting if `npm run lint` reports style issues.

If you change `mobile/`, build and test the Android project with JDK 21 and the Android SDK:

```bash
cd mobile
npm ci
npx cap sync android
cd android && ./gradlew assembleDebug testDebugUnitTest
```

## Using AI tools

AI-assisted contributions are welcome if you follow these rules:

- **Issue first:** Open or claim an issue before generating a larger change so scope stays clear.
- **Test first:** Write a test that reproduces the bug or defines the behavior, watch it fail, then implement the change.
- **Review every line:** You are responsible for the accuracy, security, and maintainability of everything you submit.
- **Honest disclosure:** Tick the **AI-assisted changes** checkbox in the pull request template and note how the changes were verified.

## Commit and PR hygiene

- **Commits:** Use short, single-topic messages such as `fix(#123): preserve end date on repeat edit`, `feat: ...`, `test(#123): ...`, `docs: ...`, or `chore: ...`.
- **Pull requests:** Title says what changes for the user in plain words. Include the template sections: **What**, **Why** (`Closes #123`), **Proof** (failing test before, passing test after, suites run), **Pictures** (before/after for UI changes), and **Not done or not tested**.
- **Issues:** Use the issue forms for bugs and features. Include severity (`S1`–`S4`) and platform (`desktop` / `mobile`) when relevant.
- **No private data:** Never post real user data, tokens, private server URLs, or unpatched security details in commits, issues, or pull requests.
