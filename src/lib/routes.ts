// In-app URLs for shows, seasons, episodes, people and movies, so the shape
// lives in one place.
// Links to these are numerous (every episode row, every home card), so they
// are rendered with prefetch={false} like the existing /show links: RSC
// prefetches of force-dynamic pages only fetch the loading skeleton and get
// aborted noisily as rows scroll past.

// A cast or crew member's page (TMDB person id): their shows and movies.
export function personHref(tmdbId: number): string {
  return `/person/${tmdbId}`;
}

// The read-only movie page (TMDB movie id) — reached only from a person page;
// tvlog logs TV, so movies are for looking at, never logging.
export function movieHref(tmdbId: number): string {
  return `/movie/${tmdbId}`;
}

export function showHref(tmdbId: number): string {
  return `/show/${tmdbId}`;
}

// The show page filtered to the episodes a person (TMDB person id) is in —
// where a show card on that person's page leads. The page drops the filter
// silently when it can't name the episodes (a series regular, a bad id).
export const SHOW_PERSON_PARAM = "with";

export function showWithPersonHref(tmdbId: number, personId: number): string {
  return `/show/${tmdbId}?${SHOW_PERSON_PARAM}=${personId}`;
}

export function seasonHref(tmdbId: number, season: number): string {
  return `/show/${tmdbId}/season/${season}`;
}

export function episodeHref(
  tmdbId: number,
  season: number,
  episode: number,
): string {
  return `/show/${tmdbId}/season/${season}/episode/${episode}`;
}

// Route params are strings; accept only plain non-negative integers ("01",
// "1.0" and "1e1" are not episode numbers).
export function parseRouteInt(raw: string, min: number): number | null {
  if (!/^(0|[1-9]\d{0,8})$/.test(raw)) return null;
  const n = Number(raw);
  return n >= min ? n : null;
}

// The account's custom lists (src/lib/lists.ts), and one list by its rkey.
export function listsHref(): string {
  return "/lists";
}

export function listHref(rkey: string): string {
  return `/lists/${rkey}`;
}

// Someone's tvlog profile (/profile/<handle>, or a DID when there is no
// verified handle); your own is /profile.
export function profileHref(actor: string): string {
  // Handles and DIDs are URL-safe as they are, but for a did:web's "%".
  return `/profile/${/^[A-Za-z0-9._:-]+$/.test(actor) ? actor : encodeURIComponent(actor)}`;
}

// Someone else's list, read-only (public, or Friends for a mutual).
export function personListHref(actor: string, rkey: string): string {
  return `${profileHref(actor)}/lists/${rkey}`;
}

// Whom someone follows on tvlog and who follows them (read-only).
export function personFollowingHref(actor: string): string {
  return `${profileHref(actor)}/following`;
}

// Someone else's full public watch history (their Recently watched "See all").
export function personHistoryHref(actor: string): string {
  return `${profileHref(actor)}/history`;
}

// Someone else's history filtered by one of their tags (their note page's tag links).
export function personTagHistoryHref(actor: string, tag: string): string {
  return `${personHistoryHref(actor)}?${new URLSearchParams({ tag: tag.toLowerCase() })}`;
}

// One note (the text of a log by `author`, a DID) and its replies:
// /note/<author DID>/<log rkey>. Readable as the note is (a friends-only one
// by its author and their mutual friends only; src/lib/notePage.ts).
export function noteHref(author: string, rkey: string): string {
  return `/note/${/^[A-Za-z0-9._:-]+$/.test(author) ? author : encodeURIComponent(author)}/${encodeURIComponent(rkey)}`;
}

/** History filtered to one of your own tags (src/lib/historyFilter.ts reads `?tag=`). */
export function tagHistoryHref(tag: string): string {
  return `/history?${new URLSearchParams({ tag: tag.toLowerCase() })}`;
}

/**
 * Every note on a show, one season or one episode (the Notes section's
 * "All notes"): `who` picks the tab: everyone's, the people you follow, or
 * your own.
 */
export function notesHref(
  tmdbId: number,
  opts: { season?: number; episode?: number; who?: "all" | "following" | "you" } = {},
): string {
  const p = new URLSearchParams();
  if (opts.season !== undefined) p.set("season", String(opts.season));
  if (opts.season !== undefined && opts.episode !== undefined) p.set("episode", String(opts.episode));
  if (opts.who) p.set("who", opts.who);
  const qs = p.toString();
  return `/show/${tmdbId}/notes${qs ? `?${qs}` : ""}`;
}

/**
 * Sign in again as `actor` (a handle or DID) for a wider grant, back to
 * `next` afterwards: the reauth links of the follow, like, reply, favorite,
 * rating and import controls and the global ReauthPrompt.
 */
export function signInAgainHref(actor: string, next: string): string {
  return `/api/auth/login?handle=${encodeURIComponent(actor)}&next=${encodeURIComponent(next)}`;
}
