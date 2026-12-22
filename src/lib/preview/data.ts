/**
 * What a link preview shows, looked up for a signed-out request: public data
 * only (TMDB's show / season / episode / person, and a profile's name,
 * handle and avatar, which the public Bluesky AppView serves to anyone).
 * Nothing about anyone's watching, notes, lists or follows.
 *
 * Lookups run under the previews' own budget (./budget.ts): TMDB misses are
 * fetched `shared` but admitted by that budget, profile resolutions spend
 * from it when not cached. "Doesn't exist" is remembered for an hour, so a
 * crawler asking again (or a bad link going round) costs nothing.
 *
 * null = no preview: the caller uses the generic card.
 */
import {
  TmdbError,
  getPersonDetailForPreview,
  getSeasonEpisodesForPreview,
  getShowDetailForPreview,
  tmdbImageUrl,
} from "@/lib/tmdb";
import { indexedDisplayName } from "@/lib/displayNameServer";
import { publicActor } from "@/lib/signedOutActor";
import { count } from "@/lib/metrics/counters";
import { singleton } from "@/lib/singleton";
import { ttlCache } from "@/lib/ttlCache";
import { createPreviewBudget, type PreviewBudget } from "./budget";
import { episodeText, personText, profileText, seasonText, showText, type PreviewText } from "./meta";
import { getStore, indexReadiness } from "@/lib/appview/service";
import { recentSeasonKeysFromIndex } from "@/lib/appview/readers";
import { profileHref } from "@/lib/routes";
import { profilePosters, type ProfilePosters } from "./profilePosters";
import { getSeasonEpisodesCachedOnly, getShowDetailCachedOnly } from "@/lib/tmdb";
import { buildNotePreview } from "./note";
import type { ImageTarget, PreviewTarget } from "./targets";

export type CardLayout = "backdrop" | "portrait" | "avatar" | "note";
export { noteCardVersion } from "./note";

export interface PreviewData {
  text: PreviewText;
  /** The card image for this preview. */
  image: ImageTarget;
  layout: CardLayout;
  /** Full-bleed photo (backdrop / still) for "backdrop"; the photo for "portrait" and "avatar". */
  photo: string | null;
  /** A poster beside the title (a season's own poster). */
  poster: string | null;
  /** A profile card's backdrop: small poster URLs, favorites first (./profilePosters.ts). */
  backdrop?: string[];
  /** ... how many of them are favorites. */
  backdropFavorites?: number;
  /** og:url when it isn't the requested path (a profile: /profile/<handle>). */
  url?: string;
  /** The "note" layout: the note text (the card clamps it), and who wrote it. */
  note?: { text: string; authorName: string; avatar: string | null; line: string; episodeTitle: string | null };
}

const MISS_TTL_MS = 60 * 60_000;

export function previewBudget(): PreviewBudget {
  return singleton("__tvlogPreviewBudget", () => createPreviewBudget());
}

// Targets that don't exist (TMDB 404, an unknown account): key → true.
const misses = singleton("__tvlogPreviewMisses", () => ttlCache<string, true>({ ttlMs: MISS_TTL_MS, max: 5_000 }));

class Refused extends Error {
  constructor() {
    super("preview lookup refused");
    this.name = "PreviewRefused";
  }
}

const admit = {
  admit: () => {
    if (!previewBudget().takeLookup()) {
      count("preview.lookupsRefused");
      throw new Refused();
    }
  },
};

function isNotFound(err: unknown): boolean {
  return err instanceof TmdbError && err.upstream === 404;
}

async function remembered(key: string, load: () => Promise<PreviewData | null>): Promise<PreviewData | null> {
  if (misses.get(key)) return null;
  try {
    const data = await load();
    if (!data) misses.set(key, true);
    return data;
  } catch (err) {
    if (isNotFound(err)) misses.set(key, true);
    return null; // refused, TMDB down, a network blip: generic card, ask again later
  }
}

const BACKDROP = "w1280";

async function showPreview(showId: number): Promise<PreviewData | null> {
  const show = await getShowDetailForPreview(showId, admit);
  if (!show.title) return null;
  return {
    text: showText(show),
    image: { kind: "show", showId },
    layout: "backdrop",
    photo: tmdbImageUrl(show.backdropPath, BACKDROP),
    poster: null,
  };
}

async function seasonPreview(showId: number, season: number): Promise<PreviewData | null> {
  const show = await getShowDetailForPreview(showId, admit);
  const s = show.seasons.find((x) => x.seasonNumber === season);
  if (!show.title || !s) return null;
  return {
    text: seasonText(show, season, s.name),
    image: { kind: "season", showId, season },
    layout: "backdrop",
    photo: tmdbImageUrl(show.backdropPath, BACKDROP),
    poster: tmdbImageUrl(s.posterPath ?? show.posterPath, "w342"),
  };
}

async function episodePreview(showId: number, season: number, episode: number): Promise<PreviewData | null> {
  const show = await getShowDetailForPreview(showId, admit);
  if (!show.title || !show.seasons.some((x) => x.seasonNumber === season)) return null;
  const episodes = await getSeasonEpisodesForPreview(showId, season, admit);
  const ep = episodes.find((e) => e.episodeNumber === episode);
  if (!ep) return null;
  return {
    text: episodeText(show, season, episode, ep.name),
    image: { kind: "episode", showId, season, episode },
    layout: "backdrop",
    // The episode's own frame when TMDB has one, else the show's backdrop.
    photo: tmdbImageUrl(ep.stillPath, BACKDROP) ?? tmdbImageUrl(show.backdropPath, BACKDROP),
    poster: null,
  };
}

async function personPreview(personId: number): Promise<PreviewData | null> {
  const person = await getPersonDetailForPreview(personId, admit);
  if (!person.name) return null;
  return {
    text: personText(person),
    image: { kind: "person", personId },
    layout: "portrait",
    photo: person.profileUrl,
    poster: null,
  };
}

async function profilePreview(input: string): Promise<PreviewData | null> {
  // The index only (src/lib/signedOut.ts publicActor): a handle is never
  // resolved on the network for a signed-out request, so an account tvlog
  // doesn't index gets the generic card, the same as one that doesn't exist.
  const a = publicActor(input);
  if (!a) return null;
  const text = profileText({ name: a.name, handle: a.handle });
  if (!text) return null;
  const { backdrop, favorites } = await posterRow(a.did);
  return {
    text,
    image: { kind: "profile", did: a.did },
    layout: "avatar",
    photo: a.avatar,
    poster: null,
    backdrop,
    backdropFavorites: favorites,
    url: profileHref(a.handle ?? a.did),
  };
}

const NO_POSTERS: ProfilePosters = { backdrop: [], favorites: 0, recent: 0 };

/** The profile card's posters: the index and the TMDB cache only; none on any failure. */
async function posterRow(did: string): Promise<ProfilePosters> {
  const st = getStore();
  if (!st) return NO_POSTERS;
  try {
    const r = await profilePosters(did, {
      store: st,
      diaryReady: (d) => indexReadiness(d).ready,
      recentSeasons: (d, limit) => recentSeasonKeysFromIndex(st, d, limit),
      showDetail: (id) => getShowDetailCachedOnly(id),
      imageUrl: tmdbImageUrl,
    });
    return r;
  } catch {
    return NO_POSTERS;
  }
}

async function notePreview(author: string, rkey: string, wantV?: string): Promise<PreviewData | null> {
  const st = getStore();
  if (!st) return null;
  return buildNotePreview(author, rkey, wantV, {
    store: st,
    showDetail: (id) => getShowDetailCachedOnly(id),
    seasonEpisodes: (id, season) => getSeasonEpisodesCachedOnly(id, season),
    indexedName: indexedDisplayName,
    imageUrl: tmdbImageUrl,
    count: (name) => count(name),
  });
}

function keyOf(t: PreviewTarget | ImageTarget): string {
  switch (t.kind) {
    case "show":
      return `show:${t.showId}`;
    case "season":
      return `season:${t.showId}:${t.season}`;
    case "episode":
      return `episode:${t.showId}:${t.season}:${t.episode}`;
    case "person":
      return `person:${t.personId}`;
    case "profile":
      return `profile:${"did" in t ? t.did : t.actor}`;
    case "note":
      return `note:${t.author}:${t.rkey}`;
  }
}

/** The preview for a page or a card image, or null for the generic card. Never throws. */
export function loadPreview(t: PreviewTarget | ImageTarget): Promise<PreviewData | null> {
  // Notes: read fresh every time (index and caches only, so it's cheap),
  // never remembered as missing: a note made public, edited or made
  // non-public shows (or stops showing) at once.
  if (t.kind === "note") return notePreview(t.author, t.rkey, "v" in t ? t.v : undefined).catch(() => null);
  // Profiles: the index only (cheap), so never remembered as missing either:
  // an account tvlog starts indexing previews at once.
  if (t.kind === "profile") return profilePreview("did" in t ? t.did : t.actor).catch(() => null);
  return remembered(keyOf(t), () => {
    switch (t.kind) {
      case "show":
        return showPreview(t.showId);
      case "season":
        return seasonPreview(t.showId, t.season);
      case "episode":
        return episodePreview(t.showId, t.season, t.episode);
      case "person":
        return personPreview(t.personId);
    }
  });
}
