# Dudi Ari logo

Owner picked it 2026-12-20: logo A, centred. A striped sun over its reflection; together they make one circle in the middle of the square.

| File | Use |
|---|---|
| `logo.svg` | the logo. Navy square, no rounded corners (systems cut their own) |
| `logo-mark.svg` | same, no background: dark surfaces only |
| `logo-one-colour.svg` | print, light surfaces |
| `favicon.svg` | 16 px drawing: one stripe, whole-pixel edges |
| `android-foreground.svg`, `android-one-colour.svg` | launcher icon (108 grid), themed icon and `ic_stat_reminder`. Background is flat `#00003D` |
| `make-icons.mjs` | regenerates the PNG icons from `logo.svg` (`node brand/make-icons.mjs`) |

- Drop-in PNG/SVG icons live in `app/static/` (`favicon.svg`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`).
- Colours: navy `#00003D`, yellow `#F3D053` fading to pink `#F3A2BD`, lilac `#B6B1D9`. These are the app's own.
- Do not move, stretch, recolour or add a glow. Below 32 px use `favicon.svg`.
- Name and logo are not under MIT (`TRADEMARK.md`).
