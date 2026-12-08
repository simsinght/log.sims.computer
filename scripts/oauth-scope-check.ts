/**
 * Standalone checks for the OAuth scopes both clients ask for
 * (src/lib/atproto/scopes.ts): every token parses under the reference grammar
 * (@atproto/oauth-scopes, the package the PDS and its authorization server
 * use), no transition:* or appview (rpc:) grant is asked for, every
 * collection the app writes is covered (or is a space-only collection the
 * permission set covers), the legacy grants are delete-only, and the
 * granted-scope helper agrees with the library. No network. Run with
 * `node scripts/oauth-scope-check.ts` (Node >= 22.18). Exits non-zero on any
 * failed check.
 */
import fs from "node:fs";
import path from "node:path";
import {
  ScopePermissions,
  ScopePermissionsTransition,
  isAtprotoOauthScope,
} from "@atproto/oauth-scopes";
import {
  LEGACY_DELETE_COLLECTIONS,
  OAUTH_SCOPE,
  PERMISSION_SET_SCOPE,
  PREVIOUS_OAUTH_SCOPE,
  PREVIOUS_SPACES_OAUTH_SCOPE,
  PUBLIC_REPO_COLLECTIONS,
  SPACES_OAUTH_SCOPE,
  scopeAllowsRepoDelete,
  scopeCanDeleteLegacy,
} from "../src/lib/atproto/scopes.ts";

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

const CLIENTS = { default: OAUTH_SCOPE, spaces: SPACES_OAUTH_SCOPE } as const;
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
  check(`${name}: no legacy-collection grant`, !LEGACY_DELETE_COLLECTIONS.some((c) => tokens.some((t) => t.includes(c))), tokens);
}
check("default: no permission set (no space grants)", !OAUTH_SCOPE.split(" ").some((t) => t.startsWith("include:")));
check("spaces: carries include:at.stim.tv.permissions", SPACES_OAUTH_SCOPE.split(" ").includes(PERMISSION_SET_SCOPE));
check(
  "spaces = default + the permission set",
  SPACES_OAUTH_SCOPE.split(" ").filter((t) => t !== PERMISSION_SET_SCOPE).sort().join(" ") ===
    OAUTH_SCOPE.split(" ").sort().join(" "),
);

console.log("what the PDS would allow");
for (const [name, scope] of Object.entries(CLIENTS)) {
  // A granular token is checked with the transition-aware class on the PDS;
  // with no transition:* token it reduces to the plain one.
  const p = new ScopePermissionsTransition(scope);
  for (const c of PUBLIC_REPO_COLLECTIONS) {
    check(`${name}: ${c} create/update/delete`, ACTIONS.every((action) => p.allowsRepo({ collection: c, action })));
  }
  for (const c of LEGACY_DELETE_COLLECTIONS) {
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
  for (const f of files) {
    if (f.endsWith(path.join("atproto", "write.ts"))) continue;
    for (const m of src(f).matchAll(callRe)) {
      const raw = m[1];
      const nsid = raw.startsWith('"') ? raw.replaceAll('"', "") : consts.get(raw);
      check(`${f}: write collection ${raw} resolves to an NSID`, !!nsid, raw);
      if (nsid) writes.add(nsid);
    }
  }
  // The lexicon migration's batch writes (applyWrites with op objects).
  const mig = src("src/lib/atproto/lexiconMigration.ts");
  for (const m of mig.matchAll(/op: "create", collection: ([A-Z_]+)/g)) writes.add(consts.get(m[1]) ?? m[1]);
  check("the scan found the app's writes", writes.size >= 5, [...writes]);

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
  const READ_ONLY = new Set<string>([]);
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
      (LEGACY_DELETE_COLLECTIONS as readonly string[]).includes(c) ||
      READ_ONLY.has(c);
    check(`named collection ${c} is covered`, covered);
  }
  const uploads = files.filter((f) => /\buploadBlob\(/.test(src(f)));
  check("no uploadBlob anywhere under src (no blob grant)", uploads.length === 0, uploads);
}

console.log("names match the app's");
{
  const consts = (f: string) => src(f);
  check("records.ts collections are granted", ["LIST_COLLECTION", "LIST_ITEM_COLLECTION", "WATCH_COLLECTION"].every((n) => {
    const v = new RegExp(`${n} = "([^"]+)"`).exec(consts("src/lib/atproto/records.ts"))?.[1];
    return !!v && (PUBLIC_REPO_COLLECTIONS as readonly string[]).includes(v);
  }));
  check(
    "settings collection is granted",
    (PUBLIC_REPO_COLLECTIONS as readonly string[]).includes(
      /SETTINGS_COLLECTION = "([^"]+)"/.exec(consts("src/lib/atproto/diaryMode.ts"))?.[1] ?? "",
    ),
  );
  const mig = consts("src/lib/atproto/lexiconMigration.ts");
  const old = [/OLD_WATCH = "([^"]+)"/.exec(mig)?.[1], /INTERIM_WATCH = "([^"]+)"/.exec(mig)?.[1]];
  check("LEGACY_DELETE_COLLECTIONS = the migration's old collections", old.sort().join() === [...LEGACY_DELETE_COLLECTIONS].sort().join(), old);
  check("favorites collection requested ahead of the feature", (PUBLIC_REPO_COLLECTIONS as readonly string[]).includes("at.stim.tv.favorite"));
}

console.log("client metadata and authorize");
{
  const oauth = src("src/lib/atproto/oauth.ts");
  check("metadata: spaces client declares SPACES_OAUTH_SCOPE", /"spaces-client-metadata\.json", scope: SPACES_OAUTH_SCOPE/.test(oauth));
  check("metadata: default client declares OAUTH_SCOPE", /"client-metadata\.json", scope: OAUTH_SCOPE/.test(oauth));
  check("oauth.ts defines no scope literal of its own", !/"atproto[ "]/.test(oauth));
  const direct = walk("src/app").filter((f) => /\.authorize\(/.test(src(f)));
  check("routes authorize only through authorizeWithFallback", direct.length === 0, direct);
  check("login route uses authorizeWithFallback", src("src/app/api/auth/login/route.ts").includes("authorizeWithFallback(tag,"));
  check("upgrade route uses authorizeWithFallback", src("src/app/api/auth/upgrade/route.ts").includes('authorizeWithFallback("spaces",'));
  // The fallback must only ever be able to succeed against the old metadata:
  // the previous default scope must not be declared by the new metadata.
  // The previous strings are the ones the release before declared, so each
  // must hold at least one token the new metadata doesn't (or the fallback
  // could succeed against the NEW metadata and hand out the old grants).
  for (const [label, prev, cur] of [
    ["default", PREVIOUS_OAUTH_SCOPE, OAUTH_SCOPE],
    ["spaces", PREVIOUS_SPACES_OAUTH_SCOPE, SPACES_OAUTH_SCOPE],
  ] as const) {
    check(`previous ${label} scope parses`, prev.split(" ").every((t) => isAtprotoOauthScope(t)));
    check(`previous ${label} scope differs from the current one`, prev !== cur);
    check(
      `previous ${label} scope is undeclared by the new metadata`,
      prev.split(" ").some((t) => !cur.split(" ").includes(t)),
    );
    check(`previous ${label} scope has no transition:*`, !prev.includes("transition:"));
  }
}

console.log("granted-scope helper agrees with @atproto/oauth-scopes");
{
  const granted = [
    PREVIOUS_OAUTH_SCOPE,
    PREVIOUS_SPACES_OAUTH_SCOPE,
    OAUTH_SCOPE,
    SPACES_OAUTH_SCOPE,
    "atproto",
    "",
    "atproto repo:*",
    "atproto repo?collection=*&action=delete",
    "atproto repo:computer.sims.log.watch?action=create&action=update",
    "atproto repo?collection=computer.sims.log.watch&collection=at.stim.tv.watch&action=delete",
    "atproto repo:computer.sims.log.watch",
    "atproto transition:chat.bsky repo:at.stim.tv.log",
    "atproto transition:generic",
  ];
  const collections = [...LEGACY_DELETE_COLLECTIONS, "at.stim.tv.log", "app.bsky.feed.post"];
  for (const g of granted) {
    const lib = new ScopePermissionsTransition(g || null);
    for (const c of collections) {
      const want = lib.allowsRepo({ collection: c, action: "delete" });
      check(`"${g}" delete ${c}: ${want}`, scopeAllowsRepoDelete(g, c) === want);
    }
  }
  check("transition:generic sessions can run the migration", scopeCanDeleteLegacy("atproto transition:generic"));
  check("previous-release sessions can run the migration", scopeCanDeleteLegacy(PREVIOUS_OAUTH_SCOPE) && scopeCanDeleteLegacy(PREVIOUS_SPACES_OAUTH_SCOPE));
  check("new default sessions skip it", !scopeCanDeleteLegacy(OAUTH_SCOPE));
  check("new spaces sessions skip it", !scopeCanDeleteLegacy(SPACES_OAUTH_SCOPE));
  check("no scope: skip", !scopeCanDeleteLegacy(undefined));
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
