/**
 * Standalone checks for the OAuth scopes both clients ask for
 * (src/lib/atproto/scopes.ts): every token parses under the reference grammar
 * (@atproto/oauth-scopes, the package the PDS and its authorization server
 * use), no transition:* or appview (rpc:) grant is asked for, every
 * collection the app writes is covered (or is a space-only collection the
 * permission set covers), nothing outside at.stim.tv.* is written or granted
 * (the lists moved off Popfeed's collections), the app permission set
 * (at.stim.tv.authApp, TVLOG_OAUTH_INCLUDE=on) expands to exactly the
 * explicit grants under the reference provider's rules, the fallback chain
 * is right, and the granted-scope helpers (scopeAllowsRepo,
 * scopeCanWriteLists: who must sign in again) agree with the library. No network. Run with
 * `node scripts/oauth-scope-check.ts` (Node >= 22.18). Exits non-zero on any
 * failed check.
 */
import fs from "node:fs";
import path from "node:path";
import {
  IncludeScope,
  ScopePermissions,
  ScopePermissionsTransition,
  isAtprotoOauthScope,
} from "@atproto/oauth-scopes";
import {
  APP_INCLUDE_SCOPE,
  APP_PERMISSION_SET,
  INCLUDE_OAUTH_SCOPE,
  INCLUDE_SPACES_OAUTH_SCOPE,
  LIST_COLLECTIONS,
  OAUTH_SCOPE,
  PERMISSION_SET_SCOPE,
  PREVIOUS_OAUTH_SCOPE,
  PREVIOUS_SPACES_OAUTH_SCOPE,
  FAVORITE_KIND_SCOPE_COLLECTIONS,
  scopeCanFavoriteKinds,
  PUBLIC_REPO_COLLECTIONS,
  FOLLOW_SCOPE_COLLECTION,
  LIKE_SCOPE_COLLECTION,
  REPLY_SCOPE_COLLECTION,
  RATING_SCOPE_COLLECTION,
  scopeCanRate,
  ReauthRequiredError,
  SPACES_OAUTH_SCOPE,
  clientScopes,
  isReauthError,
  scopeAllowsRepo,
  scopeCanFollow,
  scopeCanLike,
  scopeCanLikeInFriends,
  scopeCanWriteLists,
} from "../src/lib/atproto/scopes.ts";
import { includeEnabled } from "../src/lib/config.ts";

// What sessions from before the lists moved (December 2026) were granted:
// the Popfeed list collections instead of tvlog's own.
const POPFEED_ERA_SCOPE =
  "atproto repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:social.popfeed.feed.list repo:social.popfeed.feed.listItem";
const POPFEED_ERA_SPACES_SCOPE =
  "atproto include:at.stim.tv.permissions repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:social.popfeed.feed.list repo:social.popfeed.feed.listItem";

// Collections tvlog wrote before (Popfeed's, the pre-rename diary): never
// granted, never written.
const NOT_OURS = [
  "social.popfeed.feed.list",
  "social.popfeed.feed.listItem",
  "computer.sims.log.watch",
  "at.stim.tv.watch",
];

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const root = new URL("../", import.meta.url).pathname;
const src = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(rel));
    else if (/\.tsx?$/.test(e.name)) out.push(rel);
  }
  return out;
}

const CLIENTS = {
  default: OAUTH_SCOPE,
  spaces: SPACES_OAUTH_SCOPE,
  "default (include)": INCLUDE_OAUTH_SCOPE,
  "spaces (include)": INCLUDE_SPACES_OAUTH_SCOPE,
  "default metadata (include on)": clientScopes("default", true).metadata,
  "spaces metadata (include on)": clientScopes("spaces", true).metadata,
} as const;
const ACTIONS = ["create", "update", "delete"] as const;

console.log("grammar");
for (const [name, scope] of Object.entries(CLIENTS)) {
  const tokens = scope.split(" ");
  check(`${name}: starts with atproto`, tokens[0] === "atproto");
  check(`${name}: no duplicate tokens`, new Set(tokens).size === tokens.length, tokens);
  for (const t of tokens) {
    check(`${name}: "${t}" is a valid atproto scope`, isAtprotoOauthScope(t));
  }
  check(`${name}: no transition:* scope`, !tokens.some((t) => t.startsWith("transition:")), tokens);
  check(`${name}: no rpc/account/identity grant`, !tokens.some((t) => /^(rpc|account|identity)\b/.test(t)), tokens);
  check(`${name}: no wildcard repo grant`, !tokens.some((t) => /^repo(:\*|\?.*collection=\*)/.test(t)), tokens);
  check(`${name}: no blob grant (tvlog uploads nothing)`, !tokens.some((t) => /^blob\b/.test(t)), tokens);
  check(`${name}: nothing outside at.stim.tv (no Popfeed, no pre-rename grant)`, !NOT_OURS.some((c) => tokens.some((t) => t.includes(c))), tokens);
  check(`${name}: every repo grant is an at.stim.tv collection`, tokens.filter((t) => t.startsWith("repo")).every((t) => /^repo:at\.stim\.tv\.[a-zA-Z]+$/.test(t)), tokens);
}
check("default: no space permission set", !OAUTH_SCOPE.split(" ").some((t) => t.startsWith("include:")) && !INCLUDE_OAUTH_SCOPE.includes(PERMISSION_SET_SCOPE));
check("lists are granted: at.stim.tv.list and .listItem", LIST_COLLECTIONS.every((c) => OAUTH_SCOPE.split(" ").includes(`repo:${c}`)));
check("follows are granted: at.stim.tv.follow, both clients", [OAUTH_SCOPE, SPACES_OAUTH_SCOPE].every((sc) => sc.split(" ").includes(`repo:${FOLLOW_SCOPE_COLLECTION}`)));
check("likes are granted: at.stim.tv.like, both clients", [OAUTH_SCOPE, SPACES_OAUTH_SCOPE].every((sc) => sc.split(" ").includes(`repo:${LIKE_SCOPE_COLLECTION}`)));
check("spaces: carries include:at.stim.tv.permissions", SPACES_OAUTH_SCOPE.split(" ").includes(PERMISSION_SET_SCOPE));
check(
  "spaces = default + the permission set",
  SPACES_OAUTH_SCOPE.split(" ").filter((t) => t !== PERMISSION_SET_SCOPE).sort().join(" ") ===
    OAUTH_SCOPE.split(" ").sort().join(" "),
);

console.log("what the PDS would allow (explicit scopes)");
for (const [name, scope] of Object.entries({ default: OAUTH_SCOPE, spaces: SPACES_OAUTH_SCOPE })) {
  // A granular token is checked with the transition-aware class on the PDS;
  // with no transition:* token it reduces to the plain one.
  const p = new ScopePermissionsTransition(scope);
  for (const c of PUBLIC_REPO_COLLECTIONS) {
    check(`${name}: ${c} create/update/delete`, ACTIONS.every((action) => p.allowsRepo({ collection: c, action })));
  }
  for (const c of NOT_OURS) {
    check(`${name}: no write at all on ${c}`, !ACTIONS.some((action) => p.allowsRepo({ collection: c, action })));
  }
  for (const c of ["app.bsky.feed.post", "app.bsky.graph.follow", "app.bsky.actor.profile", "app.bsky.feed.like"]) {
    check(`${name}: no write on ${c}`, !ACTIONS.some((action) => p.allowsRepo({ collection: c, action })));
  }
  check(`${name}: no upload of any kind`, !p.allowsBlob({ mime: "image/jpeg" }) && !p.allowsBlob({ mime: "video/mp4" }));
  check(
    `${name}: no appview call on the user's behalf`,
    !p.allowsRpc({ aud: "did:web:api.bsky.app#bsky_appview", lxm: "app.bsky.actor.getPreferences" }) &&
      !p.allowsRpc({ aud: "*", lxm: "app.bsky.graph.getFollows" }),
  );
}

console.log("every collection the app writes is granted");
{
  // String constants anywhere under src: NAME = "nsid".
  const files = walk("src");
  const consts = new Map<string, string>();
  for (const f of files) {
    for (const m of src(f).matchAll(/\bconst ([A-Z_]+)\s*=\s*"([a-z][a-zA-Z0-9-]*(?:\.[a-zA-Z0-9-]+){2,})"/g)) {
      consts.set(m[1], m[2]);
    }
  }
  // Every write through the seam (write.ts) or the blob upload, with the
  // collection named in the call.
  const writes = new Set<string>();
  const callRe = /\b(?:writeCreate|writePut|writeDelete|createRecord|putRecord|deleteRecord|applyWritesCreate)\(\s*(?:opts\.)?agent\b[\s\S]{0,400}?collection:\s*([A-Za-z_."]+)/g;
  // Collections chosen at run time, and every NSID each can be.
  const favoriteNsids = ["FAVORITE_COLLECTION", "FAVORITE_SEASON_COLLECTION", "FAVORITE_EPISODE_COLLECTION"].map((n) => consts.get(n) ?? n);
  const dynamic: Record<string, string[]> = {
    // src/lib/favorites.ts favoriteCollection(kind)
    favoriteCollection: favoriteNsids,
    // src/lib/atproto/order.ts: the reordered record's own collection (a favorite or a list item)
    "w.collection": [...favoriteNsids, consts.get("LIST_ITEM_COLLECTION") ?? "LIST_ITEM_COLLECTION"],
  };
  for (const f of files) {
    if (f.endsWith(path.join("atproto", "write.ts"))) continue;
    for (const m of src(f).matchAll(callRe)) {
      const raw = m[1];
      const nsids = raw.startsWith('"') ? [raw.replaceAll('"', "")] : dynamic[raw] ?? [consts.get(raw)];
      check(`${f}: write collection ${raw} resolves to an NSID`, nsids.every((n) => !!n && n.includes(".")), raw);
      for (const n of nsids) if (n) writes.add(n);
    }
  }
  // The list copy's batch writes (applyWrites with op objects).
  const copy = src("src/lib/atproto/listCopy.ts");
  const copyWrites = [...copy.matchAll(/op: "create", collection: ([A-Z_]+)/g)].map((m) => consts.get(m[1]) ?? m[1]);
  check("the list copy writes the two list collections", copyWrites.sort().join() === "at.stim.tv.list,at.stim.tv.listItem", copyWrites);
  for (const c of copyWrites) writes.add(c);
  check("the scan found the app's writes", writes.size >= 5, [...writes]);
  check("no write names a collection outside at.stim.tv", [...writes].every((c) => c.startsWith("at.stim.tv.")), [...writes]);

  const perms = JSON.parse(src("lexicons/at.stim.tv.permissions.json"));
  const spaceCollections = new Set<string>(
    perms.defs.main.permissions.flatMap((p: { collection: string[] }) => p.collection),
  );
  const defaultPerms = new ScopePermissions(OAUTH_SCOPE);
  for (const c of [...writes].sort()) {
    const inRepo = ACTIONS.every((action) => defaultPerms.allowsRepo({ collection: c, action }));
    const spaceOnly = !inRepo && spaceCollections.has(c);
    check(`${c}: ${inRepo ? "repo grant in both clients" : "space-only, in the permission set"}`, inRepo || spaceOnly);
  }
  // Batch creates build their write objects away from the call, so also:
  // every collection the code names anywhere (`collection: CONST`) is either
  // granted, a space-only collection, a legacy delete, or only ever read.
  // Popfeed's list collections: read (the one-time copy, the fallback
  // before it), never written.
  const READ_ONLY = new Set<string>(["social.popfeed.feed.list", "social.popfeed.feed.listItem"]);
  const named = new Set<string>();
  for (const f of files) {
    for (const m of src(f).matchAll(/\bcollection:\s*([A-Z_]+)\b/g)) {
      const nsid = consts.get(m[1]);
      if (nsid) named.add(nsid);
    }
  }
  for (const c of [...named].sort()) {
    const covered =
      ACTIONS.every((action) => defaultPerms.allowsRepo({ collection: c, action })) ||
      spaceCollections.has(c) ||
      READ_ONLY.has(c);
    check(`named collection ${c} is covered`, covered);
  }
  const uploads = files.filter((f) => /\buploadBlob\(/.test(src(f)));
  check("no uploadBlob anywhere under src (no blob grant)", uploads.length === 0, uploads);
}

console.log("names match the app's");
{
  const consts = (f: string) => src(f);
  const named = consts("src/lib/atproto/records.ts") + consts("src/lib/lists.ts");
  check("records.ts / lists.ts collections are granted", ["LIST_COLLECTION", "LIST_ITEM_COLLECTION", "WATCH_COLLECTION"].every((n) => {
    const v = new RegExp(`\\b${n} = "([^"]+)"`).exec(named)?.[1];
    return !!v && (PUBLIC_REPO_COLLECTIONS as readonly string[]).includes(v);
  }));
  check(
    "settings collection is granted",
    (PUBLIC_REPO_COLLECTIONS as readonly string[]).includes(
      /SETTINGS_COLLECTION = "([^"]+)"/.exec(consts("src/lib/atproto/diaryMode.ts"))?.[1] ?? "",
    ),
  );
  check("favorites collection granted", (PUBLIC_REPO_COLLECTIONS as readonly string[]).includes("at.stim.tv.favorite"));
  {
    const favSrc = consts("src/lib/favorites.ts");
    const names = ["FAVORITE_SEASON_COLLECTION", "FAVORITE_EPISODE_COLLECTION"].map(
      (n) => new RegExp(`\\b${n} = "([^"]+)"`).exec(favSrc)?.[1] ?? "",
    );
    check(
      "season/episode favorite collections granted, the same names as src/lib/favorites.ts",
      names.every((v) => (PUBLIC_REPO_COLLECTIONS as readonly string[]).includes(v)) &&
        names.join(" ") === FAVORITE_KIND_SCOPE_COLLECTIONS.join(" "),
      names,
    );
    check("a token without the season/episode grants can't favorite kinds", !scopeCanFavoriteKinds("atproto repo:at.stim.tv.favorite"));
    check("a new token can", scopeCanFavoriteKinds(OAUTH_SCOPE) && scopeCanFavoriteKinds(SPACES_OAUTH_SCOPE));
    check("transition:generic can", scopeCanFavoriteKinds("atproto transition:generic"));
  }
  check(
    "follow collection granted, and the same name as src/lib/follows.ts",
    (PUBLIC_REPO_COLLECTIONS as readonly string[]).includes(FOLLOW_SCOPE_COLLECTION) &&
      /FOLLOW_COLLECTION = "([^"]+)"/.exec(consts("src/lib/follows.ts"))?.[1] === FOLLOW_SCOPE_COLLECTION,
  );
  check("the rename migration is gone", !fs.existsSync(path.join(root, "src/lib/atproto/lexiconMigration.ts")));
}

console.log("client metadata and authorize");
{
  const oauth = src("src/lib/atproto/oauth.ts");
  check("metadata: spaces client declares clientScopes(spaces)", /"spaces-client-metadata\.json", scope: clientScopes\("spaces"\)\.metadata/.test(oauth));
  check("metadata: default client declares clientScopes(default)", /"client-metadata\.json", scope: clientScopes\("default"\)\.metadata/.test(oauth));
  check("authorize asks for clientScopes' request, then its fallbacks", /const \{ request, fallbacks \} = clientScopes\(tag\)/.test(oauth) && /client\.authorize\(input, \{ \.\.\.extra, scope: attempts\[i\] \}\)/.test(oauth));
  check("oauth.ts defines no scope literal of its own", !/"atproto[ "]/.test(oauth));
  const direct = walk("src/app").filter((f) => /\.authorize\(/.test(src(f)));
  check("routes authorize only through authorizeWithFallback", direct.length === 0, direct);
  check("login route starts the full-grant sign-in (with its basic fallback)", src("src/app/api/auth/login/route.ts").includes("authorizeSignIn(value, origin, { intent: tag, basicOnly })"));
  check("upgrade route uses authorizeWithFallback", src("src/app/api/auth/upgrade/route.ts").includes('authorizeWithFallback("spaces",'));
  // The fallback must only ever be able to succeed against the old metadata:
  // the previous default scope must not be declared by the new metadata.
  // The previous strings are the ones the release before declared, so each
  // must hold at least one token the new metadata doesn't (or the fallback
  // could succeed against the NEW metadata and hand out the old grants).
  for (const [label, prev, cur] of [
    ["default", PREVIOUS_OAUTH_SCOPE, OAUTH_SCOPE],
    ["spaces", PREVIOUS_SPACES_OAUTH_SCOPE, SPACES_OAUTH_SCOPE],
    ["default (include metadata)", PREVIOUS_OAUTH_SCOPE, clientScopes("default", true).metadata],
    ["spaces (include metadata)", PREVIOUS_SPACES_OAUTH_SCOPE, clientScopes("spaces", true).metadata],
  ] as const) {
    check(`previous ${label} scope parses`, prev.split(" ").every((t) => isAtprotoOauthScope(t)));
    check(`previous ${label} scope differs from the current one`, prev !== cur);
    // Before follows, the previous string always held a token the new
    // metadata dropped, so its retry could only succeed against cached old
    // metadata. Adding at.stim.tv.follow, then at.stim.tv.like, only ADDED a
    // token: the previous string is now the current one minus the like
    // grant, which the new metadata also declares. That is acceptable only
    // because a token lacking the like grant is handled where it matters (a
    // note's heart asks for a sign-in; nothing else needs it), and the
    // previous string is tried last, after the explicit scope that carries it.
    const undeclared = prev.split(" ").some((t) => !cur.split(" ").includes(t));
    // The same held for the reply collection, and holds for the rating
    // collection (December 2026): the previous string (what production asks
    // for with replies) is the current one minus the rating grant, handled
    // at the rating sheet (a sign-in prompt there).
    const onlyNewMissing =
      !undeclared &&
      cur
        .split(" ")
        .filter((t) => !prev.split(" ").includes(t) && !t.startsWith("include:"))
        .join(" ") === `repo:${RATING_SCOPE_COLLECTION}`;
    check(
      `previous ${label} scope is undeclared by the new metadata, or lacks only the rating grant`,
      undeclared || onlyNewMissing,
    );
    check(`previous ${label} scope has no transition:*`, !prev.includes("transition:"));
  }
  check(
    "previous strings = what production requests today (main 9c1e3e5: ten collections, replies included)",
    PREVIOUS_OAUTH_SCOPE === "atproto repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:at.stim.tv.list repo:at.stim.tv.listItem repo:at.stim.tv.follow repo:at.stim.tv.favoriteSeason repo:at.stim.tv.favoriteEpisode repo:at.stim.tv.like repo:at.stim.tv.reply" &&
      PREVIOUS_SPACES_OAUTH_SCOPE === "atproto include:at.stim.tv.permissions repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:at.stim.tv.list repo:at.stim.tv.listItem repo:at.stim.tv.follow repo:at.stim.tv.favoriteSeason repo:at.stim.tv.favoriteEpisode repo:at.stim.tv.like repo:at.stim.tv.reply",
  );
  check(
    "previous strings = the current ones minus the rating grant",
    PREVIOUS_OAUTH_SCOPE === OAUTH_SCOPE.replace(` repo:${RATING_SCOPE_COLLECTION}`, "") &&
      PREVIOUS_SPACES_OAUTH_SCOPE === SPACES_OAUTH_SCOPE.replace(` repo:${RATING_SCOPE_COLLECTION}`, ""),
  );
  check("a new token may rate; the release before may not; transition:generic may",
    scopeCanRate(OAUTH_SCOPE) && scopeCanRate(SPACES_OAUTH_SCOPE) && !scopeCanRate(PREVIOUS_OAUTH_SCOPE) &&
      !scopeCanRate(PREVIOUS_SPACES_OAUTH_SCOPE) && scopeCanRate("atproto transition:generic") &&
      !scopeCanRate(`atproto repo:${RATING_SCOPE_COLLECTION}?action=create&action=update`));
  check("the rating collection joins the public-repo grants (REPLY stays)", OAUTH_SCOPE.includes(`repo:${REPLY_SCOPE_COLLECTION}`));
  for (const tag of ["default", "spaces"] as const) {
    const off = clientScopes(tag, false);
    const on = clientScopes(tag, true);
    const explicit = tag === "spaces" ? SPACES_OAUTH_SCOPE : OAUTH_SCOPE;
    check(`${tag}, include off: declares and asks for the explicit scopes, then the previous`, off.metadata === explicit && off.request === explicit && off.fallbacks.join("|") === (tag === "spaces" ? PREVIOUS_SPACES_OAUTH_SCOPE : PREVIOUS_OAUTH_SCOPE));
    check(`${tag}, include on: asks for the include form first`, on.request === (tag === "spaces" ? INCLUDE_SPACES_OAUTH_SCOPE : INCLUDE_OAUTH_SCOPE));
    check(`${tag}, include on: falls back to explicit, then previous`, on.fallbacks[0] === explicit && on.fallbacks.length === 2);
    const declared = new Set(on.metadata.split(" "));
    check(`${tag}, include on: metadata declares every token of the request and the explicit fallback`, [on.request, explicit].every((sc) => sc.split(" ").every((t) => declared.has(t))));
  }
  check("include is off unless TVLOG_OAUTH_INCLUDE=on", !includeEnabled({}) && !includeEnabled({ TVLOG_OAUTH_INCLUDE: "off" }) && includeEnabled({ TVLOG_OAUTH_INCLUDE: " ON " }));
}

console.log("the app permission set (lexicons/at.stim.tv.authApp.json) under the reference rules");
{
  const set = JSON.parse(src(`lexicons/${APP_PERMISSION_SET}.json`));
  check("it is a permission-set with a title and detail", set.id === APP_PERMISSION_SET && set.defs.main.type === "permission-set" && !!set.defs.main.title && !!set.defs.main.detail);
  const inc = IncludeScope.fromString(APP_INCLUDE_SCOPE);
  check("include scope parses", !!inc);
  const expanded = inc!.toScopes(set.defs.main);
  const perms = new ScopePermissions(["atproto", ...expanded].join(" "));
  check("expands to grants (none dropped by the authority rule)", expanded.length === set.defs.main.permissions.length, expanded);
  for (const c of PUBLIC_REPO_COLLECTIONS) {
    check(`expanded: ${c} create/update/delete`, ACTIONS.every((action) => perms.allowsRepo({ collection: c, action })));
  }
  for (const c of [...NOT_OURS, "app.bsky.feed.post"]) {
    check(`expanded: nothing on ${c}`, !ACTIONS.some((action) => perms.allowsRepo({ collection: c, action })));
  }
  // The authority rule, as the provider applies it: a set may only grant its
  // own namespace, so Popfeed's collections could never ride in it.
  const foreign = inc!.toScopes({ type: "permission-set", permissions: [{ type: "permission", resource: "repo", collection: ["social.popfeed.feed.list"] }] } as never);
  check("a foreign collection in the set would be dropped", foreign.length === 0, foreign);
  check("expanded token(s) grant the lists: no sign-in prompt for such a token", scopeCanWriteLists(["atproto", ...expanded].join(" ")), expanded);
  const spacesSet = JSON.parse(src("lexicons/at.stim.tv.permissions.json"));
  check("the spaces set holds only space grants (unchanged)", spacesSet.defs.main.permissions.every((p: { resource: string }) => p.resource === "space"));
}

console.log("granted-scope helper agrees with @atproto/oauth-scopes");
{
  const granted = [
    POPFEED_ERA_SCOPE,
    POPFEED_ERA_SPACES_SCOPE,
    PREVIOUS_OAUTH_SCOPE,
    PREVIOUS_SPACES_OAUTH_SCOPE,
    OAUTH_SCOPE,
    SPACES_OAUTH_SCOPE,
    "atproto",
    "",
    "atproto repo:*",
    "atproto repo?collection=*&action=delete",
    "atproto repo:at.stim.tv.list?action=create&action=update",
    "atproto repo?collection=at.stim.tv.list&collection=at.stim.tv.listItem",
    "atproto repo?collection=at.stim.tv.log&collection=at.stim.tv.list&collection=at.stim.tv.listItem&action=delete",
    "atproto transition:chat.bsky repo:at.stim.tv.log",
    "atproto transition:generic",
  ];
  const collections = [...LIST_COLLECTIONS, "at.stim.tv.log", FOLLOW_SCOPE_COLLECTION, "social.popfeed.feed.listItem", "app.bsky.feed.post", "app.bsky.graph.follow"];
  for (const g of granted) {
    const lib = new ScopePermissionsTransition(g || null);
    for (const c of collections) {
      for (const action of ACTIONS) {
        const want = lib.allowsRepo({ collection: c, action });
        check(`"${g}" ${action} ${c}: ${want}`, scopeAllowsRepo(g, c, action) === want);
      }
    }
  }
}

console.log("who must sign in again (scopeCanWriteLists)");
{
  check("a session from before the move (default): yes", !scopeCanWriteLists(POPFEED_ERA_SCOPE));
  check("a session from before the move (spaces): yes", !scopeCanWriteLists(POPFEED_ERA_SPACES_SCOPE));
  check("a session from the release before follows: no (lists are fine)", scopeCanWriteLists(PREVIOUS_OAUTH_SCOPE) && scopeCanWriteLists(PREVIOUS_SPACES_OAUTH_SCOPE));
  check("a new default session: no", scopeCanWriteLists(OAUTH_SCOPE));
  check("a new spaces session: no", scopeCanWriteLists(SPACES_OAUTH_SCOPE));
  check("transition:generic: no", scopeCanWriteLists("atproto transition:generic"));
  check("create/update only on the lists: yes (delete needed)", !scopeCanWriteLists("atproto repo:at.stim.tv.list?action=create&action=update repo:at.stim.tv.listItem?action=create&action=update"));
  check("no scope: yes", !scopeCanWriteLists("") && !scopeCanWriteLists(undefined));
  check("the gate's refusal is a reauth error", isReauthError(new ReauthRequiredError()));
  check("the PDS's missing-scope refusal is a reauth error", isReauthError(Object.assign(new Error("Missing required scope \"repo:at.stim.tv.list?action=create\""), { status: 403 })) && isReauthError({ error: "ScopeMissingError" }));
  check("other errors are not", !isReauthError(new Error("boom")) && !isReauthError(null) && !isReauthError({ error: "RateLimitExceeded" }));
}

console.log("who must sign in again to follow (scopeCanFollow)");
{
  check("a new default session: may follow", scopeCanFollow(OAUTH_SCOPE));
  check("a new spaces session: may follow", scopeCanFollow(SPACES_OAUTH_SCOPE));
  // The previous strings now date from after follows (they lack only the
  // season/episode favorite grants): a session from before follows is
  // the release-before-last's string.
  const beforeFollows = "atproto repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:at.stim.tv.list repo:at.stim.tv.listItem";
  check("a session from before follows: may not", !scopeCanFollow(beforeFollows));
  check("the release before (default/spaces): may follow", scopeCanFollow(PREVIOUS_OAUTH_SCOPE) && scopeCanFollow(PREVIOUS_SPACES_OAUTH_SCOPE));
  check("a Popfeed-era session: may not", !scopeCanFollow(POPFEED_ERA_SCOPE));
  check("transition:generic: may follow", scopeCanFollow("atproto transition:generic"));
  check("create/update only (no delete): may not", !scopeCanFollow(`atproto repo:${FOLLOW_SCOPE_COLLECTION}?action=create&action=update`));
  check("no scope: may not", !scopeCanFollow("") && !scopeCanFollow(undefined));
  check("app.bsky.graph.follow is never granted", !scopeAllowsRepo(OAUTH_SCOPE, "app.bsky.graph.follow", "create") && !scopeAllowsRepo(SPACES_OAUTH_SCOPE, "app.bsky.graph.follow", "create"));
  const set = JSON.parse(src(`lexicons/${APP_PERMISSION_SET}.json`));
  const expanded = IncludeScope.fromString(APP_INCLUDE_SCOPE)!.toScopes(set.defs.main);
  check("the app permission set grants follows too", scopeCanFollow(["atproto", ...expanded].join(" ")), expanded);
  const lex = JSON.parse(src(`lexicons/${FOLLOW_SCOPE_COLLECTION}.json`));
  check("lexicons/at.stim.tv.follow.json: a record with subject (did) and createdAt", lex.id === FOLLOW_SCOPE_COLLECTION && lex.defs.main.type === "record" && lex.defs.main.record.properties.subject.format === "did" && lex.defs.main.record.required.join() === "subject,createdAt");
}

console.log("who must sign in again to like (scopeCanLike, scopeCanLikeInFriends)");
{
  const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaab";
  check("a new default session: may like public notes", scopeCanLike(OAUTH_SCOPE));
  check("a new spaces session: may like public notes", scopeCanLike(SPACES_OAUTH_SCOPE));
  check("the release before (default/spaces): may", scopeCanLike(PREVIOUS_OAUTH_SCOPE) && scopeCanLike(PREVIOUS_SPACES_OAUTH_SCOPE));
  check("a token from before likes: may not", !scopeCanLike("atproto repo:at.stim.tv.log repo:at.stim.tv.follow"));
  check("transition:generic: may like", scopeCanLike("atproto transition:generic") && scopeCanLikeInFriends("atproto transition:generic", did));
  check("create/update only (no delete): may not", !scopeCanLike(`atproto repo:${LIKE_SCOPE_COLLECTION}?action=create&action=update`));
  check("app.bsky.feed.like is never granted", !scopeAllowsRepo(OAUTH_SCOPE, "app.bsky.feed.like", "create"));
  const set = JSON.parse(src(`lexicons/${APP_PERMISSION_SET}.json`));
  const expanded = IncludeScope.fromString(APP_INCLUDE_SCOPE)!.toScopes(set.defs.main);
  check("the app permission set grants likes too", scopeCanLike(["atproto", ...expanded].join(" ")), expanded);
  // The friends entry of the space permission set, expanded the way the
  // authorization server does (its tokens name the collections).
  const perms = JSON.parse(src("lexicons/at.stim.tv.permissions.json"));
  const friends = perms.defs.main.permissions.find((p: { spaceType: string }) => p.spaceType === "at.stim.tv.friends");
  check("the friends entry carries at.stim.tv.like", friends.collection.includes(LIKE_SCOPE_COLLECTION));
  const tokenOf = (collections: string[]) =>
    `space:${friends.spaceType}?authority=*&skey=friends&${collections.map((c) => `collection=${c}`).join("&")}&action=read&action=create&action=update&action=delete&manage=create&manage=update&manage=delete`;
  check("a token from the new set: may like friends-only notes", scopeCanLikeInFriends(`atproto ${tokenOf(friends.collection)}`, did));
  check(
    "a token from before the set gained likes: may not (asked at the heart only)",
    !scopeCanLikeInFriends(`atproto ${tokenOf(friends.collection.filter((c: string) => c !== LIKE_SCOPE_COLLECTION))}`, did),
  );
  check("a public-repo grant alone: may not like friends-only notes", !scopeCanLikeInFriends(OAUTH_SCOPE, did));
  const space = JSON.parse(src("lexicons/at.stim.tv.friends.json"));
  check("the friends space type lists at.stim.tv.like", space.defs.main.collections.includes(LIKE_SCOPE_COLLECTION));
  const lex = JSON.parse(src(`lexicons/${LIKE_SCOPE_COLLECTION}.json`));
  check(
    "lexicons/at.stim.tv.like.json: a record with subject (strongRef) and createdAt",
    lex.id === LIKE_SCOPE_COLLECTION && lex.defs.main.type === "record" && lex.defs.main.record.properties.subject.ref === "com.atproto.repo.strongRef" && lex.defs.main.record.required.join() === "subject,createdAt",
  );
  check(
    "like collection granted, and the same name as src/lib/likes.ts",
    (PUBLIC_REPO_COLLECTIONS as readonly string[]).includes(LIKE_SCOPE_COLLECTION) &&
      /LIKE_COLLECTION = "([^"]+)"/.exec(src("src/lib/likes.ts"))?.[1] === LIKE_SCOPE_COLLECTION,
  );
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
