<p align="center">
  <a href="https://tv.stim.at">
    <img src="assets/icon/tvlog-icon.svg" width="120" alt="The tvlog app icon: a line-drawn TV on a dark tile">
  </a>
</p>

<h1 align="center">tvlog</h1>

<p align="center">
  <em>a diary for the TV you watch.</em><br>
  log episodes fast, tag them freely, and keep the records in your own
  <a href="https://atproto.com/">atproto</a> account.<br>
  <a href="https://tv.stim.at"><strong>tv.stim.at</strong></a>
</p>

<!--
  Screenshot row goes here once there are images without personal data, e.g.:
  <p align="center">
    <img src="docs/readme-home.png" width="30%" alt="…">
    <img src="docs/readme-show.png" width="30%" alt="…">
    <img src="docs/readme-history.png" width="30%" alt="…">
  </p>
-->

---

I wanted my watch history to be mine: years of Trakt plays moved somewhere I control, in a format
other apps can read, with a UI built around how I actually log (quick diary entries and lots of
tags) rather than reviews and ratings.

tvlog is a mobile-first web app (install it to your home screen as a PWA) for logging the TV you
watch. TV only: there is no movie search or logging.

### Where it's at

A personal project with a small audience: me and some friends. Any atproto account can sign in,
but new accounts are capped, and things change often.

## What it does

- **Log a watch** of an episode, a season or a whole show, now or earlier (a day, a month, a year,
  or "date unknown"), with tags and a note. Rewatches are their own entries.
- **Shelves and lists**: Watching, Watched, Watchlist, Favorites, and lists you make yourself.
  Each list you make can be public, friends-only (your tvlog mutuals) or private.
- **History, stats and badges** (binges, pace) worked out from your logs.
- **People**: profiles, follow on tvlog, a Activity row of what the people you follow are watching (plus a one-time nudge for people who follow you, or your Bluesky follows who are here, only if you ask), follower counts on every profile, Find friends
  showing what the people you follow are watching.
- **Notes can be public, friends-only or private.** Friends-only notes are readable only by your
  mutual follows on tvlog; private notes only by you.
- **Trakt import** from Trakt's official export zip.
- **Works offline, read-only**, for signed-in pages you've already opened (the installed app's
  service worker keeps saved copies and shows them only when the server can't be reached;
  saving anything needs a connection).

## Your data

Everything you write lives in your atproto account (with Bluesky, another provider or your own
PDS), not in tvlog. Sign-in is atproto OAuth, asking only for tvlog's own record types: tvlog can't
see or touch your Bluesky posts, follows or profile. Without an account, "Create an account" on the
sign-in screen makes one with a provider you choose (Bluesky, Blacksky, Eurosky, and others); tvlog
never hosts it. If tvlog disappeared, your history would still be in your account.

| NSID | Kind | Where it lives |
| --- | --- | --- |
| `at.stim.tv.log` | record | public repo: one diary entry (a watch, with date, tags, note) |
| `at.stim.tv.list` | record | public repo: a shelf (Watching, Watched, Watchlist) or a public list you made; a friends-only list in the friends space, a private one in the diary space |
| `at.stim.tv.listItem` | record | one show on a list (with watched episodes on a shelf; optional `position` on a list you made: your order), wherever its list lives |
| `at.stim.tv.favorite` | record | public repo: a favorite show (optional `position`: your order) |
| `at.stim.tv.favoriteSeason` | record | public repo: a favorite season (optional `position`) |
| `at.stim.tv.favoriteEpisode` | record | public repo: a favorite episode (optional `position`) |
| `at.stim.tv.follow` | record | public repo: following someone on tvlog |
| `at.stim.tv.like` | record | liking a note: public repo for a public note, the liker's friends space for a friends-only one |
| `at.stim.tv.reply` | record | a plain-text reply on a note: public repo for a public note, the replier's friends space for a friends-only one |
| `at.stim.tv.settings` | record | public repo: where your diary and notes live, and your tvlog display name |
| `at.stim.tv.note` | record | a space only: a private note (diary space) or a friends-only note (friends space) |
| `at.stim.tv.watchlistItem` | record | a space only: one show on a shared watchlist |
| `at.stim.tv.diary` | space type | your private space: private notes and lists, or the whole diary |
| `at.stim.tv.friends` | space type | your friends-only notes and lists; members are your tvlog mutuals |
| `at.stim.tv.watchlist` | space type | a shared watchlist any member can add to |
| `at.stim.tv.permissions` | permission set | the space permissions the sign-in asks for |
| `at.stim.tv.authApp` | permission set | the public-repo collections above, as one consent entry |

Anything in the public repo is public, like a Bluesky post. Spaces are atproto's permissioned data
(in beta): only the people in a space can read it.

tvlog uses its own lexicons so its records can change shape without waiting on anyone else. The
list records keep [Popfeed](https://popfeed.social)'s field names, so mapping between the two is
mechanical. Full shapes and rules: [docs/lexicons.md](docs/lexicons.md) and
[docs/records.md](docs/records.md).

## How it works

```mermaid
flowchart LR
  B["Browser / PWA"] <--> S["Next.js server"]
  S <-->|"OAuth, read + write records"| P[("Your PDS")]
  S -->|"titles, posters"| T[("TMDB")]
  S <--> I[("SQLite index")]
  J["Jetstream"] -->|"live commits"| I
```

- One Next.js 15 app (TypeScript, Tailwind) is both the UI and its backend. The browser only talks
  to tvlog; tvlog talks to PDSes and TMDB, so the TMDB key stays on the server.
- Your PDS is the source of truth. Writes always go there.
- A small SQLite index (the "appview") keeps a copy of signed-in accounts' records, fed by backfill,
  Jetstream and tvlog's own writes, so pages and the Activity row are fast. It can be thrown away and
  rebuilt from the PDSes.
- Records store TMDB ids, not metadata; titles and posters come from TMDB, cached on disk.
- Private and friends-only notes use atproto spaces; for friends' notes the server stores only
  metadata (whose note, which episode) on disk, never the text.

More: [architecture](docs/architecture.md), [access patterns](docs/access-patterns.md),
[badges](docs/badges.md), [deploy](docs/deploy.md), [configuration](docs/config.md).

## Running it locally

Needs Node 22.20 or newer (the built-in `node:sqlite`; older 22.x can't bind the numbered
parameters the index uses) and a
[TMDB API key](https://www.themoviedb.org/settings/api). There is no `.env.example`; put these in
`.env.local`:

| Variable | |
| --- | --- |
| `TMDB_API_KEY` | required |
| `SESSION_SECRET` | 32+ characters. Required in production (the server refuses to start without it); `next dev` falls back to a dev constant |
| `TVLOG_DATA_DIR` | optional: where sign-ins, the index and caches are kept. Unset, they're in memory and the index is off |
| `TVLOG_HOSTS` / `BASE_URL` | optional: the public origin(s); defaults to `http://localhost:3000` |

Every other variable (ops switches, limits, upstreams) is in [docs/config.md](docs/config.md).

```sh
npm ci
npm run dev        # http://localhost:3000
npm run typecheck
npm run lint
npm test           # typecheck + every scripts/*-check.* (offline, no secrets)
```

Locally, sign in with a password at `/login?password` (password sign-in is for testing only:
`next dev` and previews; production needs `TVLOG_PASSWORD_SIGNIN_KEY`, see docs/config.md); OAuth
needs the app on a public https URL. The feature
checks are plain scripts (`node scripts/<name>-check.ts`, or `npm test -- <name>`); CI
(`.github/workflows/ci.yml`) runs typecheck, lint and `npm test` on every push to main and
every pull request.

**Deploying.** Production is one Docker container (`infra/Dockerfile`, `infra/compose.yaml`) on a
Synology NAS at home, behind Cloudflare, answering on several domains, with a data volume for
sign-ins, the index and caches. Details, and the order some releases need:
[docs/deploy.md](docs/deploy.md).

The repo also serves as a test bed for [Aviator](https://aviator.co) verify: `.aviator/` holds the
preview script and the verify skill.

## Where it's going

Toward a more social tvlog. Friends' activity, follows, profiles and friends-only notes are in.
Directions the docs sketch, with no dates:

- **Watch parties**: a shared space per party, with invites, RSVPs and comments
  ([plan](docs/plans/watch-parties-v1.md)).
- **"No longer watching"**: mark a show as dropped, with an optional note why
  ([ideas](docs/ideas.md)).
- **Private notes kept like friends' notes**: text held briefly in memory, only metadata on disk.

## Credits

This product uses the TMDB API but is not endorsed or certified by TMDB.

Built on the [AT Protocol](https://atproto.com) and its spaces beta. List field names follow
[Popfeed](https://popfeed.social).

[MIT](LICENSE)
