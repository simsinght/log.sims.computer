/**
 * Which URLs have a link preview, and the card image URL for each (pure; the
 * middleware, the preview shell and the image route share it).
 *
 * Shareable pages (signed-out GETs are answered with a preview shell):
 *   /show/<id>   /show/<id>/season/<n>   /show/<id>/season/<n>/episode/<e>
 *   /person/<id>   /profile/<handle or DID>   /note/<author DID>/<log rkey>
 *   (a note only when it is public: ./note.ts)
 * Card images (public, ids only, so a URL can't be made to draw any text or
 * image it chooses):
 *   /og/show/<id>.jpg   /og/show/<id>/s/<n>.jpg   /og/show/<id>/s/<n>/e/<e>.jpg
 *   /og/person/<id>.jpg   /og/profile/<DID>.jpg   /og/note/<DID>/<rkey>/<version>.jpg
 * Lists (/profile/<actor>/lists/<rkey>) have no preview: a public list would
 * need its record read for a stranger, and Friends/Private lists must never
 * have one. They keep the sign-in redirect.
 *
 * No imports (Node strip-types; the middleware loads it).
 */

export type PreviewTarget =
  | { kind: "show"; showId: number }
  | { kind: "season"; showId: number; season: number }
  | { kind: "episode"; showId: number; season: number; episode: number }
  | { kind: "person"; personId: number }
  // `actor` as written in the URL, lower-cased handle or DID, not yet resolved.
  | { kind: "profile"; actor: string }
  // A note (/note/<author DID>/<log rkey>): previewed only when it is public.
  | { kind: "note"; author: string; rkey: string };

/** The card image's own target: a profile is named by its DID only. */
export type ImageTarget =
  | Exclude<PreviewTarget, { kind: "profile" } | { kind: "note" }>
  | { kind: "profile"; did: string }
  // `v`: the end of the log record's CID, so an edited note is a new image URL.
  | { kind: "note"; author: string; rkey: string; v: string };

// Bump when the card design changes: it is part of the disk cache key and of
// the og:image URL (?v=), so CDNs and crawlers fetch the new image.
export const CARD_VERSION = 1;
// Profile cards have their own (v3: small dim posters, favorites, else recent
// watches, scattered behind the unchanged avatar layout).
export const PROFILE_CARD_VERSION = 3;

/** The design version of a card. */
export function cardVersion(t: ImageTarget): number {
  return t.kind === "profile" ? PROFILE_CARD_VERSION : CARD_VERSION;
}

const ID = "([1-9]\\d{0,8})"; // TMDB ids, as the pages parse them (parseRouteInt)
const SEASON = "(0|[1-9]\\d{0,2})"; // season 0 = specials
const EPISODE = "([1-9]\\d{0,4})";
// A handle or DID as it can appear in a path segment; the page and the image
// route validate it properly (parseActor / isPlausibleDid).
const ACTOR = "([A-Za-z0-9._:%@-]{3,300})";
// A note's author (a DID, possibly %3A-encoded in the path) and its log's
// record key (a TID or another valid rkey).
const DID_SEG = "(did(?::|%3A|%3a)[A-Za-z0-9._:%-]{3,300})";
const RKEY = "([A-Za-z0-9._~:-]{1,512})";
const NOTE_DID_RE = /^did:(?:plc:[a-z2-7]{24}|web:[a-zA-Z0-9.%-]{1,253})$/;
// The version segment of a note card: the end of a CID (base32, lower case).
const CARD_V = "([a-z2-7]{8,64})";

const PAGE_RES: [RegExp, (m: RegExpExecArray) => PreviewTarget | null][] = [
  [new RegExp(`^/show/${ID}$`), (m) => ({ kind: "show", showId: Number(m[1]) })],
  [new RegExp(`^/show/${ID}/season/${SEASON}$`), (m) => ({ kind: "season", showId: Number(m[1]), season: Number(m[2]) })],
  [
    new RegExp(`^/show/${ID}/season/${SEASON}/episode/${EPISODE}$`),
    (m) => ({ kind: "episode", showId: Number(m[1]), season: Number(m[2]), episode: Number(m[3]) }),
  ],
  [new RegExp(`^/person/${ID}$`), (m) => ({ kind: "person", personId: Number(m[1]) })],
  [new RegExp(`^/profile/${ACTOR}$`), (m) => profileTarget(m[1])],
  [new RegExp(`^/note/${DID_SEG}/${RKEY}$`), (m) => noteTarget(m[1], m[2])],
];

function noteTarget(rawDid: string, rkey: string): PreviewTarget | null {
  let did: string;
  try {
    did = decodeURIComponent(rawDid);
  } catch {
    return null;
  }
  return NOTE_DID_RE.test(did) ? { kind: "note", author: did, rkey } : null;
}

function profileTarget(raw: string): PreviewTarget | null {
  let s: string;
  try {
    s = decodeURIComponent(raw).trim().replace(/^@/, "");
  } catch {
    return null;
  }
  // /profile/favorites and /profile/following are the viewer's own pages.
  if (s === "favorites" || s === "following") return null;
  if (!s.startsWith("did:")) {
    s = s.toLowerCase();
    if (!s.includes(".")) return null;
  }
  return { kind: "profile", actor: s };
}

/** The preview target a page path names, or null when it has no preview. */
export function previewTargetForPath(pathname: string): PreviewTarget | null {
  if (pathname.length > 400) return null;
  for (const [re, make] of PAGE_RES) {
    const m = re.exec(pathname);
    if (m) return make(m);
  }
  return null;
}

// did:plc (24 base32 chars) or did:web (a host name, optionally %3A-port).
const DID = "(did:(?:plc:[a-z2-7]{24}|web:[a-zA-Z0-9.%-]{1,253}))";

const IMAGE_RES: [RegExp, (m: RegExpExecArray) => ImageTarget][] = [
  [new RegExp(`^/og/show/${ID}\\.jpg$`), (m) => ({ kind: "show", showId: Number(m[1]) })],
  [new RegExp(`^/og/show/${ID}/s/${SEASON}\\.jpg$`), (m) => ({ kind: "season", showId: Number(m[1]), season: Number(m[2]) })],
  [
    new RegExp(`^/og/show/${ID}/s/${SEASON}/e/${EPISODE}\\.jpg$`),
    (m) => ({ kind: "episode", showId: Number(m[1]), season: Number(m[2]), episode: Number(m[3]) }),
  ],
  [new RegExp(`^/og/person/${ID}\\.jpg$`), (m) => ({ kind: "person", personId: Number(m[1]) })],
  [new RegExp(`^/og/profile/${DID}\\.jpg$`), (m) => ({ kind: "profile", did: m[1] })],
  [
    new RegExp(`^/og/note/${DID}/([A-Za-z0-9._~:-]{1,512})/${CARD_V}\\.jpg$`),
    (m) => ({ kind: "note", author: m[1], rkey: m[2], v: m[3] }),
  ],
];

/** The card a /og/… path asks for, or null (404). */
export function imageTargetForPath(pathname: string): ImageTarget | null {
  if (pathname.length > 400) return null;
  for (const [re, make] of IMAGE_RES) {
    const m = re.exec(pathname);
    if (m) return make(m);
  }
  return null;
}

/** The /og/… path for a card (no version: see ogImageUrl). */
export function imagePath(t: ImageTarget): string {
  switch (t.kind) {
    case "show":
      return `/og/show/${t.showId}.jpg`;
    case "season":
      return `/og/show/${t.showId}/s/${t.season}.jpg`;
    case "episode":
      return `/og/show/${t.showId}/s/${t.season}/e/${t.episode}.jpg`;
    case "person":
      return `/og/person/${t.personId}.jpg`;
    case "profile":
      return `/og/profile/${t.did}.jpg`;
    case "note":
      return `/og/note/${t.author}/${t.rkey}/${t.v}.jpg`;
  }
}

/** The og:image path, versioned so a design change reaches CDN and crawler caches. */
export function ogImageUrl(t: ImageTarget): string {
  return `${imagePath(t)}?v=${cardVersion(t)}`;
}

/** The disk-cache key for a card (versioned). */
export function imageCacheKey(t: ImageTarget): string {
  return `v${cardVersion(t)}:${imagePath(t)}`;
}

/** A signed-out GET of a shareable page is answered with its preview shell at this internal path. */
export const PREVIEW_PREFIX = "/preview";
