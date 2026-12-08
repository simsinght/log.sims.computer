/**
 * The OAuth scopes both tvlog clients ask for, and the one question the app
 * asks of a granted scope. Standalone (no imports) so the check scripts can
 * load it: `node scripts/oauth-scope-check.ts` verifies these strings against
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

// Every collection the app writes to the user's PUBLIC repo, under either
// client (a spaces-client token replaces the default one for that DID, so
// it needs them all too).
//   at.stim.tv.log       the diary (logs, catch-up, Trakt import)
//   at.stim.tv.settings  the settings record (Settings' Notes row)
//   at.stim.tv.favorite  favourite shows (requested ahead of the feature so
//                        nobody has to consent again when it ships)
//   social.popfeed.feed.list / .listItem  the public shelf cards (watchlist,
//                        watching, watched), written for every account
// putRecord needs create AND update on its collection, delete removes logs
// and cards, so each gets every action (a bare repo:<nsid>).
export const PUBLIC_REPO_COLLECTIONS = [
  "at.stim.tv.log",
  "at.stim.tv.settings",
  "at.stim.tv.favorite",
  "social.popfeed.feed.list",
  "social.popfeed.feed.listItem",
] as const;

// Pre-rename diary collections. The one-time lexicon migration
// (lexiconMigration.ts) re-creates their records as at.stim.tv.log and
// deletes the old copies in one applyWrites. NOT requested any more (no real
// account has records there, only test accounts): a token from either client
// can't delete in them, so the appview never starts the move for it
// (scopeCanDeleteLegacy). A transition:generic session still can.
export const LEGACY_DELETE_COLLECTIONS = [
  "computer.sims.log.watch",
  "at.stim.tv.watch",
] as const;

// The published permission set (lexicons/at.stim.tv.permissions.json): the
// diary and shared-watchlist SPACE grants. Spaces client only: resolving it
// is a network step that hard-fails authorization when it can't be resolved,
// and only accounts that keep something in a space need it.
export const PERMISSION_SET_SCOPE = "include:at.stim.tv.permissions";

const REPO_SCOPES = PUBLIC_REPO_COLLECTIONS.map((c) => `repo:${c}`);

/** The default client: tvlog's public-repo collections. */
export const OAUTH_SCOPE = ["atproto", ...REPO_SCOPES].join(" ");

/** The spaces client: the same, plus the space grants of the permission set. */
export const SPACES_OAUTH_SCOPE = [
  "atproto",
  PERMISSION_SET_SCOPE,
  ...REPO_SCOPES,
].join(" ");

// What each client's metadata declared in the release before this one (the
// first narrow scopes, with the legacy delete grants and the blob grant).
// Only used to retry an authorization the server refused with invalid_scope
// (oauth.ts authorizeWithFallback): an authorization server caches client
// metadata (the reference provider for 10 minutes), so right after a deploy
// it may still hold the old metadata and refuse a token it doesn't declare.
// The old metadata declared exactly these strings, so the retry succeeds
// there, and the new metadata declares neither, so the retry can't succeed
// anywhere else. Update them to the live strings whenever a scope changes;
// nothing else uses them.
export const PREVIOUS_OAUTH_SCOPE =
  "atproto repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:social.popfeed.feed.list repo:social.popfeed.feed.listItem repo:computer.sims.log.watch?action=delete repo:at.stim.tv.watch?action=delete blob?accept=image/jpeg&accept=image/png&accept=image/webp";
export const PREVIOUS_SPACES_OAUTH_SCOPE =
  "atproto include:at.stim.tv.permissions repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:social.popfeed.feed.list repo:social.popfeed.feed.listItem repo:computer.sims.log.watch?action=delete repo:at.stim.tv.watch?action=delete blob?accept=image/jpeg&accept=image/png&accept=image/webp";

/**
 * Whether a granted scope (a token's `scope`) may delete records in
 * `collection` of the user's own repo. Mirrors the PDS's check
 * (@atproto/oauth-scopes ScopePermissionsTransition.allowsRepo) for the forms
 * a token can carry: `transition:generic` allows everything; a repo
 * permission allows it when it names the collection (positionally or as a
 * `collection` param) or `*`, and either names no action or includes
 * `delete`. scripts/oauth-scope-check.ts compares this with the library.
 */
export function scopeAllowsRepoDelete(
  scope: string | undefined | null,
  collection: string,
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
      (actions.length === 0 || actions.includes("delete"))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Whether a granted scope lets the lexicon migration delete the pre-rename
 * records (lexiconMigration.ts MigrationOpts.canWriteOld). True for a
 * transition:generic token (sessions from before the narrow scopes) and for
 * a token from the release that requested the delete grants; false for
 * every token issued since.
 */
export function scopeCanDeleteLegacy(scope: string | undefined | null): boolean {
  return LEGACY_DELETE_COLLECTIONS.every((c) => scopeAllowsRepoDelete(scope, c));
}
