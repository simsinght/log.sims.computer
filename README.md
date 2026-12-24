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

---

tvlog is a mobile-first web app for logging the TV you watch; install it to your home screen and it behaves like a phone app. Everything you log is stored as records in your own atproto account (Bluesky's, another provider's, or your own server), not in tvlog. It is TV only: there is no movie logging.

It is a personal project with a small audience. Any atproto account can sign in, new accounts are capped, and things change often.

## What it does

- **Log a watch** of an episode, a season or a show: now, at an earlier time, day, month or year, or "date unknown", with tags and a note. Rewatches are their own entries.
- **Shelves and lists**: Next up on the home, Watching, Watched, Watchlist, favorites, and your own lists, each public, friends-only or private.
- **Stars and reviews** for shows and seasons, optional; a show you've finished offers Review instead of Log.
- **History, stats and badges** (binges, pace), with search and filters.
- **People**: follow others on tvlog, see what they are watching in Activity, profiles with follower counts, Find friends, likes and replies on notes, in-app notifications.
- **Notes can be public, friends-only or private.** Friends-only notes are readable only by your mutual follows on tvlog; private notes only by you.
- **Trakt import** from Trakt's official export zip, ratings and lists included.
- **Works offline, read-only**, for pages you've already opened in the installed app.

## Your data

Sign-in is atproto OAuth and asks only for tvlog's own record types (`at.stim.tv.*`): tvlog can't see or change your Bluesky posts, follows or profile. "Create an account" on the sign-in screen makes an account with a provider you choose; tvlog never hosts accounts. Anything in your public repo is public, like a Bluesky post; friends-only and private things live in atproto spaces, which only their members can read. The record types: [docs/records.md](docs/records.md).

## Running it locally

Needs Node 22.20 or newer and a [TMDB API key](https://www.themoviedb.org/settings/api). Put at least `TMDB_API_KEY` in `.env.local`; every variable is in [docs/config.md](docs/config.md).

```sh
npm ci
npm run dev        # http://localhost:3000, sign in with a password at /?password
npm run typecheck
npm run lint
npm test           # typecheck + every offline scripts/*-check.*
```

OAuth needs a public https address, so locally you sign in with a password instead (`next dev` only; see [docs/auth.md](docs/auth.md#who-signs-in-and-how)).

**Deploying.** tvlog runs as one Docker container (`infra/Dockerfile`, `infra/compose.yaml`) with a data volume for sign-ins, the index and caches, and is meant to sit behind a caching proxy. Details: [docs/operations.md](docs/operations.md); running your own: [docs/self-hosting.md](docs/self-hosting.md).

## Docs

Start with [docs/architecture.md](docs/architecture.md): one diagram of the whole system, then a section per part, then links to the deep dives (records, the index, Activity, notes, the client, sign-in, imports, operations, testing, and the [invariants](docs/decisions.md) that are easy to break).

## Credits

This product uses the TMDB API but is not endorsed or certified by TMDB.

Built on the [AT Protocol](https://atproto.com) and its spaces beta. List field names follow [Popfeed](https://popfeed.social). The repo also serves as a test bed for [Aviator](https://aviator.co) verify (`.aviator/`).

[MIT](LICENSE)
