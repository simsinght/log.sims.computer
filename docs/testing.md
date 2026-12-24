# Testing

`npm test` runs the typecheck and then every offline check script in `scripts/`. The checks are plain Node scripts, not a test framework: each one prints `ok` / `FAIL` lines and exits non-zero on a failure. They need no network, no secrets and no local state. A few browser and live checks exist outside `npm test` and need a running server or real accounts.

```mermaid
flowchart LR
  T["npm test<br/>scripts/run-checks.mjs"] --> TC["tsc --noEmit"]
  T --> C["every scripts/*-check.ts / .mjs<br/>one Node process each"]
  C --> L["scripts/app-loader.ts<br/>(@/ alias, stubs)"]
  CI[".github/workflows/ci.yml"] --> T
```

## What `npm test` runs

`scripts/run-checks.mjs`:

1. `tsc --noEmit` (skipped when names are given).
2. Every file in `scripts/` matching `*-check.ts` or `*-check.mjs`, in name order, each with `node --no-warnings` in its own process. A failure doesn't stop the rest; a summary lists every step with its time, and the exit code is non-zero if anything failed.

Run a subset by name: `npm test -- hosts identity` runs `hosts-check.*` and `identity-check.*`. Run one directly: `node scripts/hosts-check.ts`. Node runs the `.ts` files itself (type stripping), so the checks need Node 22.20 or newer like the app.

Run the full suite with a fresh, empty data directory, for example `TVLOG_DATA_DIR=$(mktemp -d) npm test`, so nothing from a local server leaks in. (`app-loader.ts` unsets `TVLOG_DATA_DIR` for checks that load app modules.)

Some checks compare documentation with code and fail when they drift:

- `config-docs-check.ts`: every environment variable the code reads is a row in [config.md](./config.md), every row is still read, `process.env` is read only in `src/lib/config.ts` and its listed exceptions, and the README links the table.
- `tmdb-credit-check.ts`: the README carries the TMDB attribution sentence exactly as Settings does.
- `docs-links-check.mjs`: every relative link, `#anchor` and HTML image source in `README.md` and `docs/` resolves, every Mermaid block starts with a known diagram type, and no doc prints the owner's DID.

## CI

`.github/workflows/ci.yml` runs on every push to `main` and every pull request, on Node 22.20.0 (the minimum) and the latest 22.x (what the image runs): `npm ci`, `npm run typecheck`, `npm run lint`, `npm test`. Under CI (`CI=true`) checks that would otherwise skip without `openssl` fail instead.

## How a check is built

- **Pure modules** are imported directly: `await import("../src/lib/seasonTitle.ts")`.
- **App modules** that use the `@/` alias or server-only pieces import `./app-loader.ts` first, then the app's modules with `await import(...)`. The loader maps `@/` to `src/`, transforms TypeScript, resolves `server-only` to an empty module, turns the TMDB disk cache off with a dummy key, and swaps the session, the authed agent, the appview service and guest tiers for stubs. A check puts its fake agent in `globalThis.__tvlogFakeAgent` and its session in `globalThis.__tvlogFakeSession`, and stubs `fetch` itself.
- **Fake servers**: many checks stand up an in-memory PDS or OAuth server (for example `rate-limit-check.ts` enforces the points budget, `import-resume-check.ts` kills and resumes an import, `signup-providers-check.ts` drives the real OAuth client against a fake authorization server). `home-cache-check.ts` runs the real `public/sw.js` in a Node VM.
- **Source checks**: some read a component's source and assert a property of it (for example `tmdb-credit-check.ts` on the Settings page).

## Adding a check

1. Create `scripts/<name>-check.ts` (or `.mjs`). `npm test` picks it up by its name.
2. Start with a comment saying what it checks and how to run it, then the local `check(name, cond, detail?)` helper the other checks use (copy it from any check), and end with `process.exit(1)` when anything failed.
3. Keep it offline and deterministic: no real network (stub `fetch` or use a local fake server), no secrets, a fake clock where time matters, a temporary directory for files.
4. Run it alone, then the whole suite.

## Outside `npm test`

| Script | What it does | Needs |
| --- | --- | --- |
| `scripts/page-push-pw.mjs` | Browser check of the page push at iPhone size in WebKit (Chromium if WebKit isn't installed): a tap slides the new page in over a copy of the old one, back during a push takes it down, back and forward animate nothing, reduced motion animates nothing. Optional frame capture. | a running server signed in as a test account, Playwright in `PLAYWRIGHT_DIR` |
| `scripts/space-probe.mjs` | Live two-account check of atproto spaces on a spaces PDS: create, members, a write, a member's credentialed read and a non-member's refusal | two test accounts' credentials |
| `scripts/space-probe-accounts.mjs` | Creates the two probe accounts for the above | the PDS admin password, typed in |
| `scripts/import-trakt.ts` | The CLI importer (not a check): writes a Trakt export to an account with an app password | an account |
| `scripts/publish-lexicons.mjs` | Publishes the lexicons (not a check); `--dry-run` prints the plan | the lexicon authority account |
| `scripts/build-icons.mjs`, `scripts/make-splash.mjs`, `scripts/outline-og-text.py` | Regenerate icons, iOS launch images and the card's outlined text ([link previews](./link-previews.md)) | sharp; Playwright; fonttools |

The repo is also a test bed for Aviator verify: `.aviator/` holds the preview setup script and the verify skill.
