/**
 * The OAuth scopes both tvlog clients ask for, and the questions the app
 * asks of a granted scope. Standalone (its one import, ../config.ts, has
 * none of its own) so the check scripts can load it: `node scripts/oauth-scope-check.ts` verifies these strings against
 * the reference grammar in @atproto/oauth-scopes and against every collection
 * the app writes.
 *
 * Both clients ask for granular permissions only: repo writes on the
 * collections tvlog writes, so the consent screen lists tvlog's data and
 * nothing of the user's Bluesky account. No blob grant: tvlog uploads nothing
 * (shelf posters are TMDB URLs, records.ts buildDisplayFields). Nothing here is a read
 * grant: reads of public repo data (getRecord, listRecords) aren't
 * scope-gated, and every appview read (profiles, follows) goes to the public
 * API unauthenticated (publicProfile.ts, friends/server.ts, tiers/server.ts).
 *
 * The authorization server accepts a requested scope only if every token of
 * it appears verbatim in the client metadata's `scope` (@atproto/oauth-provider
 * Client.validateRequest), and the SDK requests exactly the metadata's scope,
 * so each string here is both the metadata value and the request.
 *
 * Changing a string changes what a NEW sign-in consents to. Existing tokens
 * keep the scope they were issued with, refreshes included (the provider
 * re-derives a refreshed token's scope from the original request, never from
 * the current metadata), so a change never breaks a signed-in session.
 */
import { includeEnabled } from "../config.ts";

// Every collection the app writes to the user's PUBLIC repo, under either
// client (a spaces-client token replaces the default one for that DID, so
// it needs them all too). All of them are tvlog's own (at.stim.tv.*): since
// the lists moved to at.stim.tv.list / .listItem (December 2026) tvlog writes
// nothing in another app's namespace.
//   at.stim.tv.log       the diary (logs, catch-up, Trakt import)
//   at.stim.tv.settings  the settings record (Settings' Notes row)
//   at.stim.tv.favorite  favourite shows (and, legacy, seasons/episodes)
//   at.stim.tv.favoriteSeason / .favoriteEpisode  favourite seasons and
//                        episodes, one collection each (December 2026)
//   at.stim.tv.list / .listItem  the shelves (watchlist, watching, watched)
//                        and the user's own lists
//   at.stim.tv.follow    who the user follows on tvlog (December 2026)
//   at.stim.tv.like      likes on public notes (December 2026; a like on a
//                        friends-only note goes to the friends space instead)
//   at.stim.tv.reply     replies on public notes (December 2026; likewise, a
//                        reply on a friends-only note goes to the friends space)
//   at.stim.tv.rating    ratings of shows and seasons (December 2026)
// putRecord needs create AND update on its collection, delete removes logs
// and items, so each gets every action (a bare repo:<nsid>).
export const PUBLIC_REPO_COLLECTIONS = [
  "at.stim.tv.log",
  "at.stim.tv.settings",
  "at.stim.tv.favorite",
  "at.stim.tv.list",
  "at.stim.tv.listItem",
  "at.stim.tv.follow",
  "at.stim.tv.favoriteSeason",
  "at.stim.tv.favoriteEpisode",
  "at.stim.tv.like",
  "at.stim.tv.reply",
  "at.stim.tv.rating",
] as const;

// Season and episode favorites (src/lib/favorites.ts), split out of
// at.stim.tv.favorite in December 2026. Sessions granted before can still
// favorite SHOWS; hearting a season or episode asks them to sign in again
// right there (as Follow does: /api/favorite answers 403 { reauth } without
// the X-Tvlog-Reauth header), and their legacy records move once they can.
export const FAVORITE_KIND_SCOPE_COLLECTIONS = ["at.stim.tv.favoriteSeason", "at.stim.tv.favoriteEpisode"] as const;

// Follows (src/lib/follows.ts). Added after the lists: sessions granted before
// it can't write them, and are asked to sign in again only when they tap
// Follow (no global card; /api/follow answers 403 { reauth } without the
// X-Tvlog-Reauth header, and the button offers the sign-in itself).
export const FOLLOW_SCOPE_COLLECTION = "at.stim.tv.follow";

// Likes on notes (src/lib/likes.ts). Added after follows, the same way:
// sessions granted before it are asked to sign in again only when they tap
// a heart (/api/likes answers 403 { reauth: true } without the global
// header). A like on a friends-only note is a space write instead
// (scopeCanLikeInFriends).
export const LIKE_SCOPE_COLLECTION = "at.stim.tv.like";

// Replies on notes (src/lib/replies.ts). Added after likes, the same way:
// sessions granted before it are asked to sign in again only when they send
// a reply (/api/replies answers 403 { reauth } without the global header).
// A reply on a friends-only note is a space write (scopeCanReplyInFriends).
export const REPLY_SCOPE_COLLECTION = "at.stim.tv.reply";

// Ratings of shows and seasons (src/lib/ratings.ts). Added after replies, the
// same way: sessions granted before it are asked to sign in again only when
// they save a rating (/api/rating answers 403 { reauth } without the global
// header).
export const RATING_SCOPE_COLLECTION = "at.stim.tv.rating";

// The collections a session must be able to write before tvlog touches its
// lists (src/lib/atproto/listGate.ts). A session from before the move was
// granted the Popfeed collections instead and is asked to sign in again.
export const LIST_COLLECTIONS = ["at.stim.tv.list", "at.stim.tv.listItem"] as const;

// The published permission set holding the SPACE grants
// (lexicons/at.stim.tv.permissions.json): diary and shared watchlist. Spaces
// client only.
export const PERMISSION_SET_SCOPE = "include:at.stim.tv.permissions";

// The published permission set holding the public-repo grants
// (lexicons/at.stim.tv.authApp.json): the six collections above, under the
// set's own authority (an include may only grant collections in its own
// namespace, @atproto/oauth-scopes IncludeScope.isParentAuthorityOf). With
// it the consent screen shows one "tvlog" entry (the set's title and
// detail) instead of a row per collection. Resolving it is a network step
// (DNS _lexicon.tv.stim.at -> the authority repo) that hard-fails an
// authorization (invalid_scope) when it can't be done, so it is OFF unless
// TVLOG_OAUTH_INCLUDE=on, and a refused include falls back to the explicit
// repo: scopes (oauth.ts authorizeWithFallback).
export const APP_PERMISSION_SET = "at.stim.tv.authApp";
export const APP_INCLUDE_SCOPE = `include:${APP_PERMISSION_SET}`;

const REPO_SCOPES = PUBLIC_REPO_COLLECTIONS.map((c) => `repo:${c}`);

/** The default client, explicit form: tvlog's public-repo collections. */
export const OAUTH_SCOPE = ["atproto", ...REPO_SCOPES].join(" ");

/** The spaces client, explicit form: the same, plus the space grants. */
export const SPACES_OAUTH_SCOPE = [
  "atproto",
  PERMISSION_SET_SCOPE,
  ...REPO_SCOPES,
].join(" ");

/** The default client, include form: one permission set. */
export const INCLUDE_OAUTH_SCOPE = ["atproto", APP_INCLUDE_SCOPE].join(" ");

/** The spaces client, include form: the space set and the app set. */
export const INCLUDE_SPACES_OAUTH_SCOPE = ["atproto", PERMISSION_SET_SCOPE, APP_INCLUDE_SCOPE].join(" ");

// What each client's metadata declared in the release before this one (the
// ten collections production asked for with replies, before
// at.stim.tv.rating). Only used to retry an authorization the server refused
// with invalid_scope (oauth.ts authorizeWithFallback): an authorization
// server caches client metadata (the reference provider for 10 minutes), so
// right after a deploy it may still hold the old metadata and refuse a token
// it doesn't declare. The old metadata declared exactly these strings, so the
// retry succeeds there, and the new metadata declares neither, so the retry
// can't succeed anywhere else. A token from that retry lacks the rating
// grant; that user is asked to sign in again only if they save a rating.
// Update them to the live strings whenever a scope changes; nothing else
// uses them.
export const PREVIOUS_OAUTH_SCOPE =
  "atproto repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:at.stim.tv.list repo:at.stim.tv.listItem repo:at.stim.tv.follow repo:at.stim.tv.favoriteSeason repo:at.stim.tv.favoriteEpisode repo:at.stim.tv.like repo:at.stim.tv.reply";
export const PREVIOUS_SPACES_OAUTH_SCOPE =
  "atproto include:at.stim.tv.permissions repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:at.stim.tv.list repo:at.stim.tv.listItem repo:at.stim.tv.follow repo:at.stim.tv.favoriteSeason repo:at.stim.tv.favoriteEpisode repo:at.stim.tv.like repo:at.stim.tv.reply";

export type ClientTag = "default" | "spaces";

export interface ClientScopes {
  // The client metadata's `scope`: every token any request below may ask
  // for (the authorization server refuses a token the metadata doesn't
  // declare).
  metadata: string;
  // What a sign-in asks for first.
  request: string;
  // What it asks for when that is refused with invalid_scope, in order.
  fallbacks: string[];
}

/**
 * The scopes a client declares and requests. Include off (the default): the
 * explicit repo: scopes, as before. Include on: the metadata declares both
 * forms, a sign-in asks for the include form, and an invalid_scope refusal
 * (the set couldn't be resolved, or the server doesn't take includes) is
 * retried with the explicit form, then with the previous release's string.
 */
export function clientScopes(tag: ClientTag, include: boolean = includeEnabled()): ClientScopes {
  const explicit = tag === "spaces" ? SPACES_OAUTH_SCOPE : OAUTH_SCOPE;
  const previous = tag === "spaces" ? PREVIOUS_SPACES_OAUTH_SCOPE : PREVIOUS_OAUTH_SCOPE;
  if (!include) return { metadata: explicit, request: explicit, fallbacks: [previous] };
  const inc = tag === "spaces" ? INCLUDE_SPACES_OAUTH_SCOPE : INCLUDE_OAUTH_SCOPE;
  const metadata = [...new Set([...inc.split(" "), ...explicit.split(" ")])].join(" ");
  return { metadata, request: inc, fallbacks: [explicit, previous] };
}

type RepoAction = "create" | "update" | "delete";

/**
 * Whether a granted scope (a token's `scope`) may perform `action` on
 * records in `collection` of the user's own repo. Mirrors the PDS's check
 * (@atproto/oauth-scopes ScopePermissionsTransition.allowsRepo) for the forms
 * a token can carry: `transition:generic` allows everything; a repo
 * permission allows it when it names the collection (positionally or as a
 * `collection` param) or `*`, and either names no action or includes it. An
 * `include:` is expanded by the authorization server before the token is
 * issued, so a token never carries one. scripts/oauth-scope-check.ts
 * compares this with the library.
 */
export function scopeAllowsRepo(
  scope: string | undefined | null,
  collection: string,
  action: RepoAction,
): boolean {
  if (!scope) return false;
  for (const token of scope.split(" ")) {
    if (token === "transition:generic") return true;
    const m = /^repo(?::([^?]*))?(?:\?(.*))?$/.exec(token);
    if (!m) continue;
    const params = new URLSearchParams(m[2] ?? "");
    const collections = params.getAll("collection");
    if (m[1]) collections.unshift(decodeURIComponent(m[1]));
    const actions = params.getAll("action");
    if (
      (collections.includes("*") || collections.includes(collection)) &&
      (actions.length === 0 || actions.includes(action))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Whether a granted scope lets tvlog keep the account's lists: create,
 * update and delete in both list collections. False for every token issued
 * before the lists moved (they name social.popfeed.feed.list/.listItem), so
 * those sessions are asked to sign in again; true for transition:generic.
 */
export function scopeCanWriteLists(scope: string | undefined | null): boolean {
  return LIST_COLLECTIONS.every((c) =>
    (["create", "update", "delete"] as const).every((a) => scopeAllowsRepo(scope, c, a)),
  );
}

/**
 * Whether a granted scope lets tvlog follow and unfollow: create, update
 * (putRecord) and delete in at.stim.tv.follow. False for every token issued
 * before follows existed; true for transition:generic.
 */
export function scopeCanFollow(scope: string | undefined | null): boolean {
  return (["create", "update", "delete"] as const).every((a) => scopeAllowsRepo(scope, FOLLOW_SCOPE_COLLECTION, a));
}

/**
 * Whether a granted scope lets tvlog keep season and episode favorites:
 * create, update and delete in both of their collections. False for every
 * token issued before the split; true for transition:generic.
 */
export function scopeCanFavoriteKinds(scope: string | undefined | null): boolean {
  return FAVORITE_KIND_SCOPE_COLLECTIONS.every((c) =>
    (["create", "update", "delete"] as const).every((a) => scopeAllowsRepo(scope, c, a)),
  );
}

/**
 * Whether a granted scope lets tvlog like and unlike PUBLIC notes: create,
 * update (putRecord) and delete in at.stim.tv.like. False for every token
 * issued before likes existed; true for transition:generic.
 */
export function scopeCanLike(scope: string | undefined | null): boolean {
  return (["create", "update", "delete"] as const).every((a) => scopeAllowsRepo(scope, LIKE_SCOPE_COLLECTION, a));
}

// --- friends-only notes (December 2026) ---------------------------------------
//
// A per-author space of type at.stim.tv.friends (skey "friends") whose
// members are the author's tvlog mutuals, holding at.stim.tv.note records
// keyed by the log's rkey (src/lib/friendsNotes). Its grant is one more
// entry in the SAME permission set (include:at.stim.tv.permissions), so no
// client metadata string changes: a token consented before the set gained
// the entry simply lacks it, and scopeHasFriendsGrant says so. Such a
// session is asked to sign in again only where it matters (choosing
// Friends, or the quiet line on a show page), never with a global card.
export const FRIENDS_SPACE_TYPE = "at.stim.tv.friends";
export const FRIENDS_SPACE_KEY = "friends";
export const NOTE_COLLECTION_NSID = "at.stim.tv.note";

export type SpaceAction = "read" | "create" | "update" | "delete";
export type SpaceManageOp = "create" | "update" | "delete";

/**
 * Whether a granted scope allows one space operation, mirroring
 * @atproto/oauth-scopes SpacePermission.matches for the forms a token
 * carries (an include: is expanded before the token is issued):
 * `space:<type|*>?authority=<did|*>&skey=<key|*>&collection=..&action=..&manage=..`.
 * Defaults as the library's parser: authority "self" (matches no concrete
 * DID once unresolved), skey "*", actions read/create/update/delete, no
 * collections (no write targets), no manage ops. Reads are
 * collection-independent. `transition:generic` allows everything.
 * scripts/friends-notes-check.ts compares this with the library.
 */
export function scopeAllowsSpace(
  scope: string | undefined | null,
  target: {
    spaceType: string;
    authority: string;
    skey: string;
  } & ({ action: SpaceAction; collection?: string; manage?: undefined } | { manage: SpaceManageOp; action?: undefined }),
): boolean {
  if (!scope) return false;
  for (const token of scope.split(" ")) {
    if (token === "transition:generic") return true;
    const m = /^space(?::([^?]*))?(?:\?(.*))?$/.exec(token);
    if (!m) continue;
    const params = new URLSearchParams(m[2] ?? "");
    const type = m[1] ? decodeURIComponent(m[1]) : params.get("spaceType");
    if (!type) continue;
    if (type !== "*" && type !== target.spaceType) continue;
    const authority = params.get("authority") ?? "self";
    if (authority !== "*" && authority !== target.authority) continue;
    const skey = params.get("skey") ?? "*";
    if (skey !== "*" && skey !== target.skey) continue;
    const actions = params.getAll("action");
    const effective = actions.length ? actions : ["read", "create", "update", "delete"];
    if (target.manage !== undefined) {
      if (params.getAll("manage").includes(target.manage)) return true;
      continue;
    }
    if (target.action === "read") {
      if (effective.includes("read")) return true;
      continue;
    }
    const collections = params.getAll("collection");
    if (
      effective.includes(target.action) &&
      (collections.includes("*") || (target.collection !== undefined && collections.includes(target.collection)))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Whether a granted scope carries everything friends-only notes need from
 * this account: reading any author's friends space (a friend's notes), and
 * in its own (authority = `did`) creating the space, keeping its member
 * list, and writing at.stim.tv.note. False for every token issued before
 * the permission set gained the friends entry, and for a default-client
 * token; true for transition:generic.
 */
export function scopeHasFriendsGrant(scope: string | undefined | null, did: string): boolean {
  const own = { spaceType: FRIENDS_SPACE_TYPE, authority: did, skey: FRIENDS_SPACE_KEY };
  const other = { spaceType: FRIENDS_SPACE_TYPE, authority: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", skey: FRIENDS_SPACE_KEY };
  return (
    scopeAllowsSpace(scope, { ...other, action: "read" }) &&
    (["create", "update", "delete"] as const).every(
      (a) =>
        scopeAllowsSpace(scope, { ...own, action: a, collection: NOTE_COLLECTION_NSID }) &&
        scopeAllowsSpace(scope, { ...own, manage: a }),
    )
  );
}

// --- per-list visibility (December 2026) ---------------------------------------
//
// A custom list (at.stim.tv.list + its at.stim.tv.listItem records) lives in
// the public repo, the friends space (Friends) or the diary space (Private);
// src/lib/listHomes.ts. Both space entries of the permission set gained the
// two list collections; a token consented before that lacks them (no client
// scope string changed), and scopeCanKeepListsIn says so without a network
// call. Such a session is asked to sign in again only when it picks Friends
// or Private for a list.
export const DIARY_SPACE_TYPE = "at.stim.tv.diary";
export const DIARY_SPACE_KEY = "diary";
export const LIST_SPACE_COLLECTIONS = ["at.stim.tv.list", "at.stim.tv.listItem"] as const;

/**
 * Whether a granted scope lets tvlog keep this account's lists in a space
 * home: create, update and delete on both list collections in the
 * account's own friends space ("friends") or diary space ("private"),
 * reading it, and creating it. Friends also needs what friends-only notes
 * need to keep the member list (scopeHasFriendsGrant). True for
 * transition:generic.
 */
export function scopeCanKeepListsIn(
  scope: string | undefined | null,
  did: string,
  home: "friends" | "private",
): boolean {
  const target =
    home === "friends"
      ? { spaceType: FRIENDS_SPACE_TYPE, authority: did, skey: FRIENDS_SPACE_KEY }
      : { spaceType: DIARY_SPACE_TYPE, authority: did, skey: DIARY_SPACE_KEY };
  const writes = LIST_SPACE_COLLECTIONS.every((c) =>
    (["create", "update", "delete"] as const).every((a) => scopeAllowsSpace(scope, { ...target, action: a, collection: c })),
  );
  if (!writes || !scopeAllowsSpace(scope, { ...target, action: "read" })) return false;
  if (!scopeAllowsSpace(scope, { ...target, manage: "create" })) return false;
  return home === "friends" ? scopeHasFriendsGrant(scope, did) : true;
}

/**
 * A write this session's token can't make: it was granted before tvlog's
 * lists moved to at.stim.tv.list / .listItem. API routes answer it with 403
 * and `reauth: true` (src/lib/apiErrors.ts), and the app offers a one-tap
 * sign-in for the same account (src/components/ReauthPrompt.tsx).
 */
export class ReauthRequiredError extends Error {
  readonly reauth = true;
  constructor() {
    super("tvlog was updated. Sign in again to keep your lists in sync.");
    this.name = "ReauthRequiredError";
  }
}

/**
 * Whether an error means "this token lacks a grant": tvlog's own refusal
 * (ReauthRequiredError), or the PDS refusing a write for a missing scope
 * (@atproto/oauth-scopes ScopeMissingError, 403 "Missing required scope").
 */
export function isReauthError(err: unknown): boolean {
  const e = err as { name?: unknown; error?: unknown; message?: unknown; reauth?: unknown } | null;
  if (!e) return false;
  if (e.reauth === true || e.name === "ReauthRequiredError") return true;
  if (e.error === "ScopeMissingError" || e.name === "ScopeMissingError") return true;
  return typeof e.message === "string" && /Missing required scope/i.test(e.message);
}

/**
 * Whether a granted scope lets tvlog like FRIENDS-ONLY notes: at.stim.tv.like
 * written and deleted in the account's own friends space, plus what keeping
 * that space needs (scopeHasFriendsGrant: creating it and its member list).
 * False for a token consented before the permission set's friends entry
 * gained at.stim.tv.like; true for transition:generic.
 */
export function scopeCanLikeInFriends(scope: string | undefined | null, did: string): boolean {
  const own = { spaceType: FRIENDS_SPACE_TYPE, authority: did, skey: FRIENDS_SPACE_KEY };
  return (
    scopeHasFriendsGrant(scope, did) &&
    (["create", "update", "delete"] as const).every((a) =>
      scopeAllowsSpace(scope, { ...own, action: a, collection: LIKE_SCOPE_COLLECTION }),
    )
  );
}

/**
 * Whether a granted scope lets tvlog write and delete replies on PUBLIC
 * notes: create and delete in at.stim.tv.reply (replies are never edited).
 * False for every token issued before replies existed; true for
 * transition:generic.
 */
export function scopeCanReply(scope: string | undefined | null): boolean {
  return (["create", "delete"] as const).every((a) => scopeAllowsRepo(scope, REPLY_SCOPE_COLLECTION, a));
}

/**
 * Whether a granted scope lets tvlog keep ratings: create, update (putRecord)
 * and delete in at.stim.tv.rating. False for every token issued before
 * ratings existed; true for transition:generic.
 */
export function scopeCanRate(scope: string | undefined | null): boolean {
  return (["create", "update", "delete"] as const).every((a) => scopeAllowsRepo(scope, RATING_SCOPE_COLLECTION, a));
}

/**
 * Whether a granted scope lets tvlog reply on FRIENDS-ONLY notes:
 * at.stim.tv.reply created and deleted in the account's own friends space,
 * plus what keeping that space needs (scopeHasFriendsGrant). False for a
 * token consented before the permission set's friends entry gained
 * at.stim.tv.reply; true for transition:generic.
 */
export function scopeCanReplyInFriends(scope: string | undefined | null, did: string): boolean {
  const own = { spaceType: FRIENDS_SPACE_TYPE, authority: did, skey: FRIENDS_SPACE_KEY };
  return (
    scopeHasFriendsGrant(scope, did) &&
    (["create", "delete"] as const).every((a) =>
      scopeAllowsSpace(scope, { ...own, action: a, collection: REPLY_SCOPE_COLLECTION }),
    )
  );
}
