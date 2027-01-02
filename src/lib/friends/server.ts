/**
 * The Friends row, wired: ./core.ts with the appview's store, a second
 * Jetstream socket (collection-only, no DID filter: every account's commits
 * to at.stim.tv.log, .follow, the three favorites collections, .listItem,
 * .like and .reply; signed-in accounts' own records keep the DID-filtered
 * socket in src/lib/appview/service.ts), the public Bluesky AppView (follows,
 * profiles), the relay (discovery) and strangers' PDSes (catch-ups).
 *
 * Off with TVLOG_FRIENDS=off, and whenever the appview is (no store): no
 * socket, no catch-ups, no row.
 *
 * Outbound calls carry only: a viewer's own DID to the public AppView (their
 * public follow graph), DIDs of accounts about to appear in a row or a
 * people list and of every known tvlog account (the members directory:
 * their public profiles), a DID per catch-up to that account's PDS, and a
 * DID per settings read (a member's tvlog name) to that account's PDS. A
 * stranger's DID document names its PDS, so that URL is untrusted: every
 * stranger-chosen fetch goes through @/lib/net/safeFetch (https only, one lookup,
 * public addresses only, connection pinned to the vetted address, no
 * redirects, timeout and size cap; the server sits on a home network).
 */
import { getStore, indexReadiness } from "@/lib/appview/service";
import { createJetstream, jetstreamHealth, type Jetstream } from "@/lib/appview/jetstream";
import { FOLLOWS_API } from "@/lib/tiers/limits";
import { getSeasonEpisodesShared, getShowDetailShared, type ShowDetail, type TmdbEpisode } from "@/lib/tmdb";
import { createFriends, type Friends, type RowItem, type Suggestion } from "./core";
import {
  FRIENDS_MAX,
  runLabel,
  unitBingeLevel,
  showDone,
  imageChoices,
  mergeRowCards,
  spreadImages,
  withImage,
  type FriendsItem,
  type ShowDone,
} from "./feed";
import { count } from "@/lib/metrics/counters";
import type { BingeLevel } from "@/lib/showStats";
import {
  EVENT_COLLECTION_NSIDS,
  LIST_ITEM_COLLECTION_NSID,
  NETWORK_COLLECTION,
  friendName,
  isPlausibleDid,
  type FriendProfile,
} from "./feed";
import { FOLLOW_COLLECTION } from "@/lib/follows";
import { WATCHED_LIST_TYPE, WATCHING_LIST_TYPE } from "@/lib/lists";
import { LIKE_COLLECTION } from "@/lib/likes";
import { REPLY_COLLECTION } from "@/lib/replies";
import { guardedGetJson, vetUrl } from "@/lib/net/safeFetch";
import { getPublicRecord } from "@/lib/social/remote";
import { SETTINGS_COLLECTION, SETTINGS_RKEY } from "@/lib/atproto/diaryMode";
import { inRoot } from "@/lib/rootContext";
import { singleton } from "@/lib/singleton";
import { friendsEnabled, jetstreamHosts, relayUrl } from "@/lib/config";
import { handleAsName } from "@/lib/displayName";
import { airedToday } from "@/lib/airedToday";
import { POPFEED_INGEST_COLLECTIONS, isPopfeedIngestCollection } from "@/lib/sources/popfeedNotes";
import { applyPopfeedCommit, popfeedIngestOn, purgeHidden } from "@/lib/sources/popfeedIngest";

const FETCH_TIMEOUT_MS = 8_000;
const MAX_BODY_BYTES = 1024 * 1024;
const RELAY = relayUrl();
/** How long the home waits for the row (alongside its other reads), like Discover. */
export const FRIENDS_WAIT_MS = 1500;

function fetchError(name: string, status?: number): Error {
  return Object.assign(new Error("request failed"), { name, status });
}

/** GET JSON with a timeout and a body-size cap. Error names/status only. */
async function getJson(url: URL, name: string): Promise<unknown> {
  const res = await inRoot(() =>
    fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: "no-store",
      redirect: "error",
    }),
  ).catch(() => {
    throw fetchError(name);
  });
  if (!res.ok) throw fetchError(name, res.status);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_BODY_BYTES) throw fetchError(`${name}TooLarge`);
  const text = await res.text();
  if (text.length > MAX_BODY_BYTES) throw fetchError(`${name}TooLarge`);
  return JSON.parse(text);
}

// --- untrusted hosts ------------------------------------------------------------

const PLC_DIRECTORY = "https://plc.directory";

/**
 * DID → its PDS origin. did:plc: only ever the fixed PLC directory host (the
 * DID is validated base32, so it can't change the path). did:web: that
 * host's /.well-known/did.json. Both, and the PDS the document names, go
 * through guardedGetJson (pinned to a vetted public address).
 */
async function pdsFor(did: string): Promise<URL> {
  if (!isPlausibleDid(did)) throw fetchError("UnsupportedDid");
  let doc: { service?: { id?: unknown; serviceEndpoint?: unknown }[] };
  if (did.startsWith("did:plc:")) {
    doc = (await inRoot(() => guardedGetJson(`${PLC_DIRECTORY}/${did}`, { name: "DidResolve" }))) as typeof doc;
  } else if (did.startsWith("did:web:")) {
    const host = decodeURIComponent(did.slice("did:web:".length));
    if (host.includes(":") || host.includes("/")) throw fetchError("UnsafeHost");
    doc = (await inRoot(() => guardedGetJson(`https://${host}/.well-known/did.json`, { name: "DidResolve" }))) as typeof doc;
  } else {
    throw fetchError("UnsupportedDid");
  }
  const svc = Array.isArray(doc?.service)
    ? doc.service.find((s) => typeof s?.id === "string" && s.id.endsWith("#atproto_pds"))
    : undefined;
  const endpoint = typeof svc?.serviceEndpoint === "string" ? svc.serviceEndpoint : "";
  // Checked again (with the lookup) when it is fetched; here only its shape.
  const u = vetUrl(endpoint);
  return new URL(`https://${u.hostname.toLowerCase()}`);
}

// --- fetchers ---------------------------------------------------------------------

async function listRecentLogs(did: string, limit: number) {
  return listRecent(did, NETWORK_COLLECTION, limit);
}

/** One page of an account's newest records of `collection` (logs, favorites, list items). */
async function listRecent(did: string, collection: string, limit: number) {
  const pds = await pdsFor(did);
  const url = new URL("/xrpc/com.atproto.repo.listRecords", pds);
  url.searchParams.set("repo", did);
  url.searchParams.set("collection", collection);
  url.searchParams.set("limit", String(limit));
  const body = (await inRoot(() => guardedGetJson(url, { name: "CatchUp" }))) as { records?: unknown; cursor?: unknown };
  const list = Array.isArray(body.records) ? body.records : [];
  const records: { rkey: string; value: unknown }[] = [];
  for (const r of list.slice(0, limit) as { uri?: unknown; value?: unknown }[]) {
    if (typeof r?.uri !== "string") continue;
    const parts = r.uri.split("/");
    // at://<did>/<collection>/<rkey>, and only this account's.
    if (parts.length !== 5 || parts[2] !== did || parts[3] !== collection) continue;
    records.push({ rkey: parts[4], value: r.value });
  }
  // Fewer than asked for: that was the whole collection.
  return { records, complete: list.length < limit };
}

async function listReposByCollection(cursor: string | undefined) {
  const url = new URL("/xrpc/com.atproto.sync.listReposByCollection", RELAY);
  url.searchParams.set("collection", NETWORK_COLLECTION);
  url.searchParams.set("limit", "1000");
  if (cursor) url.searchParams.set("cursor", cursor);
  const body = (await getJson(url, "Discovery")) as { repos?: { did?: unknown }[]; cursor?: unknown };
  return {
    dids: (Array.isArray(body.repos) ? body.repos : []).map((r) => r?.did).filter((d): d is string => typeof d === "string"),
    cursor: typeof body.cursor === "string" ? body.cursor : undefined,
  };
}

async function fetchFollowsPage(viewer: string, cursor: string | undefined) {
  const url = new URL("/xrpc/app.bsky.graph.getFollows", FOLLOWS_API);
  url.searchParams.set("actor", viewer);
  url.searchParams.set("limit", "100");
  if (cursor) url.searchParams.set("cursor", cursor);
  const body = (await getJson(url, "Follows")) as { follows?: { did?: unknown }[]; cursor?: unknown };
  return {
    dids: (Array.isArray(body.follows) ? body.follows : []).map((f) => f?.did).filter((d): d is string => typeof d === "string"),
    cursor: typeof body.cursor === "string" ? body.cursor : undefined,
  };
}

async function fetchProfiles(dids: string[]): Promise<unknown[]> {
  const url = new URL("/xrpc/app.bsky.actor.getProfiles", FOLLOWS_API);
  for (const d of dids.slice(0, 25)) url.searchParams.append("actors", d);
  const body = (await getJson(url, "Profiles")) as { profiles?: unknown };
  return Array.isArray(body.profiles) ? body.profiles : [];
}

// --- the process's instance -----------------------------------------------------------

interface FriendsGlobal {
  friends: Friends | null;
  jet: Jetstream | null;
  started: boolean;
}
const S: FriendsGlobal = singleton("__tvlogFriends", (): FriendsGlobal => ({ friends: null, jet: null, started: false }));

function friends(): Friends | null {
  if (S.friends) return S.friends;
  if (!friendsEnabled()) return null;
  const store = getStore();
  if (!store) return null;
  S.friends = createFriends({
    store,
    listRecentLogs: (did, limit) => inRoot(() => listRecentLogs(did, limit)),
    listRecent: (did, collection, limit) => inRoot(() => listRecent(did, collection, limit)),
    listReposByCollection: (c) => inRoot(() => listReposByCollection(c)),
    fetchFollowsPage: (v, c) => inRoot(() => fetchFollowsPage(v, c)),
    fetchProfiles: (d) => inRoot(() => fetchProfiles(d)),
    // A member's own settings record (their tvlog name), through safeFetch.
    fetchSettings: async (did) => (await inRoot(() => getPublicRecord(did, SETTINGS_COLLECTION, SETTINGS_RKEY)))?.value ?? null,
  });
  return S.friends;
}

/** Server start (instrumentation.ts): the network socket, and the daily discovery check. */
export function startFriends(): void {
  try {
    const f = friends();
    if (!f || S.started) return;
    S.started = true;
    const hosts = jetstreamHosts();
    // Popfeed's TV notes and dated logs, from every account (src/lib/sources/popfeedIngest.ts).
    const popfeed = popfeedIngestOn();
    const store = getStore();
    if (popfeed && store) purgeHidden(store);
    S.jet = createJetstream({
      hosts,
      collections: [
        NETWORK_COLLECTION,
        FOLLOW_COLLECTION,
        ...EVENT_COLLECTION_NSIDS,
        LIKE_COLLECTION,
        REPLY_COLLECTION,
        ...(popfeed ? POPFEED_INGEST_COLLECTIONS : []),
      ],
      dids: null,
      kinds: ["commit"],
      counters: {
        messages: "network.messages",
        bytes: "network.bytes",
        handleMs: "network.handleMs",
        unparseable: "network.unparseable",
        handlerErrors: "network.handlerErrors",
        connects: "network.connects",
        reconnects: "network.reconnects",
      },
      loadCursor: () => f.loadCursor(),
      saveCursor: (t) => f.saveCursor(t),
      onEvent: (e) => {
        if (e.kind === "commit" && isPopfeedIngestCollection(e.commit.collection)) {
          if (popfeed && store) {
            const r = applyPopfeedCommit(store, e.commit);
            // A new author's name and avatar, fetched now rather than when a page first shows the note.
            if (r === "inserted" && e.commit.collection !== "social.popfeed.feed.log") f.wantProfiles([e.commit.did]);
          }
          return;
        }
        f.onEvent(e);
      },
      onGap: (openedUs) => f.onGap(openedUs),
      log: (m, fields) => console.info(`[friends] network ${m}`, fields ?? ""),
    });
    S.jet.start();
    void f.discover();
    void f.kickCatchups();
  } catch (err) {
    console.error("[friends] start failed", { error: (err as { name?: string })?.name ?? "unknown" });
  }
}

/** A row item's show title and art. */
export interface ItemArt {
  title: string;
  /** The (newest) episode's name, when the season listing had it in time. */
  episodeTitle: string | null;
  /** The (newest) episode's still, else the show's backdrop / poster (EpisodeArt's fallbacks). */
  stillUrl: string | null;
  backdropUrl: string | null;
  posterUrl: string | null;
  /** Server-side only: a run's other episodes' stills (dropped before the item leaves the server). */
  altStillUrls?: string[];
  /**
   * The show's finished seasons and whether it has ended (feed.ts showDone,
   * from the show and the season listings this request already read):
   * /activity's season / show rows and the home card's label.
   */
  showDone?: ShowDone | null;
  /**
   * The poster of the item's season, only when that season has finished
   * airing (it may stand as a season card on /activity); from the show
   * detail already read. Never sent with home cards.
   */
  seasonPosterUrl?: string | null;
  /** The (newest) episode's runtime in minutes, else the show's typical one (binge levels). */
  runtime?: number | null;
  /**
   * The person's fully watched finished seasons of this show (personDoneFor),
   * null when their progress isn't known here.
   */
  personDone?: number[] | null;
}

/** The shelves a log updates (records.ts targetListType); their watchedEpisodes are the person's progress. */
const SHELF_TYPES = new Set([WATCHING_LIST_TYPE, WATCHED_LIST_TYPE]);

/**
 * Of `done`'s finished seasons, the ones `did` has watched every episode of,
 * from their shelf item for the show in this server's index (no fetch).
 * Only for an account the index vouches for (signed in here, backfilled,
 * current) whose diary and shelves are public records (no space): their
 * shelf is then public data already. Null otherwise (unknown).
 */
function personDoneFor(did: string, tmdbId: number, done: ShowDone | null): number[] | null {
  if (!done || done.seasons.length === 0) return null;
  try {
    const store = getStore();
    if (!store || !indexReadiness(did).ready) return null;
    const account = store.getAccount(did);
    if (!account || account.routing !== "public" || account.watchlistSpace !== null) return null;
    const shelf = store
      .listItemsForShow(did, tmdbId)
      .filter((i) => i.collection === LIST_ITEM_COLLECTION_NSID && SHELF_TYPES.has(i.listType));
    if (shelf.length === 0) return null;
    const watched = new Set(shelf.flatMap((i) => i.episodes.map((e) => `${e.season}:${e.episode}`)));
    return done.seasons.filter(([n, count]) => {
      for (let e = 1; e <= count; e++) if (!watched.has(`${n}:${e}`)) return false;
      return true;
    }).map(([n]) => n);
  } catch {
    return null;
  }
}

export type FriendsRowItem = RowItem & ItemArt;
export type { Suggestion };

// Stills ~145pt wide at 3x: the Next up cards' size.
const STILL_SIZE = "w780";
const BACKDROP_SIZE = "w780";
const POSTER_SIZE = "w342";

function imageUrl(path: string | null | undefined, size: string): string | null {
  return path ? `https://image.tmdb.org/t/p/${size}${path}` : null;
}

/** `p`, or `fallback` once `deadline` (epoch ms) has passed. Never rejects. */
function by<T>(p: Promise<T>, deadline: number, fallback: T): Promise<T> {
  const left = deadline - Date.now();
  if (left <= 0) return Promise.resolve(fallback);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.catch(() => fallback),
    new Promise<T>((r) => {
      timer = setTimeout(() => r(fallback), left);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Show titles and art for row items: cached TMDB data, all fetched `shared`
 * (never a guest's lookup allowance): the show (its name; required) and the
 * season (the episode's still; optional — the show's backdrop or poster
 * stands in when it isn't there by `deadline`). Items without a show title
 * by then come back null.
 */
function decorate<T extends FriendsItem>(items: T[], deadline: number): Promise<(T & ItemArt) | null>[] {
  const ids = [...new Set(items.map((i) => i.tmdbId))];
  const seasons = [...new Set(items.map((i) => `${i.tmdbId}:${i.season}`))];
  // Both started at once; shows are needed, stills are a bonus.
  const showP = ids.map((id) => by(getShowDetailShared(id).then((d) => d as ShowDetail | null), deadline, null));
  const seasonP = seasons.map((k) => {
    const [id, sn] = k.split(":").map(Number);
    return by(getSeasonEpisodesShared(id, sn).then((e) => e as TmdbEpisode[] | null), deadline, null);
  });
  const shows = new Map(ids.map((id, i) => [id, showP[i]] as const));
  const eps = new Map(seasons.map((k, i) => [k, seasonP[i]] as const));
  const today = airedToday();
  // Per show: its finished seasons, from the show and the listings already
  // fetched here (no other reads; each bounded by `deadline`).
  const done = new Map<number, Promise<ShowDone | null>>();
  const person = new Map<string, number[] | null>();
  const doneFor = (id: number, d: ShowDetail) => {
    let p = done.get(id);
    if (!p) {
      const mine = seasons.filter((k) => Number(k.split(":")[0]) === id);
      p = Promise.all(mine.map((k) => eps.get(k))).then((ls) =>
        showDone(d, new Map(mine.map((k, i) => [Number(k.split(":")[1]), ls[i] ?? null] as const)), today),
      );
      done.set(id, p);
    }
    return p;
  };
  return items.map(async (it) => {
    const d = await shows.get(it.tmdbId);
    if (!d?.title) return null;
    const season = await eps.get(`${it.tmdbId}:${it.season}`);
    const ep = season?.find((e) => e.episodeNumber === it.episode);
    // A run's other episodes in the same season (the listing is already
    // here): stills its card can fall back to (spreadImages).
    const altStillUrls = (it.members ?? [])
      .filter((m) => m.season === it.season && m.episode !== it.episode)
      .map((m) => imageUrl(season?.find((e) => e.episodeNumber === m.episode)?.stillPath, STILL_SIZE))
      .filter((u): u is string => u !== null);
    return {
      ...it,
      altStillUrls,
      runtime: ep?.runtime ?? d.episodeRunTime ?? null,
      // Each member's runtime, for the card's binge level: from the season
      // listing already here, else the show's typical one.
      members: it.members?.map((m) => ({
        ...m,
        runtime: (m.season === it.season ? season?.find((e) => e.episodeNumber === m.episode)?.runtime : null) ?? d.episodeRunTime ?? null,
      })),
      ...(await (async () => {
        const sd = await doneFor(it.tmdbId, d);
        const finished = !!sd?.seasons.some(([n]) => n === it.season);
        const path = finished ? d.seasons.find((x) => x.seasonNumber === it.season)?.posterPath : null;
        const pk = `${it.did} ${it.tmdbId}`;
        if (!person.has(pk)) person.set(pk, personDoneFor(it.did, it.tmdbId, sd));
        return { showDone: sd, seasonPosterUrl: imageUrl(path, POSTER_SIZE), personDone: person.get(pk) ?? null };
      })()),
      title: d.title,
      episodeTitle: ep?.name?.trim() || null,
      stillUrl: imageUrl(ep?.stillPath, STILL_SIZE),
      backdropUrl: imageUrl(d.backdropPath, BACKDROP_SIZE),
      posterUrl: imageUrl(d.posterPath, POSTER_SIZE),
    };
  });
}

/**
 * The home's Activity row for `viewer` (their tvlog follows' recent logs):
 * one local query, then cached TMDB data for at most ten items. [] when off.
 * Never rejects; done within `waitMs`.
 */
export async function friendsRowFor(viewer: string, waitMs: number = FRIENDS_WAIT_MS): Promise<HomeRowItem[]> {
  const f = friends();
  const store = getStore();
  if (!f || !store) return [];
  const deadline = Date.now() + waitMs;
  try {
    const items = await by(f.rowWithin(viewer, Math.max(0, waitMs - 500)), deadline - 400, []);
    // Favorites and public Watchlist adds as cards too (each kind its own
    // card, collapsed like /activity's); the row's cap holds across all
    // three, newest first.
    const evs = f.rowEvents(viewer);
    const evDids = [...new Set(evs.map((e) => e.did))];
    const evProfiles = evDids.length ? store.networkProfiles(evDids) : new Map<string, FriendProfile>();
    type LogCard = Extract<HomeRowItem, { kind: "log" }> & Pick<FriendsItem, "members">;
    type EventCard = Extract<HomeRowItem, { kind: "favorite" | "watchlist" }> & { shows: number[] };
    const cards: (LogCard | EventCard)[] = [];
    // The event cards' art, started with the logs' (all bounded by `deadline`).
    const evArt = evs.map((e) => subjectsArt(e.subjects.slice(0, 1), deadline));
    for (const p of decorate(items, deadline)) {
      const it = await p;
      if (!it) continue;
      cards.push({ ...it, kind: "log", flags: glyphsFor(viewer, it) });
    }
    for (let i = 0; i < evs.length; i++) {
      const e = evs[i];
      const prof = evProfiles.get(e.did);
      const handle = prof?.handle ?? store.getAccount(e.did)?.handle ?? null;
      const name = friendName(prof) || handleAsName(handle);
      if (!name) continue;
      const subjects = await evArt[i];
      if (subjects.length === 0) continue;
      const shows = e.subjects.map((s) => s.tmdbId);
      cards.push({ kind: e.kind, did: e.did, createdMs: e.createdMs, key: e.key, name, handle, avatar: prof?.avatar ?? null, count: e.subjects.length, subject: subjects[0], shows });
    }
    cards.sort((a, b) => b.createdMs - a.createdMs);
    // Neighbours by one person about one show are one card; then no two
    // neighbours share a picture when either has another (feed.ts).
    const row = mergeRowCards(cards).slice(0, FRIENDS_MAX);
    const art = (c: LogCard | EventCard) => (c.kind === "log" ? c : c.subject);
    const chosen = spreadImages(
      row.map((c) => imageChoices(art(c), c.kind === "log" ? c.altStillUrls : [])),
      row.map((c) => c.kind === "log" && c.episodes === 1),
    );
    return row.map((c, i): HomeRowItem => {
      if (c.kind !== "log") {
        const { shows: _shows, ...rest } = c;
        void _shows;
        return { ...rest, subject: withImage(rest.subject, chosen[i]) };
      }
      const label = runLabel(c);
      const { members: _members, altStillUrls: _alt, showDone: _done, seasonPosterUrl: _sp, personDone: _pd, ...rest } = withImage(c, chosen[i]);
      void _pd;
      void _sp;
      void _members;
      void _alt;
      void _done;
      // The card's binge level (unitBingeLevel over its members: watch times and runtimes).
      return { ...rest, runLabel: label, binge: unitBingeLevel(c.members ?? []) };
    });
  } catch (err) {
    console.warn("[friends] row failed; leaving it out", { error: (err as { name?: string })?.name ?? "unknown" });
    return [];
  }
}

/** Glyphs for a log item, from what the index knows (no text is fetched). */
export interface Glyphs {
  /** A note the viewer may read: public, or friends-only by a current mutual. */
  note: boolean;
  rewatch: boolean;
  /** The person favorited this show, season or one of these episodes. */
  heart: boolean;
  /** ...one of these very episodes (an /activity card's heart; the show or a season is said in the heading). */
  heartEpisode?: boolean;
}

function glyphsFor(viewer: string, it: FriendsItem & { did: string }): Glyphs {
  const store = getStore();
  const members = it.members ?? [];
  if (!store || members.length === 0) return { note: false, rewatch: false, heart: false };
  try {
    const flags = store.itemFlags(
      it.did,
      members.map((m) => m.rkey),
      it.tmdbId,
      members.map((m) => ({ season: m.season, episode: m.episode })),
    );
    const friendsNote = !flags.note && store.friendNotesForLogs(viewer, members.map((m) => ({ did: it.did, rkey: m.rkey }))).length > 0;
    return { ...flags, note: flags.note || friendsNote };
  } catch {
    return { note: false, rewatch: false, heart: false };
  }
}

/** A favorite / Watchlist subject with its show name and art (TMDB, `shared`, bounded). */
export interface SubjectArt {
  tmdbId: number;
  season: number | null;
  episode: number | null;
  title: string;
  episodeTitle: string | null;
  stillUrl: string | null;
  backdropUrl: string | null;
  posterUrl: string | null;
}

async function subjectsArt(subjects: { tmdbId: number; season: number | null; episode: number | null }[], deadline: number): Promise<SubjectArt[]> {
  const out = await Promise.all(
    subjects.map(async (sj): Promise<SubjectArt | null> => {
      const d = await by(getShowDetailShared(sj.tmdbId).then((x) => x as ShowDetail | null), deadline, null);
      if (!d?.title) return null;
      let ep: TmdbEpisode | undefined;
      if (sj.season !== null && sj.episode !== null) {
        const eps = await by(getSeasonEpisodesShared(sj.tmdbId, sj.season).then((x) => x as TmdbEpisode[] | null), deadline, null);
        ep = eps?.find((e) => e.episodeNumber === sj.episode);
      }
      return {
        ...sj,
        title: d.title,
        episodeTitle: ep?.name?.trim() || null,
        stillUrl: imageUrl(ep?.stillPath, STILL_SIZE),
        backdropUrl: imageUrl(d.backdropPath, BACKDROP_SIZE),
        posterUrl: imageUrl(d.posterPath, POSTER_SIZE),
      };
    }),
  );
  return out.filter((x): x is SubjectArt => x !== null);
}

/** A home row card: a (collapsed) log with its glyphs, or a (collapsed) favorite / public Watchlist add. */
export type HomeRowItem =
  | ({ kind: "log"; flags: Glyphs; /** The run's whole-show / whole-season label ("Finished", "Season 2", "Seasons 1–3"), else null ("8 eps"). */ runLabel?: string | null; /** The run's binge level (0 none; the BingeBadge). */ binge?: BingeLevel } & FriendsRowItem)
  | {
      kind: "favorite" | "watchlist";
      did: string;
      createdMs: number;
      key: string;
      name: string;
      handle: string | null;
      avatar: string | null;
      /** How many things in this (collapsed) favorite / Watchlist add. */
      count: number;
      /** The newest, with art. */
      subject: SubjectArt;
    };

/**
 * Suggested people for the home row's round tiles (core.ts
 * suggestionsWithin): the person only, never their activity. [] when off.
 * Never rejects.
 */
export async function suggestionsFor(viewer: string, waitMs: number = FRIENDS_WAIT_MS): Promise<Suggestion[]> {
  const f = friends();
  if (!f) return [];
  try {
    return await by(f.suggestionsWithin(viewer, Math.max(0, waitMs - 500)), Date.now() + waitMs - 400, []);
  } catch {
    return [];
  }
}

/**
 * A note on an /activity item: the episode it is about and the text
 * (friends-only ones included; where it is kept is said on its page). Shown inline whether or not the viewer has
 * logged that episode (no spoiler gating: the owner's call).
 */
export interface ActivityNote {
  season: number;
  episode: number;
  text: string;
  /** The note's log (its page: /note/<did>/<rkey>, where its likes and replies are). */
  rkey: string;
}

/** One /activity item, through a kind switch: a log (with its notes and glyphs), or a favorite / Watchlist add. */
export type ActivityItem =
  | ({ kind: "log"; notes: ActivityNote[]; flags: Glyphs } & FriendsRowItem)
  | {
      kind: "favorite" | "watchlist";
      did: string;
      createdMs: number;
      key: string;
      name: string;
      handle: string | null;
      avatar: string | null;
      subjects: SubjectArt[];
    };

/** /activity's page size. */
export const ACTIVITY_PAGE = 30;

/**
 * One page of /activity (core.ts activityPage): what the people the viewer
 * follows on tvlog have logged, collapsed like the row, with names (cached
 * profiles; missing ones waited for briefly, else the handle the index has)
 * and art (TMDB, `shared`, bounded like the row). Items whose show can't be
 * named in time are left out of this page. Never rejects.
 */
export async function activityFor(
  viewer: string,
  cursor: string | null,
  opts: {
    /** Friends-only note texts for these logs (friendsNotes/server.ts friendNoteTextsFor, wired by the caller). */
    friendNotes?: (keys: { did: string; rkey: string }[]) => Promise<Map<string, string>>;
    waitMs?: number;
  } = {},
): Promise<{ items: ActivityItem[]; next: string | null }> {
  const waitMs = opts.waitMs ?? 2_500;
  const f = friends();
  const store = getStore();
  if (!f || !store) return { items: [], next: null };
  const deadline = Date.now() + waitMs;
  try {
    const page = f.activityPage(viewer, cursor, ACTIVITY_PAGE);
    if (page.items.length === 0) return { items: [], next: page.next };
    const dids = [...new Set(page.items.map((i) => i.did))];
    const profiles = await by(f.profilesWithin(dids, Math.max(0, waitMs - 800)), deadline - 600, new Map<string, FriendProfile>());
    const who = (did: string) => {
      const p = profiles.get(did);
      const handle = p?.handle ?? store.getAccount(did)?.handle ?? null;
      const name = friendName(p) || handleAsName(handle);
      return name ? { name, handle, avatar: p?.avatar ?? null } : null;
    };
    const named: RowItem[] = [];
    for (const it of page.items) {
      if (it.kind !== "log") continue;
      const w = who(it.did);
      if (w) named.push({ ...it, ...w });
    }
    // Notes: public ones from the index (followed accounts' logs keep their
    // note), friends-only ones through the viewer's own credential, in
    // parallel with the art. Never private notes (not in either place).
    const keys = named.flatMap((it) => (it.members ?? []).map((m) => ({ did: it.did, rkey: m.rkey })));
    const friendsP = opts.friendNotes
      ? by(opts.friendNotes(keys), deadline, new Map<string, string>())
      : Promise.resolve(new Map<string, string>());
    const pub = store.networkNotes(keys);
    const arts = decorate(named, deadline);
    const eventArts = new Map<string, Promise<SubjectArt[]>>();
    for (const it of page.items) if (it.kind !== "log") eventArts.set(it.key, subjectsArt(it.subjects.slice(0, 6), deadline));
    const friendsTexts = await friendsP;
    const logs = new Map<string, ActivityItem>();
    for (let i = 0; i < named.length; i++) {
      const it = await arts[i];
      if (!it) continue;
      const notes: ActivityNote[] = [];
      for (const m of it.members ?? []) {
        const k = `${it.did}/${m.rkey}`;
        const fr = friendsTexts.get(k);
        const text = fr ?? pub.get(k);
        if (!text) continue;
        notes.push({
          season: m.season,
          episode: m.episode,
          text,
          rkey: m.rkey,
        });
      }
      const flags = glyphsFor(viewer, it);
      const { members: _members, altStillUrls: _alt, ...rest } = it;
      void _members;
      void _alt;
      logs.set(it.key, { kind: "log", notes, flags, ...rest });
    }
    // In the page's order (logs and events interleaved by time).
    const items: ActivityItem[] = [];
    for (const it of page.items) {
      if (it.kind === "log") {
        const l = logs.get(it.key);
        if (l) items.push(l);
        continue;
      }
      const w = who(it.did);
      const subjects = await (eventArts.get(it.key) ?? Promise.resolve([]));
      if (w && subjects.length) items.push({ kind: it.kind, did: it.did, createdMs: it.createdMs, key: it.key, ...w, subjects });
    }
    // Neighbouring rows don't share a picture when either has another (a
    // favorite of the episode just logged shows the show's backdrop). Rows
    // of several favorites show posters only: no picture to spread.
    const pictured = (it: ActivityItem) => (it.kind === "log" ? it : it.subjects.length === 1 ? it.subjects[0] : null);
    const chosen = spreadImages(
      items.map((it) => {
        const a = pictured(it);
        return a ? imageChoices(a) : [];
      }),
      items.map((it) => it.kind === "log"),
    );
    const spread = items.map((it, i): ActivityItem =>
      it.kind === "log" ? withImage(it, chosen[i]) : it.subjects.length === 1 ? { ...it, subjects: [withImage(it.subjects[0], chosen[i])] } : it,
    );
    return { items: spread, next: page.next };
  } catch (err) {
    console.warn("[friends] activity failed", { error: (err as { name?: string })?.name ?? "unknown" });
    return { items: [], next: null };
  }
}

/**
 * Whether the viewer opted in to Bluesky suggestions: null = never answered
 * yet, "unavailable" when the machinery is off (nothing is offered).
 */
export function blueskySuggestState(viewer: string): "on" | "off" | null | "unavailable" {
  try {
    const store = getStore();
    if (!friends() || !store) return "unavailable";
    return store.bskySuggest(viewer);
  } catch {
    return "unavailable";
  }
}

/**
 * Turns Bluesky suggestions on (then reads the viewer's public Bluesky
 * follows, waiting up to `waitMs` for it) or off (deletes the stored list;
 * also "Not now"). False when unavailable.
 */
export async function setBlueskySuggest(
  viewer: string,
  on: boolean,
  waitMs = 4_000,
): Promise<{ ok: false } | { ok: true; found: number }> {
  const f = friends();
  const store = getStore();
  if (!f || !store) return { ok: false };
  store.setBskySuggest(viewer, on, Date.now());
  count(on ? "friends.bskyOptIns" : "friends.bskyOptOuts");
  if (!on) return { ok: true, found: 0 };
  await by(f.refreshFollows(viewer), Date.now() + waitMs, false);
  // How many of them are here that the viewer doesn't follow yet.
  const following = new Set(store.tvFollowing(viewer, 5_000).map((x) => x.did));
  return { ok: true, found: store.blueskyFollowsOnTvlog(viewer, 200).filter((d) => !following.has(d)).length };
}

/**
 * The first-sign-up welcome's list (src/lib/welcome.ts): reads the new
 * account's public Bluesky follows once (the bounded mechanism, opted in
 * only for this read), keeps the tvlog members, then discards the stored
 * list and the opt-in at once (back to "never answered"). `done` false: the
 * read didn't finish within `waitMs` (the screen falls through to home).
 */
export async function welcomeListFor(viewer: string, waitMs: number): Promise<{ done: boolean; dids: string[] }> {
  const f = friends();
  const store = getStore();
  if (!f || !store) return { done: false, dids: [] };
  try {
    if (store.bskySuggest(viewer) !== null) return { done: true, dids: [] };
    store.setBskySuggest(viewer, true, Date.now());
    count("friends.bskyOptIns");
    const ok = await by(f.refreshFollows(viewer), Date.now() + waitMs, false);
    const dids = ok ? store.blueskyFollowsOnTvlog(viewer, 500) : [];
    return { done: ok, dids };
  } catch {
    return { done: false, dids: [] };
  } finally {
    try {
      store.clearBskySuggest(viewer);
    } catch {
      // the prune drops it in time
    }
  }
}

/** The viewer opened `did`'s suggestion tile: never shown again. */
export function dismissSuggestion(viewer: string, did: string): boolean {
  const store = getStore();
  if (!store || !isPlausibleDid(did)) return false;
  store.dismissSuggestion(viewer, did, Date.now());
  return true;
}

/**
 * After the viewer followed or unfollowed someone on tvlog: their row's
 * follow set takes it in now (core.ts syncTvlogFollows), so a newly
 * followed account is caught up at once. Never throws.
 */
export function syncFollowsFor(viewer: string): void {
  try {
    friends()?.syncTvlogFollows(viewer, true);
  } catch {
    // the row catches up on the viewer's next home visit
  }
}

/** Cached Bluesky profiles (name, handle, avatar) for a list of people; missing ones fetched, waited for up to `waitMs`. */
export async function profilesFor(dids: string[], waitMs = 2_500): Promise<Map<string, FriendProfile>> {
  const f = friends();
  if (!f || dids.length === 0) return new Map();
  return f.profilesWithin(dids, waitMs);
}

/** The viewer's Bluesky follows who are on tvlog (Find friends). [] unless they turned Bluesky suggestions on, or when the machinery is off. */
export async function blueskyFollowsOnTvlog(viewer: string, waitMs = 2_500, limit = 200): Promise<string[]> {
  const f = friends();
  if (!f) return [];
  return f.blueskyFollowsOnTvlog(viewer, waitMs, limit);
}

/**
 * Before a Members search: the directory's refresh (at most every few
 * minutes), waiting up to `waitMs` only while some member has no profile at
 * all yet. Never rejects; nothing when the Friends machinery is off.
 */
export async function membersDirectoryWithin(waitMs = 1_200): Promise<void> {
  const f = friends();
  if (!f) return;
  await f.directoryWithin(waitMs);
}

/** A member's tvlog name is unknown (their profile page): read it in the background. */
export function wantTvName(did: string): void {
  try {
    friends()?.wantTvNames([did]);
  } catch {
    // shown on a later visit
  }
}

/** /api/healthz: counts and ages only. */
export function friendsHealth():
  | { enabled: false }
  | ({ enabled: true; network: ReturnType<typeof jetstreamHealth> } & Record<
      | "knownAccounts"
      | "rows"
      | "profiles"
      | "followLists"
      | "catchupsPending"
      | "tvlogFollows"
      | "bskySuggestOn"
      | "dismissedSuggestions",
      number
    >) {
  try {
    const f = friends();
    if (!f) return { enabled: false };
    const h = f.health();
    return {
      enabled: true,
      network: jetstreamHealth(S.jet?.status(), h.cursorUs),
      knownAccounts: h.knownAccounts,
      rows: h.rows,
      profiles: h.profiles,
      followLists: h.followLists,
      catchupsPending: h.catchupsPending,
      tvlogFollows: h.tvlogFollows,
      bskySuggestOn: h.bskySuggestOn,
      dismissedSuggestions: h.dismissedSuggestions,
    };
  } catch {
    return { enabled: false };
  }
}

/** Metrics gauges (counts only). */
export function friendsGauges(): Record<string, number> {
  const h = friendsHealth();
  if (!h.enabled) return {};
  return {
    "network.open": h.network.connected ? 1 : 0,
    "friends.knownAccounts": h.knownAccounts,
    "friends.followLists": h.followLists,
    "friends.bskySuggestOn": h.bskySuggestOn,
    "friends.profiles": h.profiles,
    "rows.networkLogs": h.rows,
  };
}

/**
 * The network reads of the operator's Popfeed backfill
 * (src/lib/sources/popfeedBackfill.ts), with this file's stranger-fetch
 * rules: the relay's listReposByCollection, and each repo's public
 * listRecords on the PDS its DID document names (safeFetch). One DID
 * resolution per repo per run. Outbound: a collection name to the relay, a
 * DID to the PLC directory and to that account's PDS.
 */
export function popfeedBackfillReads(): {
  listRepos: (collection: string, cursor: string | undefined) => Promise<{ dids: string[]; cursor?: string }>;
  listRecords: (
    did: string,
    collection: string,
    cursor: string | undefined,
  ) => Promise<{ records: { uri: string; cid: string; value: unknown }[]; cursor?: string; extra?: number }>;
} {
  const pds = new Map<string, Promise<URL>>();
  return {
    async listRepos(collection, cursor) {
      const url = new URL("/xrpc/com.atproto.sync.listReposByCollection", RELAY);
      url.searchParams.set("collection", collection);
      url.searchParams.set("limit", "2000");
      if (cursor) url.searchParams.set("cursor", cursor);
      const body = (await getJson(url, "Discovery")) as { repos?: { did?: unknown }[]; cursor?: unknown };
      return {
        dids: (Array.isArray(body.repos) ? body.repos : []).map((r) => r?.did).filter((d): d is string => isPlausibleDid(d)),
        cursor: typeof body.cursor === "string" && body.cursor ? body.cursor : undefined,
      };
    },
    async listRecords(did, collection, cursor) {
      let extra = 0;
      let host = pds.get(did);
      if (!host) {
        host = inRoot(() => pdsFor(did));
        pds.set(did, host);
        extra = 1;
      }
      const url = new URL("/xrpc/com.atproto.repo.listRecords", await host);
      url.searchParams.set("repo", did);
      url.searchParams.set("collection", collection);
      url.searchParams.set("limit", "100");
      if (cursor) url.searchParams.set("cursor", cursor);
      const body = (await inRoot(() => guardedGetJson(url, { name: "PopfeedBackfill", maxBytes: 4 * 1024 * 1024 }))) as { records?: unknown; cursor?: unknown };
      const list = Array.isArray(body.records) ? (body.records as { uri?: unknown; cid?: unknown; value?: unknown }[]) : [];
      return {
        records: list.flatMap((r) => (typeof r?.uri === "string" ? [{ uri: r.uri, cid: typeof r.cid === "string" ? r.cid : "", value: r.value }] : [])),
        cursor: typeof body.cursor === "string" && body.cursor ? body.cursor : undefined,
        extra,
      };
    },
  };
}

/** Fetch these accounts' public profiles in the background (names and avatars for their notes). */
export function warmProfiles(dids: string[]): void {
  try {
    friends()?.wantProfiles(dids);
  } catch {
    // shown with what is known
  }
}
