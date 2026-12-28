# AGENTS.md

This file provides guidance to AI coding agents when working with code in this repository.

## What This Is

Once is a Chrome Extension (Manifest V3) that limits visits to distracting websites to once per hour. Users pick sites to block via an options page; the extension tracks visit timestamps and shows a blocking overlay with a countdown timer on repeat visits within the hour.

## Commands

- **Build**: `npm run build` — production build to `build/`
- **Dev**: `npm start` — builds, watches for changes, and launches Chrome with the extension loaded
- **Test**: `npm test` — TypeScript check, production build, and Puppeteer integration tests via Mocha
- **Single test**: `npm run build && npx mocha test.js --grep "pattern"`

Tests are end-to-end only (Puppeteer launches Chrome with the extension). No unit test framework is configured. The pre-commit hook (Husky) runs `npm test`.

## Architecture

Three entry points, bundled by esbuild (`utils/build.js`):

1. **Background Service Worker** (`src/pages/Background/index.js`) — Checks whether the current route is a selected homepage and whether its cooldown is active. In normal mode, the cooldown starts when a tab with an allowed homepage visit navigates to a different site, or when the user closes a tab on a selected site. Aggressive mode starts a shared cooldown on the first allowed homepage visit.

2. **Content Script** (`src/pages/Content/index.js`) — Runs where the manifest matches. Sends `checkWebsite` on load, on same-document path changes, and when Chrome restores the page from the back/forward cache. Shows a blocking overlay or a first-visit banner. Uses inline CSS to avoid style conflicts with host pages.

3. **Options Page** (`src/pages/Options/`) — React class component (`Options.tsx`) with `react-select` multi-select. Saves blocklist to `chrome.storage.local` as `onceBlockedWebsites`. Special handling: selecting X or Reddit adds URL variants (e.g., `x.com/home`, `old.reddit.com`).

Settings, cooldowns, and stats live in `chrome.storage.local`. Keep per-tab tracking in `chrome.storage.session` and store only selected hostnames. Do not store full URLs or track unselected hosts.

## Key Details

- Mixed TypeScript (Options page `.tsx`) and JavaScript (Background, Content, build scripts, tests)
- `tsconfig.json`: strict mode, `jsx: "react-jsx"`, target es5
- To add a selectable site, update `src/pages/Options/default-websites.tsx` and `src/manifest.json`. Add alternate homepage URLs to `src/shared/homepage-aliases.json` so they share the existing site's cooldown. The build generates content-script matches for aliases and query strings.
- Keep blocking scoped to homepage routes. For redirect fixes, verify that the final homepage shares the existing cooldown and that an article or other interior page stays accessible.
- Build output goes to `build/` (gitignored); manifest version/description are injected from `package.json`
- Prettier config: single quotes, trailing commas (es5), always arrow parens
- Color scheme: primary `#8e97fd`, text `#19191b`, font "DM Sans" from Google Fonts

## Commit messages

Use Conventional Commits v1.0.0 for every commit. See the [commit-message format and examples](README.md#commit-messages).
