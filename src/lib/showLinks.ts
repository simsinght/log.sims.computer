/**
 * The show page's reference links (Wikipedia, IMDb): the pure parts.
 *
 * TMDB's show detail is fetched with `append_to_response=external_ids`
 * (src/lib/tmdb.ts), which gives the show's IMDb id and Wikidata id at no
 * extra request. IMDb needs nothing more. Wikipedia needs one Wikidata lookup
 * (the item's enwiki sitelink), done server-side by ./showLinksServer.ts and
 * cached on disk for weeks, a "no article" answer included.
 *
 * No imports, erasable TS only: scripts/show-links-check.ts loads this file
 * under Node's strip-types.
 */

const DAY = 24 * 60 * 60 * 1000;

/** An article found: kept this long before Wikidata is asked again. */
export const FOUND_TTL_MS = 30 * DAY;
/** No Wikidata item, or no English article: kept as long (it rarely changes). */
export const NONE_TTL_MS = 30 * DAY;
/** Wikidata failed (timeout, network, 5xx, an unreadable answer): no link, retried after a day. */
export const FAILED_TTL_MS = 1 * DAY;
/** Rows older than this are swept from the file. */
export const MAX_AGE_MS = 30 * DAY;
/** One Wikidata request: the show page never waits on it, but its stream does. */
export const LOOKUP_TIMEOUT_MS = 3_000;
/** The sitelinks answer for one item with one site is ~200 bytes. */
export const LOOKUP_MAX_BYTES = 64 * 1024;

export type LinkEntry =
  | { outcome: "found"; url: string }
  | { outcome: "none" }
  | { outcome: "failed" };

/** A Wikidata item id ("Q1079"), else null. */
export function parseWikidataId(v: unknown): string | null {
  return typeof v === "string" && /^Q[1-9]\d{0,11}$/.test(v) ? v : null;
}

/** An IMDb title id ("tt0903747"), else null. */
export function parseImdbId(v: unknown): string | null {
  return typeof v === "string" && /^tt\d{7,10}$/.test(v) ? v : null;
}

/** The IMDb title page for an id from parseImdbId, else null. */
export function imdbTitleUrl(id: string | null | undefined): string | null {
  const ok = parseImdbId(id);
  return ok ? `https://www.imdb.com/title/${ok}/` : null;
}

/** The one Wikidata request: the item's English Wikipedia sitelink, nothing else. */
export function wikidataLookupUrl(qid: string): string {
  const id = parseWikidataId(qid);
  if (!id) throw new Error("not a Wikidata id");
  return `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${id}&props=sitelinks&sitefilter=enwiki&format=json`;
}

/** The disk/memory cache key for one item. */
export function linkCacheKey(qid: string): string {
  return `wikidata:enwiki:${qid}`;
}

/** True for an English Wikipedia article URL, exactly as it would be rendered. */
export function isEnWikipediaArticleUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > 1024) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  return (
    u.href === raw &&
    u.protocol === "https:" &&
    u.hostname === "en.wikipedia.org" &&
    u.port === "" &&
    u.username === "" &&
    u.password === "" &&
    u.search === "" &&
    u.hash === "" &&
    u.pathname.startsWith("/wiki/") &&
    u.pathname.length > "/wiki/".length
  );
}

/** An enwiki page title as its article URL ("Breaking Bad" → …/wiki/Breaking_Bad), or null. */
export function enWikipediaUrl(title: unknown): string | null {
  if (typeof title !== "string") return null;
  const t = title.trim();
  // eslint-disable-next-line no-control-regex
  if (!t || t.length > 255 || /[\u0000-\u001f\u007f#<>[\]{}|]/.test(t)) return null;
  const path = encodeURIComponent(t.replace(/ /g, "_"))
    .replace(/%2F/g, "/")
    .replace(/%3A/g, ":")
    .replace(/%2C/g, ",");
  const url = `https://en.wikipedia.org/wiki/${path}`;
  return isEnWikipediaArticleUrl(url) ? url : null;
}

/**
 * A wbgetentities answer (props=sitelinks, sitefilter=enwiki) for `qid` as a
 * cache entry: "found" with the article URL, "none" when the item is missing
 * or has no English article, "failed" for anything unreadable (an API error,
 * the wrong shape, a title that doesn't make a valid URL).
 */
export function entryFromWikidata(payload: unknown, qid: string): LinkEntry {
  if (!payload || typeof payload !== "object") return { outcome: "failed" };
  const p = payload as { entities?: unknown; error?: unknown };
  if (p.error !== undefined || !p.entities || typeof p.entities !== "object") return { outcome: "failed" };
  const entities = p.entities as Record<string, unknown>;
  // A merged item answers under its new id; there is only ever one.
  const entity = (entities[qid] ?? Object.values(entities)[0]) as
    | { missing?: unknown; sitelinks?: Record<string, { title?: unknown } | undefined> }
    | undefined;
  if (!entity || typeof entity !== "object") return { outcome: "failed" };
  if (entity.missing !== undefined) return { outcome: "none" };
  const enwiki = entity.sitelinks?.enwiki;
  if (!enwiki) return { outcome: "none" };
  const url = enWikipediaUrl(enwiki.title);
  return url ? { outcome: "found", url } : { outcome: "failed" };
}

export function ttlFor(entry: LinkEntry): number {
  return entry.outcome === "found" ? FOUND_TTL_MS : entry.outcome === "none" ? NONE_TTL_MS : FAILED_TTL_MS;
}

export function isFresh(entry: LinkEntry, fetchedAt: number, now: number): boolean {
  const age = now - fetchedAt;
  return age >= 0 && age < ttlFor(entry);
}

export function encodeEntry(entry: LinkEntry): string {
  return JSON.stringify(entry);
}

/** A stored entry back, re-validated (a found URL that no longer passes is dropped). */
export function decodeEntry(json: string): LinkEntry | null {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  const e = v as { outcome?: unknown; url?: unknown } | null;
  if (!e || typeof e !== "object") return null;
  if (e.outcome === "found") return isEnWikipediaArticleUrl(e.url) ? { outcome: "found", url: e.url } : null;
  if (e.outcome === "none") return { outcome: "none" };
  if (e.outcome === "failed") return { outcome: "failed" };
  return null;
}
