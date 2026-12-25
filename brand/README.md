# Dudi Ari logo

Owner picked it 2026-12-20: logo A, centred. A striped sun over its reflection; together they make one circle in the middle of the square. Goes into the app in **4.4**. Until then the app keeps the Life Tracker icon.

| File | Use |
|---|---|
| `logo.svg` | the logo. Navy square, no rounded corners (systems cut their own) |
| `logo-mark.svg` | same, no background: dark surfaces only |
| `logo-one-colour.svg` | print, light surfaces |
| `favicon.svg` | 16 px drawing: one stripe, whole-pixel edges |
| `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png` | drop-in for `app/static/`, same names. The first two have round corners built in; the last two are square because the phone cuts them |
| `android-foreground.svg`, `android-one-colour.svg` | launcher icon (108 grid), themed icon and `ic_stat_reminder`. Background is flat `#00003D` |
| `drafts-2026-12-20.png` | the three first drafts. B and C were not picked; A here is the old off-centre one |

- Colours: navy `#00003D`, yellow `#F3D053` fading to pink `#F3A2BD`, lilac `#B6B1D9`. These are the app's own.
- Do not move, stretch, recolour or add a glow. Below 32 px use `favicon.svg`.
- Changed an SVG? `node wireframes/roadmap/brand/make-icons.mjs`, then `node wireframes/roadmap/shoot.mjs`.
- 4.4: this folder moves to `/brand/` in the repo. Name and logo are not under MIT (`TRADEMARK.md`).
