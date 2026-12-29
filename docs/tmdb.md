# TMDB access and caching

Records store TMDB ids, never titles or posters, so every page needs TMDB data. All of it goes through one cached call on the server (the API key never reaches the browser): an in-memory tier, then a SQLite disk tier with per-request freshness, stale-while-revalidate and stale-on-error, then TMDB. Guests' lookups are rate-limited; shared lists like trending are not.


## TMDB cache

TMDB responses survive restarts and deploys, so most page loads make no TMDB call and known shows keep rendering while TMDB is slow or down.

```mermaid
flowchart LR
  CALL["getShowDetail, getSeasonEpisodes, …<br/>(src/lib/tmdb.ts)"] --> MEM["hot tier:<br/>per-call Maps"]
  MEM -->|"miss / expired"| DISK[("tmdb-cache.sqlite")]
  DISK -->|"miss / expired"| TMDB[("TMDB API")]
```

**One choke point.** Every cached call goes through `cached()` → `memo` in `src/lib/tmdbCache/cache.ts`: the call's in-memory `Map` (derived objects, synchronous-fast), then the disk tier (raw TMDB JSON, gzipped, keyed by path + sorted query with no credentials — `/tv/1396/season/2`), then one TMDB request shared by concurrent identical callers. Through it: title, work detail, show detail, season episodes, episode detail + credits, episode id, show and season `aggregate_credits`, movie + credits, person + `combined_credits`, `/credit/<id>`, the week's trending TV. **Not** through it: `search()` (uncached, as before) and poster downloads (`fetchPosterJpeg`). All SQL is in `src/lib/tmdbCache/store.ts` (same conventions as the appview store: `node:sqlite`, 0600, WAL, 250 ms busy timeout, `user_version` ladder); the file is separate from `appview.sqlite` because it holds no user data and can be deleted at any time.

**Freshness.** Per request shape; a response is served as-is while fresh, then — within an equal grace window — served at once and refreshed in the background (de-duplicated per key, run in the server's root async context like the appview's re-reads); past that the request waits for TMDB.

| Request | Fresh | Then served while refreshing, up to |
|---|---|---|
| `/tv/<id>?append_to_response=external_ids` (show detail: seasons, last aired, Wikidata id; one entry for show detail, work detail and title. Rows from before the append sit under the bare `/tv/<id>` until swept; only signed-out cache-only reads still fall back to them) | 12 h | 24 h |
| `/tv/<id>/season/<n>` | 12 h | 24 h |
| `/tv/<id>/season/<n>/episode/<e>` (± credits) | 24 h | 48 h |
| `/tv/<id>/aggregate_credits`, `/tv/<id>/season/<n>/aggregate_credits`, `/movie/<id>`, `/person/<id>`, `/credit/<id>` | 3 days | 6 days |
| `/tv/<id>/recommendations` (the home's Discover row, "more like what you watch"; the same list for every viewer, fetched `shared`) | 3 days | 6 days |
| `/trending/tv/week` (the home's Discover row; one list for all viewers, fetched `shared`: never counts against a guest's allowance) | 6 h | 24 h |
| `/search/*` | never stored | — |

Before this, every one of these was kept in memory with no expiry until the process restarted; that is still exactly the behaviour when the disk tier is off. `getEpisodeTmdbId` keeps its own never-expiring map (ids don't change) and reads through the disk tier.

**When TMDB fails.** Requests now time out (10 s; 4 s when a cached copy could stand in). On a timeout, network error, 429 or 5xx, an expired copy up to **30 days** old (TMDB's terms cap caching at 6 months) is served instead and the path shape is logged (`/tv/:id/season/:id`); after a failure a 30 s circuit serves copies without trying TMDB, so an outage costs one timeout, not one per page. A 404 is never papered over, errors are never stored, and with no copy the call fails as before (e.g. an unknown show's page 404s, after the timeout).

**Bounds.** ≤ 20,000 rows and ≤ 50 MB of gzipped bodies; a sweep at server start and every 6 h deletes rows older than 30 days, then least-recently-used rows over either limit. Measured: 70 responses (a full tour of the test account) = 483 KB, ~7 KB each; the largest were a prolific actor's person + credits (62 KB) and a long season (34 KB).

**Failure behaviour.** No `TVLOG_DATA_DIR` (dev, previews) or `TVLOG_TMDB_CACHE=off` → memory only, as before. A file that won't open (corrupted, or from a newer build) is deleted and recreated — it is only a cache; if that fails too, memory only. A read or write error at runtime is logged by error code and treated as a miss. `/api/healthz` → `tmdbCache: { enabled, rows, approxBytes, hits: { memory, disk }, misses, fetches, fetchErrors, staleServed: { revalidating, onError }, backgroundRefreshes, storeErrors, notAdmitted }` (counters since start; no ids; `notAdmitted` counts guest lookups refused by the limit in [Friends and guests](./auth.md#friends-and-guests)). `TMDB_LOG_REQUESTS=1` still logs actual outbound TMDB requests only; `TMDB_API_BASE_URL` overrides the API origin (e.g. `http://127.0.0.1:9/3` to rehearse an outage). Checks: `node scripts/tmdb-cache-check.ts`.

**Wikipedia link.** Under the show page's synopsis, a quiet "Wikipedia" link (Search's text-link look; plain `<a target="_blank" rel="noopener noreferrer">`, so the installed iOS app opens the in-app Safari sheet). The Wikidata id comes from the show detail's `external_ids` above (no extra TMDB call). The article needs the Wikidata item's enwiki sitelink: `src/lib/showLinksServer.ts` asks Wikidata once (`wbgetentities&props=sitelinks&sitefilter=enwiki` through `guardedGetJson`: public addresses only, no redirects, 3 s timeout, 64 KB cap, User-Agent `tvlog`), in the root async context and shared by concurrent callers, and keeps the answer in memory and in `show-links.sqlite` under `TVLOG_DATA_DIR` (the TMDB cache's store module, its own disposable file; swept at open and every 500 writes, no timer): an article or "no article" for 30 days, a failure for 1 day (no link meanwhile). So **at most one Wikidata request per show per 30 days** (per day while Wikidata fails). The page never waits: a cached answer is in the first HTML; a miss renders without the link and it streams in behind a Suspense boundary. No search-URL fallback: a show with no Wikidata id or no English article gets no line at all (a search page is a worse landing than none for a quiet reference link, and TV titles are ambiguous). The URL is rebuilt from the title and must be `https://en.wikipedia.org/wiki/…` (checked when parsed, when read back from disk and when rendered). Only signed-in renders look up; link previews never reach this code. Counters `showLinks.*` (hits, misses, lookups, found, none, failures, ms; no titles or ids). Checks: `node scripts/show-links-check.ts`.

**Attribution.** The bottom of Settings credits TMDB as its API terms require: TMDB's official "Primary short (blue)" logo (`public/tmdb-logo.svg`, unaltered, from [their logos page](https://www.themoviedb.org/about/logos-attribution); 14px tall, so less prominent than tvlog's own marks; it links to themoviedb.org in a new tab) above the sentence "This product uses the TMDB API but is not endorsed or certified by TMDB." (also in the README). Signed-in only, so the logo needs no public path in the auth gate; the service worker leaves it to the network. Checks: `node scripts/tmdb-credit-check.ts`.

**Wikipedia credit in biographies.** Most TMDB biographies are copied from Wikipedia and end with the CC BY-SA credit as one more paragraph ("Description above from the Wikipedia article Stephen Glover (screenwriter), licensed under CC-BY-SA, full list of contributors on Wikipedia."); a few start or end with "From Wikipedia, the free encyclopedia" instead. The person page takes it out of the text (`splitBioCredit`, `src/lib/bioCredit.ts`), so the more / less clamp counts only the prose, and shows the credit under the bio and its toggle, collapsed or expanded, as muted caption text: "From Wikipedia · CC BY-SA", Wikipedia linking the article the credit names (the person's name when it names none), CC BY-SA the [licence](https://creativecommons.org/licenses/by-sa/4.0/), in the show page's quiet-link look (`components/WikipediaCredit`). A bio that is only the credit shows nothing. Show, season, episode and movie overviews were checked and carry no such credit, so they are left as they are. Checks: `node scripts/bio-credit-check.ts` (its header lists the variants seen and how often).

**Images.** The `/_next/image` optimizer's disk cache lives on the data volume too: in the container `.next/cache/images` is a symlink to `/data/image-cache`, created at start (`infra/Dockerfile`; if `/data` isn't writable it falls back to a directory in the container). Bounded by `images.maximumDiskCacheSize` (512 MB, Next's LRU). A redeploy no longer re-downloads and re-encodes every poster and still.
