/**
 * A PUBLIC note's link preview (/note/<author>/<rkey>), from what tvlog
 * already holds and nothing else: the author's public log in the index (never
 * their PDS), the show and episode from the TMDB cache (never TMDB: a miss
 * draws without it), the author's name and avatar from the cached profiles.
 *
 * Null — the generic card, exactly as for a note that doesn't exist — for a
 * note that isn't public (a friends-only note's text sits in the friends
 * space and a private one's in the diary space; their public log carries no
 * `note`), a log the index doesn't hold, a log that isn't TV, and an image
 * URL naming an older version of the note.
 *
 * Its sources are passed in (./data.ts wires the real ones), so
 * scripts/note-unfurl-check.ts runs it. Relative imports only (.ts), pure.
 */
import { deriveWatch } from "../appview/derive.ts";
import { friendName, type FriendProfile } from "../friends/feed.ts";
import { handleAsName } from "../displayName.ts";
import { noteText, type PreviewText } from "./meta.ts";

const LOG_COLLECTION = "at.stim.tv.log";
const BACKDROP = "w1280";

export interface NotePreview {
  text: PreviewText;
  image: { kind: "note"; author: string; rkey: string; v: string };
  layout: "note";
  photo: string | null;
  poster: null;
  note: { text: string; authorName: string; avatar: string | null; line: string; episodeTitle: string | null };
}

interface ShowLike {
  title: string;
  backdropPath: string | null;
  posterPath: string | null;
  seasons: { seasonNumber: number; posterPath?: string | null }[];
}
interface EpisodeLike {
  episodeNumber: number;
  name?: string | null;
  stillPath?: string | null;
}

export interface NotePreviewSources {
  store: {
    publicLogCid(did: string, rkey: string): string | null;
    recordValue(did: string, collection: string, rkey: string): { value: Record<string, unknown> } | null | undefined;
    networkProfiles(dids: string[]): Map<string, FriendProfile>;
    getAccount(did: string): { handle?: string | null } | null | undefined;
  };
  /** Cache-only TMDB reads: reject on a miss. */
  showDetail: (id: number) => Promise<ShowLike>;
  seasonEpisodes: (id: number, season: number) => Promise<EpisodeLike[]>;
  indexedName: (did: string) => string | null;
  imageUrl: (path: string | null | undefined, size: string) => string | null;
  count?: (name: "preview.noteLookups" | "preview.noteTmdbMisses") => void;
}

/** The version a note card's URL carries: the end of the log record's CID. */
export function noteCardVersion(cid: string): string | null {
  const v = cid.toLowerCase().replace(/[^a-z2-7]/g, "").slice(-20);
  return v.length >= 8 ? v : null;
}

export async function buildNotePreview(
  author: string,
  rkey: string,
  wantV: string | undefined,
  src: NotePreviewSources,
): Promise<NotePreview | null> {
  const st = src.store;
  const cid = st.publicLogCid(author, rkey);
  const v = cid ? noteCardVersion(cid) : null;
  if (!v || (wantV !== undefined && wantV !== v)) return null;
  const value = st.recordValue(author, LOG_COLLECTION, rkey)?.value;
  const watch = value ? deriveWatch(rkey, value) : null;
  const text = watch?.note?.trim();
  if (!watch || watch.mediaType !== "tv" || !text) return null;
  const tmdbId = Number(watch.tmdbId);
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) return null;
  src.count?.("preview.noteLookups");
  const [show, episodes] = await Promise.all([
    src.showDetail(tmdbId).catch(() => null),
    watch.season !== null && watch.episode !== null
      ? src.seasonEpisodes(tmdbId, watch.season).catch(() => [] as EpisodeLike[])
      : Promise.resolve([] as EpisodeLike[]),
  ]);
  if (!show) src.count?.("preview.noteTmdbMisses");
  const ep = episodes.find((e) => e.episodeNumber === watch.episode) ?? null;
  const profile = st.networkProfiles([author]).get(author) ?? null;
  const indexedHandle = st.getAccount(author)?.handle;
  const handle = profile?.handle ?? (indexedHandle && indexedHandle !== author ? indexedHandle : null);
  const name = src.indexedName(author) ?? friendName(profile) ?? handleAsName(handle) ?? "Someone";
  const seasonPoster =
    watch.season !== null ? (show?.seasons.find((s) => s.seasonNumber === watch.season)?.posterPath ?? null) : null;
  const epTitle = ep?.name?.trim() && ep.name.trim() !== `Episode ${watch.episode}` ? ep.name.trim() : null;
  const code =
    watch.season !== null && watch.episode !== null
      ? `S${watch.season}E${watch.episode}`
      : watch.season !== null
        ? `Season ${watch.season}`
        : null;
  return {
    text: noteText({ name, show: show?.title ?? null, season: watch.season, episode: watch.episode, episodeTitle: epTitle, text }),
    image: { kind: "note", author, rkey, v },
    layout: "note",
    // As the note page's header: the episode's still, else the show's
    // backdrop; with neither cached, the poster; else a plain dark card.
    photo:
      src.imageUrl(ep?.stillPath ?? null, BACKDROP) ??
      src.imageUrl(show?.backdropPath ?? null, BACKDROP) ??
      src.imageUrl(seasonPoster ?? show?.posterPath ?? null, "w780"),
    poster: null,
    note: {
      text,
      authorName: name,
      avatar: profile?.avatar ?? null,
      // "Show · S2E2", the note page's small grey line.
      line: [show?.title ?? null, code].filter(Boolean).join(" · "),
      episodeTitle: epTitle,
    },
  };
}
