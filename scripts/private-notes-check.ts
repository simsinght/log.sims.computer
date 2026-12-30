/**
 * Standalone checks for private notes: diary-mode resolution
 * (src/lib/atproto/diaryMode.ts), the notes routing rule and the write
 * ordering (src/lib/atproto/privateNotes.ts), the read overlay, the
 * appview's private_notes table (store.ts), the unauthenticated spaces check
 * (spaces-support.ts), the lexicon files and the OAuth scope. No test
 * framework and NO network: every PDS call goes to an in-memory fake agent,
 * every fetch to a stub. Run with `node scripts/private-notes-check.ts`
 * (Node >= 22.18). Exits non-zero on any failed check.
 */
import fs from "node:fs";
import { ensureValidTid } from "@atproto/syntax";
import { SPACES_OAUTH_SCOPE } from "../src/lib/atproto/scopes.ts";
import {
  MODE_TTL_MS,
  classifySettingsResponse,
  currentDiaryMode,
  defaultMode,
  modeFromRecord,
  needsSpacesClient,
  refreshSessionMode,
  type CachedMode,
} from "../src/lib/atproto/diaryMode.ts";
import {
  LOG_COLLECTION,
  MOVE_TO_PUBLIC_FAILED,
  NOTE_COLLECTION,
  NOTES_UNAVAILABLE_MESSAGE,
  PRIVATE_NOT_AVAILABLE,
  PrivateNoteError,
  SPACE_WRITE_FAILED,
  canChooseNoteVisibility,
  createWithPrivateNote,
  newNoteSpace,
  parseNoteVisibility,
  deleteNoteAfterLog,
  editLog,
  nextTid,
  noteRecord,
  overlayNotes,
  repoNotesRoute,
} from "../src/lib/atproto/privateNotes.ts";
import { classifySpacesProbe, probeSpacesSupport } from "../src/lib/atproto/spaces-support.ts";
import { PUBLIC_REPO, createRecord, deleteRecord, type WriteDestination } from "../src/lib/atproto/write.ts";
import { formatSpaceUri } from "../src/lib/atproto/space-uri.ts";
import { SCHEMA_VERSION, openStore } from "../src/lib/appview/store.ts";
import type { NotesRoute } from "../src/lib/atproto/routing.ts";
import { setWhen, type WatchPrecision } from "../src/lib/watchDate.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
async function throws(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
    return null;
  } catch (err) {
    return err ?? new Error("thrown undefined");
  }
}
const src = (p: string) => fs.readFileSync(new URL(p, import.meta.url), "utf8");

// Silence the modules' own error logs (they're expected here); keep ours.
const realError = console.error;
console.error = () => {};

// --- stub fetch ---------------------------------------------------------------

type Reply = { status: number; body: unknown } | "throw";
function stubFetch(byUrl: (url: string) => Reply) {
  const calls: string[] = [];
  const f = async (url: string) => {
    calls.push(url);
    const r = byUrl(url);
    if (r === "throw") throw Object.assign(new Error("network down"), { name: "TypeError" });
    return { status: r.status, json: async () => r.body };
  };
  return { f, calls };
}
const record = (value: Record<string, unknown>): Reply => ({ status: 200, body: { uri: "at://x", value } });
const notFound: Reply = { status: 400, body: { error: "RecordNotFound", message: "Could not locate record" } };
const BSKY = "https://morel.us-east.host.bsky.network";
const LISTED = "https://pds.sims.computer";

console.log("settings record classifier");
check("200 + value = record", classifySettingsResponse(200, { value: { noteVisibility: "private" } }).kind === "record");
check("400 RecordNotFound = none", classifySettingsResponse(400, { error: "RecordNotFound" }).kind === "none");
check("400 InvalidRequest (unknown repo) = error", classifySettingsResponse(400, { error: "InvalidRequest", message: "Could not locate record" }).kind === "error");
check("500 = error", classifySettingsResponse(500, { error: "InternalServerError" }).kind === "error");
check("200 without value = error", classifySettingsResponse(200, {}).kind === "error");

console.log("mode from a record / without one");
check("no record, unlisted host: repo + public", JSON.stringify(defaultMode(false)) === JSON.stringify({ diaryLocation: "repo", noteVisibility: "public" }));
check("no record, listed host: space", defaultMode(true).diaryLocation === "space");
check("repo + public", JSON.stringify(modeFromRecord({ diaryLocation: "repo", noteVisibility: "public" }, true)) === JSON.stringify({ diaryLocation: "repo", noteVisibility: "public" }));
check("repo + private", modeFromRecord({ diaryLocation: "repo", noteVisibility: "private" }, false).noteVisibility === "private");
check("space", modeFromRecord({ diaryLocation: "space" }, false).diaryLocation === "space");
check("unknown diaryLocation reads as space", modeFromRecord({ diaryLocation: "mutuals" }, false).diaryLocation === "space");
check("unknown noteVisibility reads as private", modeFromRecord({ diaryLocation: "repo", noteVisibility: "everyone" }, false).noteVisibility === "private");
check("repo + friends (friends-only notes, src/lib/friendsNotes)", modeFromRecord({ diaryLocation: "repo", noteVisibility: "friends" }, false).noteVisibility === "friends");
check("missing diaryLocation falls back to the host list", modeFromRecord({ noteVisibility: "public" }, true).diaryLocation === "space");
check("spaces client for space / private, default otherwise",
  needsSpacesClient({ diaryLocation: "space", noteVisibility: "public" }) &&
    needsSpacesClient({ diaryLocation: "repo", noteVisibility: "private" }) &&
    !needsSpacesClient({ diaryLocation: "repo", noteVisibility: "public" }));

console.log("mode resolution matrix (currentDiaryMode, stubbed fetch)");
{
  let n = 0;
  const did = () => `did:plc:mode${n++}`;
  const run = (pds: string, reply: Reply, sessionMode?: CachedMode, now = 1_000_000_000) => {
    const s = stubFetch(() => reply);
    return currentDiaryMode({ did: did(), pdsUrl: pds, sessionMode, force: false }, { fetchImpl: s.f as never, now: () => now }).then((r) => ({ ...r, calls: s.calls }));
  };
  let r = await run(BSKY, notFound);
  check("no record, unlisted: repo/public, verified", r.mode.diaryLocation === "repo" && r.mode.noteVisibility === "public" && r.mode.verified && r.mode.source === "default", r.mode);
  check("unauthenticated getRecord of at.stim.tv.settings/self", r.calls.length === 1 && r.calls[0].includes("/xrpc/com.atproto.repo.getRecord") && r.calls[0].includes("collection=at.stim.tv.settings") && r.calls[0].includes("rkey=self"), r.calls);
  r = await run(LISTED, notFound);
  check("no record, listed host: space (host-list fallback)", r.mode.diaryLocation === "space" && r.mode.verified, r.mode);
  r = await run(BSKY, record({ diaryLocation: "repo", noteVisibility: "public" }));
  check("repo + public record", r.mode.diaryLocation === "repo" && r.mode.noteVisibility === "public" && r.mode.source === "record");
  r = await run(BSKY, record({ diaryLocation: "repo", noteVisibility: "private" }));
  check("repo + private record", r.mode.noteVisibility === "private" && r.cache?.noteVisibility === "private");
  r = await run(LISTED, record({ diaryLocation: "repo", noteVisibility: "public" }));
  check("a record beats the host list", r.mode.diaryLocation === "repo");
  r = await run(BSKY, record({ diaryLocation: "space" }));
  check("space record", r.mode.diaryLocation === "space");

  r = await run(BSKY, "throw");
  check("fetch failure, no cache, unlisted: public but UNVERIFIED", r.mode.diaryLocation === "repo" && !r.mode.verified && r.mode.source === "fallback" && !r.cache, r.mode);
  r = await run(LISTED, "throw");
  check("fetch failure, no cache, listed: space (fails closed in routing)", r.mode.diaryLocation === "space" && !r.mode.verified);
  r = await run(BSKY, { status: 503, body: { error: "Unavailable" } });
  check("5xx counts as a failed read, not as no record", r.mode.source === "fallback" && !r.mode.verified);

  const oldPrivate: CachedMode = { diaryLocation: "repo", noteVisibility: "private", source: "record", checkedAt: 1 };
  r = await run(BSKY, "throw", oldPrivate);
  check("fetch failure with a cached private mode (however old): stays private", r.mode.noteVisibility === "private" && r.mode.verified && r.mode.source === "cached" && !r.cache, r.mode);
  r = await run(BSKY, { status: 500, body: {} }, { ...oldPrivate, diaryLocation: "space" });
  check("fetch failure with a cached space mode: stays space", r.mode.diaryLocation === "space");
  r = await run(BSKY, "throw", { ...oldPrivate, noteVisibility: "public" });
  check("fetch failure with a cached public mode: public", r.mode.noteVisibility === "public" && r.mode.verified);
  r = await run(BSKY, notFound, oldPrivate);
  check("a successful read DOES replace a cached private mode", r.mode.noteVisibility === "public" && r.cache?.noteVisibility === "public");

  const fresh: CachedMode = { ...oldPrivate, checkedAt: 1_000_000_000 - 1000 };
  r = await run(BSKY, "throw", fresh);
  check("within the TTL: no fetch at all", r.calls.length === 0 && r.mode.noteVisibility === "private");
  r = await run(BSKY, notFound, { ...fresh, checkedAt: 1_000_000_000 - MODE_TTL_MS - 1 });
  check("past the TTL: read again", r.calls.length === 1);

  // Session glue: a failed read never touches the session's mode.
  const session: { did: string; pdsUrl: string; diaryMode?: CachedMode; spacesExpected?: boolean; saved: number; save: () => Promise<void> } = {
    did: did(),
    pdsUrl: BSKY,
    diaryMode: oldPrivate,
    saved: 0,
    save: async () => void session.saved++,
  };
  const down = stubFetch(() => "throw");
  const m = await refreshSessionMode(session, { force: true }, { fetchImpl: down.f as never });
  check("refreshSessionMode on failure: session keeps private, nothing saved", m.noteVisibility === "private" && session.diaryMode === oldPrivate && session.saved === 0);
  const up = stubFetch(() => record({ diaryLocation: "space" }));
  await refreshSessionMode(session, { force: true }, { fetchImpl: up.f as never });
  check("refreshSessionMode on success: diaryMode + spacesExpected written, saved", session.diaryMode?.diaryLocation === "space" && session.spacesExpected === true && session.saved === 1);
}

console.log("notes routing (repoNotesRoute)");
{
  const SPACE = "at:space/did:plc:x/at.stim.tv.diary/diary";
  const v = (noteVisibility: "public" | "private", verified = true) => ({ noteVisibility, verified });
  const spacesTok = { method: "oauth", oauthClient: "spaces", spacesCapable: true, spacesUnauthorized: false };
  const defaultTok = { method: "oauth", oauthClient: "default", spacesCapable: false };
  let n = repoNotesRoute(v("private"), defaultTok, SPACE);
  check("private: notes to the space whatever the token (a missing grant fails the write)", n?.write === "private" && n.spaceUri === SPACE);
  n = repoNotesRoute(v("public"), defaultTok, SPACE);
  check("public, default token: inline, no space read", n?.write === "inline" && n.spaceUri === null);
  n = repoNotesRoute(v("public"), spacesTok, SPACE);
  check("public, spaces token: inline, but earlier private notes still readable", n?.write === "inline" && n.spaceUri === SPACE);
  n = repoNotesRoute(v("public", false), defaultTok, SPACE);
  check("unverified, default token: note writes refused", n?.write === "unavailable" && n.message === NOTES_UNAVAILABLE_MESSAGE);
  n = repoNotesRoute(v("public", false), spacesTok, SPACE);
  check("unverified, spaces token: refuse the whole diary (null)", n === null);
  n = repoNotesRoute(v("private"), { method: "app_password" }, SPACE);
  check("private + app password: refused with a pointer to OAuth", n?.write === "unavailable" && n.spaceUri === null);

  // Per-note Private: `choice` says this session can write to the space
  // right now. (Since 2026-12-10 Private is also OFFERED without it, like
  // Friends: routing.notes.private "reauth", scripts/notes-page-check.ts.)
  check("choice: spaces token, default public", repoNotesRoute(v("public"), spacesTok, SPACE)?.choice === true);
  check("choice: spaces token, default private", repoNotesRoute(v("private"), spacesTok, SPACE)?.choice === true);
  check("no choice: default-client token (private notes never turned on with this sign-in)", !repoNotesRoute(v("public"), defaultTok, SPACE)?.choice && !repoNotesRoute(v("private"), defaultTok, SPACE)?.choice);
  check("no choice: spaces token, PDS not (yet) known capable", !canChooseNoteVisibility(v("public"), { ...spacesTok, spacesCapable: undefined }) && !canChooseNoteVisibility(v("public"), { ...spacesTok, spacesCapable: false }));
  check("no choice: spaces token without the space grant", !repoNotesRoute(v("public"), { ...spacesTok, spacesUnauthorized: true }, SPACE)?.choice);
  check("no choice: app password", !canChooseNoteVisibility(v("public"), { method: "app_password", oauthClient: "spaces", spacesCapable: true }) && !repoNotesRoute(v("private"), { method: "app_password" }, SPACE)?.choice);
  check("no choice: mode unread (unverified)", !canChooseNoteVisibility(v("public", false), spacesTok) && !repoNotesRoute(v("public", false), defaultTok, SPACE)?.choice);
  check("noteVisibility parsing: absent / public / friends / private / junk", (() => {
    const a = parseNoteVisibility(undefined), b = parseNoteVisibility("public"), c = parseNoteVisibility("private"), d = parseNoteVisibility("everyone"), f = parseNoteVisibility("friends");
    return a.ok && a.value === undefined && b.ok && b.value === "public" && c.ok && c.value === "private" && !d.ok && f.ok && f.value === "friends";
  })());
}

// --- fake PDS -------------------------------------------------------------------

type Rec = Record<string, unknown>;
interface FakeOpts {
  failSpace?: "put" | "delete" | "get" | "all";
  failRepo?: "put" | "create" | "delete";
  scopeErrorOnNote?: boolean;
}
function fakePds(opts: FakeOpts = {}) {
  const data = new Map<string, Map<string, Rec>>();
  const coll = (scope: string, c: string) => {
    const k = `${scope}|${c}`;
    if (!data.has(k)) data.set(k, new Map());
    return data.get(k)!;
  };
  const ops: string[] = [];
  const spaceFail = (op: string) => {
    if (opts.failSpace === "all" || opts.failSpace === op) {
      throw Object.assign(new Error("space down"), { status: 502, error: "UpstreamFailure" });
    }
  };
  const repoFail = (op: string) => {
    if (opts.failRepo === op) throw Object.assign(new Error("repo down"), { status: 500, error: "InternalServerError" });
  };
  let tid = 0;
  const agent = {
    did: "did:plc:owner",
    com: {
      atproto: {
        repo: {
          getRecord: async (p: { repo: string; collection: string; rkey: string }) => {
            ops.push(`repo.get ${p.collection}/${p.rkey}`);
            const v = coll("repo", p.collection).get(p.rkey);
            if (!v) throw Object.assign(new Error("not found"), { status: 400, error: "RecordNotFound" });
            return { data: { uri: `at://${p.repo}/${p.collection}/${p.rkey}`, cid: "c", value: v } };
          },
          putRecord: async (p: { repo: string; collection: string; rkey: string; record: Rec }) => {
            ops.push(`repo.put ${p.collection}/${p.rkey}`);
            repoFail("put");
            coll("repo", p.collection).set(p.rkey, p.record);
            return { data: { uri: `at://${p.repo}/${p.collection}/${p.rkey}`, cid: "c" } };
          },
          createRecord: async (p: { repo: string; collection: string; rkey?: string; record: Rec }) => {
            const rkey = p.rkey ?? `pdstid${tid++}`;
            ops.push(`repo.create ${p.collection}/${rkey}`);
            repoFail("create");
            coll("repo", p.collection).set(rkey, p.record);
            return { data: { uri: `at://${p.repo}/${p.collection}/${rkey}`, cid: "c" } };
          },
          deleteRecord: async (p: { collection: string; rkey: string }) => {
            ops.push(`repo.delete ${p.collection}/${p.rkey}`);
            repoFail("delete");
            coll("repo", p.collection).delete(p.rkey);
            return { data: {} };
          },
          listRecords: async (p: { repo: string; collection: string }) => ({
            data: { records: [...coll("repo", p.collection).entries()].map(([rkey, value]) => ({ uri: `at://${p.repo}/${p.collection}/${rkey}`, cid: "c", value })) },
          }),
          applyWrites: async () => {
            ops.push("repo.applyWrites");
            throw Object.assign(new Error("scope"), { status: 403, error: "ScopeMissing" });
          },
        },
        space: {
          getRecord: async (p: { space: string; collection: string; rkey: string }) => {
            ops.push(`space.get ${p.collection}/${p.rkey}`);
            spaceFail("get");
            const v = coll(p.space, p.collection).get(p.rkey);
            if (!v) throw Object.assign(new Error("not found"), { status: 400, error: "RecordNotFound" });
            return { data: { cid: "c", value: v } };
          },
          putRecord: async (p: { space: string; repo: string; collection: string; rkey: string; record: Rec }) => {
            ops.push(`space.put ${p.collection}/${p.rkey}`);
            spaceFail("put");
            if (opts.scopeErrorOnNote && p.collection === NOTE_COLLECTION) {
              throw Object.assign(new Error("Missing required scope"), { status: 403, error: "ScopeMissing" });
            }
            coll(p.space, p.collection).set(p.rkey, p.record);
            return { data: { uri: `${p.space}/${p.repo}/${p.collection}/${p.rkey}`, cid: "c" } };
          },
          deleteRecord: async (p: { space: string; collection: string; rkey: string }) => {
            ops.push(`space.delete ${p.collection}/${p.rkey}`);
            spaceFail("delete");
            coll(p.space, p.collection).delete(p.rkey);
            return { data: {} };
          },
        },
      },
    },
  };
  return { agent: agent as never, coll, ops };
}

const DID = "did:plc:owner";
const SPACE = formatSpaceUri({ authority: DID, type: "at.stim.tv.diary", skey: "diary" });
const PRIVATE: NotesRoute = { write: "private", spaceUri: SPACE };
const INLINE: NotesRoute = { write: "inline", spaceUri: null };
const INLINE_READABLE: NotesRoute = { write: "inline", spaceUri: SPACE };
const UNAVAILABLE: NotesRoute = { write: "unavailable", spaceUri: null, message: NOTES_UNAVAILABLE_MESSAGE };
const logValue = (extra: Rec = {}): Rec => ({ $type: LOG_COLLECTION, tmdbId: "1396", mediaType: "tv", season: 2, episode: 4, watchedAt: "2026-12-01T20:00:00Z", createdAt: "2026-12-01T21:00:00Z", ...extra });

// The route's writePublic, as far as the log goes: a log record that carries
// the note only when notes are inline.
const writeLog = (pds: ReturnType<typeof fakePds>, rkey: string | undefined, note?: string) => () =>
  createRecord(pds.agent, PUBLIC_REPO, {
    repo: DID,
    collection: LOG_COLLECTION,
    rkey,
    record: note ? logValue({ note }) : logValue(),
    validate: false,
  });

console.log("TIDs");
{
  const a = nextTid(1_765_000_000_000);
  const b = nextTid(1_765_000_000_000);
  let valid = true;
  try {
    ensureValidTid(a);
    ensureValidTid(b);
  } catch {
    valid = false;
  }
  check("nextTid is a valid TID", valid, [a, b]);
  check("monotonic within one ms", b > a && a.length === 13);
}

console.log("create with a private note: order and failure");
{
  const pds = fakePds();
  const rkey = nextTid();
  const hook: [string, string | null][] = [];
  await createWithPrivateNote({
    agent: pds.agent, did: DID, spaceUri: SPACE, rkey, text: "loved it",
    log: { tmdbId: "1396", mediaType: "tv", season: 2, episode: 4 },
    writePublic: writeLog(pds, rkey),
    onNote: (k, t) => hook.push([k, t]),
  });
  check("space note written FIRST, then the public log", pds.ops.join(",") === `space.put ${NOTE_COLLECTION}/${rkey},repo.create ${LOG_COLLECTION}/${rkey}`, pds.ops);
  const pub = pds.coll("repo", LOG_COLLECTION).get(rkey);
  const note = pds.coll(SPACE, NOTE_COLLECTION).get(rkey);
  check("public log has no note", !!pub && !("note" in pub), pub);
  check("note shares the log's rkey and points at it", note?.text === "loved it" && note.log === `at://${DID}/${LOG_COLLECTION}/${rkey}` && note.season === 2 && note.episode === 4 && typeof note.createdAt === "string" && !("updatedAt" in note), note);
  check("write-through hook told", hook.length === 1 && hook[0][0] === rkey && hook[0][1] === "loved it");
}
{
  const pds = fakePds({ failSpace: "put" });
  const rkey = nextTid();
  let publicCalled = false;
  const err = await throws(() =>
    createWithPrivateNote({
      agent: pds.agent, did: DID, spaceUri: SPACE, rkey, text: "secret",
      log: {}, writePublic: async () => { publicCalled = true; return writeLog(pds, rkey)(); },
    }),
  );
  check("space write fails: PrivateNoteError with the calm message", err instanceof PrivateNoteError && (err as Error).message === SPACE_WRITE_FAILED);
  check("space write fails: no public write happened", !publicCalled && !pds.ops.some((o) => o.startsWith("repo.")), pds.ops);
  check("space write fails: the note text is nowhere public", JSON.stringify([...pds.coll("repo", LOG_COLLECTION).values()]).indexOf("secret") < 0);
}
{
  const pds = fakePds({ failRepo: "create" });
  const rkey = nextTid();
  const err = await throws(() =>
    createWithPrivateNote({ agent: pds.agent, did: DID, spaceUri: SPACE, rkey, text: "x", log: {}, writePublic: writeLog(pds, rkey) }),
  );
  check("public write fails after the note: error reaches the caller", !!err && !(err instanceof PrivateNoteError));
  check("...and the orphan note is removed again", pds.coll(SPACE, NOTE_COLLECTION).size === 0 && pds.ops.at(-1) === `space.delete ${NOTE_COLLECTION}/${rkey}`, pds.ops);
}

console.log("edit / clear (editLog)");
{
  // A log whose note is public, edited while notes are private.
  const pds = fakePds();
  pds.coll("repo", LOG_COLLECTION).set("3k1", logValue({ note: "old public note" }));
  const r = await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: PRIVATE, rkey: "3k1", edit: { note: "new private" } });
  const writes = pds.ops.filter((o) => !o.includes(".get "));
  check("edit (public note, private mode): space put, THEN public rewrite", writes.join(",") === `space.put ${NOTE_COLLECTION}/3k1,repo.put ${LOG_COLLECTION}/3k1`, pds.ops);
  check("...the public log loses its note", !("note" in pds.coll("repo", LOG_COLLECTION).get("3k1")!));
  check("...answer: the private text", r.note === "new private" && r.notePrivate);
  // Edit again: updatedAt, createdAt kept.
  const before = pds.coll(SPACE, NOTE_COLLECTION).get("3k1")!;
  pds.ops.length = 0;
  await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: PRIVATE, rkey: "3k1", edit: { note: "edited" } });
  const after = pds.coll(SPACE, NOTE_COLLECTION).get("3k1")!;
  check("re-edit: createdAt kept, updatedAt set", after.createdAt === before.createdAt && typeof after.updatedAt === "string" && after.text === "edited");
  check("re-edit: no needless public rewrite", !pds.ops.some((o) => o.startsWith("repo.put")), pds.ops);
  // Clear.
  pds.ops.length = 0;
  const c = await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: PRIVATE, rkey: "3k1", edit: { note: "" } });
  check("clear: space note deleted, nothing public written", pds.coll(SPACE, NOTE_COLLECTION).size === 0 && pds.ops.includes(`space.delete ${NOTE_COLLECTION}/3k1`) && !pds.ops.some((o) => o.startsWith("repo.put")), pds.ops);
  check("clear: answer null", c.note === null && !c.notePrivate);
}
{
  const pds = fakePds({ failSpace: "put" });
  pds.coll("repo", LOG_COLLECTION).set("3k2", logValue({ note: "public" }));
  const err = await throws(() => editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: PRIVATE, rkey: "3k2", edit: { note: "secret" } }));
  check("edit, space write fails: error, nothing public written", err instanceof PrivateNoteError && !pds.ops.some((o) => o.startsWith("repo.put")), pds.ops);
  check("...the public record is as it was", pds.coll("repo", LOG_COLLECTION).get("3k2")?.note === "public");
}
{
  const pds = fakePds({ failSpace: "get" });
  pds.coll("repo", LOG_COLLECTION).set("3k3", logValue());
  const err = await throws(() => editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: PRIVATE, rkey: "3k3", edit: { note: "secret" } }));
  check("edit, space read fails: error, nothing written anywhere", err instanceof PrivateNoteError && !pds.ops.some((o) => o.includes(".put ")), pds.ops);
}
{
  const pds = fakePds();
  pds.coll("repo", LOG_COLLECTION).set("3k4", logValue());
  const err = await throws(() => editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: UNAVAILABLE, rkey: "3k4", edit: { note: "x" } }));
  check("mode unknown: note edit refused (503), nothing written", err instanceof PrivateNoteError && (err as PrivateNoteError).status === 503 && !pds.ops.some((o) => o.includes(".put ")));
  const ok = await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: UNAVAILABLE, rkey: "3k4", edit: { apply: (r) => { r.tags = ["a"]; } } });
  check("mode unknown: a tags-only edit still works", Array.isArray(ok.record.tags) && pds.ops.includes(`repo.put ${LOG_COLLECTION}/3k4`));
}
{
  // Notes turned back to public, session still reaches the space: a note
  // kept private stays private when edited; a log without one goes public.
  const pds = fakePds();
  pds.coll("repo", LOG_COLLECTION).set("3k5", logValue());
  pds.coll(SPACE, NOTE_COLLECTION).set("3k5", noteRecord(DID, "3k5", "kept private", logValue(), null));
  pds.coll("repo", LOG_COLLECTION).set("3k6", logValue());
  await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: INLINE_READABLE, rkey: "3k5", edit: { note: "still private" } });
  check("public mode, note already private: edit stays in the space", pds.coll(SPACE, NOTE_COLLECTION).get("3k5")?.text === "still private" && !("note" in pds.coll("repo", LOG_COLLECTION).get("3k5")!));
  await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: INLINE_READABLE, rkey: "3k6", edit: { note: "public now" } });
  check("public mode, no private note: inline in the log", pds.coll("repo", LOG_COLLECTION).get("3k6")?.note === "public now" && !pds.coll(SPACE, NOTE_COLLECTION).has("3k6"));
  const tagsOnly = await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: INLINE_READABLE, rkey: "3k5", edit: { apply: (r) => { r.tags = ["x"]; } } });
  check("tags-only edit reports the private note", tagsOnly.note === "still private" && tagsOnly.notePrivate);
}
{
  const pds = fakePds();
  pds.coll("repo", LOG_COLLECTION).set("3k7", logValue());
  await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: INLINE, rkey: "3k7", edit: { note: "hello" } });
  check("public notes, no space: note inside the public log, no space call", pds.coll("repo", LOG_COLLECTION).get("3k7")?.note === "hello" && !pds.ops.some((o) => o.startsWith("space.")));
  const spaceDiary: WriteDestination = { kind: "space", spaceUri: SPACE };
  pds.coll(SPACE, LOG_COLLECTION).set("3k8", logValue());
  await editLog({ agent: pds.agent, did: DID, diary: spaceDiary, notes: INLINE, rkey: "3k8", edit: { note: "in the space log" } });
  check("whole diary in a space: note inside the space log, as before", pds.coll(SPACE, LOG_COLLECTION).get("3k8")?.note === "in the space log" && !pds.coll(SPACE, NOTE_COLLECTION).has("3k8"));
  const missing = await throws(() => editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: PRIVATE, rkey: "nope", edit: { note: "x" } }));
  check("missing log: 404, nothing written", missing instanceof PrivateNoteError && (missing as PrivateNoteError).status === 404 && !pds.ops.some((o) => o.includes("nope") && o.includes(".put")));
}

console.log("per-note visibility: a new log (newNoteSpace)");
{
  const CHOICE_PUBLIC: NotesRoute = { write: "inline", spaceUri: SPACE, choice: true };
  const CHOICE_PRIVATE: NotesRoute = { write: "private", spaceUri: SPACE, choice: true };
  const spaceDiary: WriteDestination = { kind: "space", spaceUri: SPACE };
  check("absent = before: private default -> space", newNoteSpace(PRIVATE, PUBLIC_REPO, undefined) === SPACE);
  check("absent = before: public default -> inline (even with a readable space)", newNoteSpace(INLINE_READABLE, PUBLIC_REPO, undefined) === null && newNoteSpace(INLINE, PUBLIC_REPO, undefined) === null);
  check("private chosen against a public default -> space", newNoteSpace(CHOICE_PUBLIC, PUBLIC_REPO, "private") === SPACE);
  check("public chosen against a private default -> inline", newNoteSpace(CHOICE_PRIVATE, PUBLIC_REPO, "public") === null);
  const refused = (() => { try { newNoteSpace(INLINE, PUBLIC_REPO, "private"); return null; } catch (e) { return e; } })();
  check("private chosen, session can't write the space -> refused 409, never inline", refused instanceof PrivateNoteError && (refused as PrivateNoteError).status === 409 && (refused as Error).message === PRIVATE_NOT_AVAILABLE);
  const refused2 = (() => { try { newNoteSpace(INLINE_READABLE, PUBLIC_REPO, "private"); return null; } catch (e) { return e; } })();
  check("private chosen, readable space but no choice flag -> refused", refused2 instanceof PrivateNoteError);
  const unavailable = (() => { try { newNoteSpace(UNAVAILABLE, PUBLIC_REPO, "public"); return null; } catch (e) { return e; } })();
  check("mode unknown: refused whatever is chosen (503)", unavailable instanceof PrivateNoteError && (unavailable as PrivateNoteError).status === 503);
  check("whole diary in a space: choice ignored, note inside the space log", newNoteSpace({ write: "inline", spaceUri: null }, spaceDiary, "private") === null && newNoteSpace({ write: "inline", spaceUri: null }, spaceDiary, "public") === null);
}

console.log("per-note visibility: moving a note (editLog)");
{
  const CHOICE: NotesRoute = { write: "inline", spaceUri: SPACE, choice: true };
  const CHOICE_PRIVATE: NotesRoute = { write: "private", spaceUri: SPACE, choice: true };
  const writesOf = (pds: ReturnType<typeof fakePds>) => pds.ops.filter((o) => !o.includes(".get "));
  const publicText = (pds: ReturnType<typeof fakePds>) => JSON.stringify([...pds.coll("repo", LOG_COLLECTION).values()]);

  // public -> private
  {
    const pds = fakePds();
    pds.coll("repo", LOG_COLLECTION).set("m1", logValue({ note: "was public" }));
    const hook: [string, string | null][] = [];
    const r = await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: CHOICE, rkey: "m1", edit: { note: "was public", visibility: "private" }, onNote: (k, t) => hook.push([k, t]) });
    check("public -> private: space put FIRST, then the public log rewritten", writesOf(pds).join(",") === `space.put ${NOTE_COLLECTION}/m1,repo.put ${LOG_COLLECTION}/m1`, pds.ops);
    check("public -> private: the public log has no note", !("note" in pds.coll("repo", LOG_COLLECTION).get("m1")!));
    check("public -> private: the space holds the text under the log's rkey", pds.coll(SPACE, NOTE_COLLECTION).get("m1")?.text === "was public");
    check("public -> private: answer private, index told", r.note === "was public" && r.notePrivate && hook.length === 1 && hook[0][1] === "was public");
  }
  {
    const pds = fakePds();
    pds.coll("repo", LOG_COLLECTION).set("m1b", logValue({ note: "old" }));
    await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: CHOICE_PRIVATE, rkey: "m1b", edit: { note: "new words", visibility: "private" } });
    check("public -> private with new words (private default): same order", writesOf(pds).join(",") === `space.put ${NOTE_COLLECTION}/m1b,repo.put ${LOG_COLLECTION}/m1b` && pds.coll(SPACE, NOTE_COLLECTION).get("m1b")?.text === "new words" && !publicText(pds).includes("new words"), pds.ops);
  }
  {
    // The private write fails: fail closed.
    const pds = fakePds({ failSpace: "put" });
    pds.coll("repo", LOG_COLLECTION).set("m2", logValue({ note: "public words" }));
    const err = await throws(() => editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: CHOICE, rkey: "m2", edit: { note: "secret words", visibility: "private" } }));
    check("public -> private, space write fails: plain error (SPACE_WRITE_FAILED)", err instanceof PrivateNoteError && (err as Error).message === SPACE_WRITE_FAILED, String(err));
    check("...no public write at all", !pds.ops.some((o) => o.startsWith("repo.put") || o.startsWith("repo.create")), pds.ops);
    check("...the public record is untouched", JSON.stringify(pds.coll("repo", LOG_COLLECTION).get("m2")) === JSON.stringify(logValue({ note: "public words" })));
    check("...and the new text was made public nowhere", !publicText(pds).includes("secret words"));
  }
  {
    // The space read fails before anything: nothing written.
    const pds = fakePds({ failSpace: "get" });
    pds.coll("repo", LOG_COLLECTION).set("m2b", logValue({ note: "public words" }));
    const err = await throws(() => editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: CHOICE, rkey: "m2b", edit: { note: "secret", visibility: "private" } }));
    check("public -> private, space read fails: error, nothing written", err instanceof PrivateNoteError && !pds.ops.some((o) => o.includes(".put ") || o.includes(".delete ")) && !publicText(pds).includes("secret"), pds.ops);
  }
  {
    // The public removal fails after the space write: the space note is
    // taken back out, the log stays as it was.
    const pds = fakePds({ failRepo: "put" });
    pds.coll("repo", LOG_COLLECTION).set("m3", logValue({ note: "public words" }));
    const err = await throws(() => editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: CHOICE, rkey: "m3", edit: { note: "public words", visibility: "private" } }));
    check("public -> private, public rewrite fails: error reaches the caller", !!err);
    check("...the space note is undone (deleted), the public log as it was", !pds.coll(SPACE, NOTE_COLLECTION).has("m3") && pds.coll("repo", LOG_COLLECTION).get("m3")?.note === "public words" && pds.ops.at(-1) === `space.delete ${NOTE_COLLECTION}/m3`, pds.ops);
  }
  {
    // Private chosen where this session can't write the space: refused.
    const pds = fakePds();
    pds.coll("repo", LOG_COLLECTION).set("m4", logValue({ note: "public words" }));
    const err = await throws(() => editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: INLINE, rkey: "m4", edit: { note: "secret", visibility: "private" } }));
    check("private chosen without a writable space: 409, nothing written, nothing public", err instanceof PrivateNoteError && (err as PrivateNoteError).status === 409 && !pds.ops.some((o) => o.includes(".put ")) && !publicText(pds).includes("secret"), pds.ops);
    const err2 = await throws(() => editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: INLINE_READABLE, rkey: "m4", edit: { note: "secret", visibility: "private" } }));
    check("...also with a readable space but no choice flag", err2 instanceof PrivateNoteError && (err2 as PrivateNoteError).status === 409 && !publicText(pds).includes("secret"));
  }
  {
    // Private default, no choice flag (as today): private still goes to the space.
    const pds = fakePds();
    pds.coll("repo", LOG_COLLECTION).set("m4b", logValue());
    await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: PRIVATE, rkey: "m4b", edit: { note: "secret", visibility: "private" } });
    check("private chosen on a private-default route without the flag: the space, as before", pds.coll(SPACE, NOTE_COLLECTION).get("m4b")?.text === "secret" && !publicText(pds).includes("secret"));
  }

  // private -> public
  {
    const pds = fakePds();
    pds.coll("repo", LOG_COLLECTION).set("m5", logValue());
    pds.coll(SPACE, NOTE_COLLECTION).set("m5", noteRecord(DID, "m5", "was private", logValue(), null));
    const hook: [string, string | null][] = [];
    const r = await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: CHOICE_PRIVATE, rkey: "m5", edit: { note: "was private", visibility: "public" }, onNote: (k, t) => hook.push([k, t]) });
    check("private -> public: space note deleted, then the text on the public log", writesOf(pds).join(",") === `space.delete ${NOTE_COLLECTION}/m5,repo.put ${LOG_COLLECTION}/m5`, pds.ops);
    check("private -> public: public log carries it, space empty", pds.coll("repo", LOG_COLLECTION).get("m5")?.note === "was private" && !pds.coll(SPACE, NOTE_COLLECTION).has("m5"));
    check("private -> public: answer public, index told the private copy is gone", r.note === "was private" && !r.notePrivate && hook.length === 1 && hook[0][1] === null);
  }
  {
    // The space delete fails: nothing changes, nothing public.
    const pds = fakePds({ failSpace: "delete" });
    pds.coll("repo", LOG_COLLECTION).set("m6", logValue());
    pds.coll(SPACE, NOTE_COLLECTION).set("m6", noteRecord(DID, "m6", "still private", logValue(), null));
    const err = await throws(() => editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: CHOICE, rkey: "m6", edit: { note: "still private", visibility: "public" } }));
    check("private -> public, space delete fails: plain error", err instanceof PrivateNoteError && (err as Error).message === MOVE_TO_PUBLIC_FAILED, String(err));
    check("...no public write, note still private", !pds.ops.some((o) => o.startsWith("repo.put")) && pds.coll(SPACE, NOTE_COLLECTION).get("m6")?.text === "still private" && !("note" in pds.coll("repo", LOG_COLLECTION).get("m6")!), pds.ops);
  }
  {
    // The public write fails after the space delete: the note is put back.
    const pds = fakePds({ failRepo: "put" });
    pds.coll("repo", LOG_COLLECTION).set("m7", logValue());
    const prior = noteRecord(DID, "m7", "keep me", logValue(), null);
    pds.coll(SPACE, NOTE_COLLECTION).set("m7", prior);
    const hook: [string, string | null][] = [];
    const err = await throws(() => editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: CHOICE, rkey: "m7", edit: { note: "keep me", visibility: "public" }, onNote: (k, t) => hook.push([k, t]) }));
    check("private -> public, public write fails: error reaches the caller", !!err && !(err instanceof PrivateNoteError));
    check("...the space note is restored as it was", JSON.stringify(pds.coll(SPACE, NOTE_COLLECTION).get("m7")) === JSON.stringify(prior) && pds.ops.at(-1) === `space.put ${NOTE_COLLECTION}/m7`, pds.ops);
    check("...the public log unchanged, index told the note is back", !("note" in pds.coll("repo", LOG_COLLECTION).get("m7")!) && hook.at(-1)?.[1] === "keep me", hook);
  }

  // Empty note: nothing anywhere, whichever home held it.
  {
    const pds = fakePds();
    pds.coll("repo", LOG_COLLECTION).set("e1", logValue({ note: "public words" }));
    const r = await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: CHOICE, rkey: "e1", edit: { note: "", visibility: "private" } });
    check("empty + private, note was public: public note removed, no space note written", !("note" in pds.coll("repo", LOG_COLLECTION).get("e1")!) && !pds.coll(SPACE, NOTE_COLLECTION).has("e1") && !pds.ops.some((o) => o.startsWith("space.put")) && r.note === null, pds.ops);
    pds.coll(SPACE, NOTE_COLLECTION).set("e2", noteRecord(DID, "e2", "private words", logValue(), null));
    pds.coll("repo", LOG_COLLECTION).set("e2", logValue());
    const r2 = await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: CHOICE, rkey: "e2", edit: { note: "", visibility: "public" } });
    check("empty + public, note was private: space note deleted, nothing public written", !pds.coll(SPACE, NOTE_COLLECTION).has("e2") && !("note" in pds.coll("repo", LOG_COLLECTION).get("e2")!) && r2.note === null);
    pds.coll(SPACE, NOTE_COLLECTION).set("e3", noteRecord(DID, "e3", "private words", logValue(), null));
    pds.coll("repo", LOG_COLLECTION).set("e3", logValue());
    await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: CHOICE, rkey: "e3", edit: { note: "", visibility: "private" } });
    check("empty + private, note was private: space note deleted", !pds.coll(SPACE, NOTE_COLLECTION).has("e3") && !("note" in pds.coll("repo", LOG_COLLECTION).get("e3")!));
    pds.coll("repo", LOG_COLLECTION).set("e4", logValue({ note: "public words" }));
    await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: CHOICE, rkey: "e4", edit: { note: "", visibility: "public" } });
    check("empty + public, note was public: removed", !("note" in pds.coll("repo", LOG_COLLECTION).get("e4")!) && !pds.coll(SPACE, NOTE_COLLECTION).has("e4"));
  }

  // Absent = before (the earlier editLog checks run without it too).
  {
    const pds = fakePds();
    pds.coll("repo", LOG_COLLECTION).set("a1", logValue());
    pds.coll(SPACE, NOTE_COLLECTION).set("a1", noteRecord(DID, "a1", "kept", logValue(), null));
    await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: CHOICE, rkey: "a1", edit: { note: "kept, edited" } });
    check("absent on a choice route: a private note stays private (as before)", pds.coll(SPACE, NOTE_COLLECTION).get("a1")?.text === "kept, edited" && !("note" in pds.coll("repo", LOG_COLLECTION).get("a1")!));
    pds.coll("repo", LOG_COLLECTION).set("a2", logValue());
    await editLog({ agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes: CHOICE, rkey: "a2", edit: { note: "fresh" } });
    check("absent on a public-default choice route: inline (as before)", pds.coll("repo", LOG_COLLECTION).get("a2")?.note === "fresh" && !pds.coll(SPACE, NOTE_COLLECTION).has("a2"));
  }
  {
    // A whole diary in a space: the choice is ignored, the note stays inside the space log.
    const pds = fakePds();
    const spaceDiary: WriteDestination = { kind: "space", spaceUri: SPACE };
    pds.coll(SPACE, LOG_COLLECTION).set("w1", logValue());
    await editLog({ agent: pds.agent, did: DID, diary: spaceDiary, notes: INLINE, rkey: "w1", edit: { note: "diary words", visibility: "public" } });
    await editLog({ agent: pds.agent, did: DID, diary: spaceDiary, notes: INLINE, rkey: "w1", edit: { note: "diary words 2", visibility: "private" } });
    check("whole diary in a space: visibility ignored, note in the space log, nothing public", pds.coll(SPACE, LOG_COLLECTION).get("w1")?.note === "diary words 2" && pds.coll("repo", LOG_COLLECTION).size === 0 && !pds.coll(SPACE, NOTE_COLLECTION).has("w1"));
  }
}

console.log("private notes with coarse and absent dates");
{
  // The route's writePublic for a dated / coarse / undated log: the date
  // fields as createWatch writes them (setWhen), never a note.
  const datedLog = (pds: ReturnType<typeof fakePds>, rkey: string, watchedAt?: string, precision?: WatchPrecision) => () => {
    const record: Rec = { $type: LOG_COLLECTION, tmdbId: "1396", mediaType: "tv", season: 2, episode: 4, createdAt: "2026-12-06T21:00:00Z" };
    if (watchedAt) setWhen(record, watchedAt, precision);
    return createRecord(pds.agent, PUBLIC_REPO, { repo: DID, collection: LOG_COLLECTION, rkey, record, validate: false });
  };
  const cases: [string, string | undefined, WatchPrecision | undefined][] = [
    ["year", "2019-01-01T08:00:00.000Z", "year"],
    ["month", "2021-03-01T08:00:00.000Z", "month"],
    ["day", "2026-12-05T08:00:00.000Z", "day"],
    ["no date", undefined, undefined],
  ];
  for (const [label, watchedAt, precision] of cases) {
    const pds = fakePds();
    const rkey = nextTid();
    await createWithPrivateNote({
      agent: pds.agent, did: DID, spaceUri: SPACE, rkey, text: `secret ${label}`,
      log: { tmdbId: "1396", mediaType: "tv", season: 2, episode: 4 },
      writePublic: datedLog(pds, rkey, watchedAt, precision),
    });
    const pub = pds.coll("repo", LOG_COLLECTION).get(rkey)!;
    const note = pds.coll(SPACE, NOTE_COLLECTION).get(rkey)!;
    check(`create (${label}): space note FIRST, then the public log`, pds.ops.join(",") === `space.put ${NOTE_COLLECTION}/${rkey},repo.create ${LOG_COLLECTION}/${rkey}`, pds.ops);
    check(
      `create (${label}): public log has the date as given and no note`,
      !("note" in pub) &&
        pub.watchedAt === watchedAt &&
        pub.watchedAtPrecision === precision &&
        (watchedAt !== undefined || (!("watchedAt" in pub) && !("watchedAtPrecision" in pub))) &&
        !JSON.stringify(pub).includes("secret"),
      pub,
    );
    check(
      `create (${label}): note carries the work and the log uri, no dates`,
      note.text === `secret ${label}` && note.tmdbId === "1396" && note.mediaType === "tv" && note.season === 2 && note.episode === 4 &&
        note.log === `at://${DID}/${LOG_COLLECTION}/${rkey}` && !("watchedAt" in note) && !("watchedAtPrecision" in note),
      note,
    );
  }
  {
    const pds = fakePds({ failSpace: "put" });
    const rkey = nextTid();
    const err = await throws(() =>
      createWithPrivateNote({ agent: pds.agent, did: DID, spaceUri: SPACE, rkey, text: "secret", log: {}, writePublic: datedLog(pds, rkey, "2019-01-01T08:00:00.000Z", "year") }),
    );
    check("create (year), space write fails: nothing public at all", err instanceof PrivateNoteError && !pds.ops.some((o) => o.startsWith("repo.")) && pds.coll("repo", LOG_COLLECTION).size === 0, pds.ops);
  }

  // Editing the date of a log whose note is private: the note stays where it
  // is, untouched; the public log changes only its date and never gains a note.
  for (const notes of [PRIVATE, INLINE_READABLE] as const) {
    const label = notes === PRIVATE ? "private mode" : "public mode, note kept private";
    const pds = fakePds();
    pds.coll("repo", LOG_COLLECTION).set("3e1", logValue());
    const original = noteRecord(DID, "3e1", "private words", logValue(), null);
    pds.coll(SPACE, NOTE_COLLECTION).set("3e1", original);
    const frozen = JSON.stringify(original);
    const steps: [string, string | null, WatchPrecision | null, Rec][] = [
      ["to a month", "2021-03-01T08:00:00.000Z", "month", { watchedAt: "2021-03-01T08:00:00.000Z", watchedAtPrecision: "month" }],
      ["to a year", "2019-01-01T08:00:00.000Z", "year", { watchedAt: "2019-01-01T08:00:00.000Z", watchedAtPrecision: "year" }],
      ["to exact (precision dropped)", "2019-06-01T19:30:00.000Z", null, { watchedAt: "2019-06-01T19:30:00.000Z" }],
      ["to a day", "2019-06-01T07:00:00.000Z", "day", { watchedAt: "2019-06-01T07:00:00.000Z", watchedAtPrecision: "day" }],
      ["to undated (both dropped)", null, null, {}],
    ];
    for (const [step, watchedAt, precision, want] of steps) {
      pds.ops.length = 0;
      const r = await editLog({
        agent: pds.agent, did: DID, diary: PUBLIC_REPO, notes, rkey: "3e1",
        edit: { apply: (rec) => setWhen(rec, watchedAt, precision) },
      });
      const pub = pds.coll("repo", LOG_COLLECTION).get("3e1")!;
      check(
        `${label}: date ${step}: public log has exactly the new date, no note`,
        pub.watchedAt === want.watchedAt && pub.watchedAtPrecision === want.watchedAtPrecision &&
          ("watchedAt" in pub) === ("watchedAt" in want) && ("watchedAtPrecision" in pub) === ("watchedAtPrecision" in want) &&
          !("note" in pub) && !JSON.stringify(pub).includes("private words"),
        pub,
      );
      check(
        `${label}: date ${step}: private note untouched, no space write`,
        JSON.stringify(pds.coll(SPACE, NOTE_COLLECTION).get("3e1")) === frozen &&
          !pds.ops.some((o) => o.startsWith("space.put") || o.startsWith("space.delete")),
        pds.ops,
      );
      check(`${label}: date ${step}: answer reports the private note`, r.note === "private words" && r.notePrivate);
    }
  }
}

console.log("delete");
{
  const pds = fakePds();
  pds.coll("repo", LOG_COLLECTION).set("3d1", logValue());
  pds.coll(SPACE, NOTE_COLLECTION).set("3d1", { text: "bye", createdAt: "x" });
  // The route: public log first, then its note.
  await deleteRecord(pds.agent, PUBLIC_REPO, { repo: DID, collection: LOG_COLLECTION, rkey: "3d1" });
  await deleteNoteAfterLog({ agent: pds.agent, did: DID, notes: PRIVATE, diary: PUBLIC_REPO, rkey: "3d1" });
  check("delete: public log, then the note", pds.ops.join(",") === `repo.delete ${LOG_COLLECTION}/3d1,space.delete ${NOTE_COLLECTION}/3d1` && pds.coll(SPACE, NOTE_COLLECTION).size === 0, pds.ops);
  const down = fakePds({ failSpace: "delete" });
  const err = await throws(() => deleteNoteAfterLog({ agent: down.agent, did: DID, notes: PRIVATE, diary: PUBLIC_REPO, rkey: "3d2" }));
  check("note delete failing is best effort (no throw)", err === null);
  const none = fakePds();
  await deleteNoteAfterLog({ agent: none.agent, did: DID, notes: INLINE, diary: PUBLIC_REPO, rkey: "3d3" });
  check("no readable space: no space call", none.ops.length === 0);
}

console.log("overlay by rkey");
{
  const logs = [
    { rkey: "a", note: "public a" },
    { rkey: "b" },
    { rkey: "c", note: "public c" },
  ];
  const frozen = JSON.stringify(logs);
  const out = overlayNotes(logs, new Map([["b", "private b"], ["c", "private c"], ["orphan", "never shown"]]));
  check("private note shown on its log, marked", out[1].note === "private b" && out[1].notePrivate === true);
  check("private beats public on the same rkey", out[2].note === "private c" && out[2].notePrivate === true);
  check("log without a private note unchanged", out[0].note === "public a" && !out[0].notePrivate);
  check("orphan notes never appear", out.length === 3 && !JSON.stringify(out).includes("never shown"));
  check("input not mutated", JSON.stringify(logs) === frozen);
}

console.log("appview store: private_notes apart from watches.note");
{
  const s = openStore(":memory:");
  check("schema at least v4 (v4 added private_notes; v5 the network index)", SCHEMA_VERSION >= 4 && s.schemaVersion() === SCHEMA_VERSION);
  s.upsertAccount({ did: DID, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  s.applyUpsert(DID, LOG_COLLECTION, "3s1", "c1", "repo", logValue());
  check("not synced yet", s.privateNoteSyncedAt(DID, SPACE) === null);
  s.replacePrivateNotes(DID, SPACE, new Map([["3s1", "p1"], ["3s2", "p2"]]), new Set(), 1000);
  check("full read stored + sync time", s.privateNotes(DID).get("3s1") === "p1" && s.privateNoteSyncedAt(DID, SPACE) === 1000);
  check("sync time is per space", s.privateNoteSyncedAt(DID, "at:space/other/at.stim.tv.diary/diary") === null);
  s.setPrivateNote(DID, "3s3", "p3", 1100);
  s.replacePrivateNotes(DID, SPACE, new Map([["3s1", "p1b"]]), new Set(["3s3"]), 1200);
  const m = s.privateNotes(DID);
  check("re-read: replaced, deletions applied, live write kept", m.get("3s1") === "p1b" && !m.has("3s2") && m.get("3s3") === "p3");
  s.setPrivateNote(DID, "3s3", null, 1300);
  check("write-through delete", !s.privateNotes(DID).has("3s3"));
  const counts = s.derivedCounts(DID);
  check("watches.note untouched by private notes", counts.notes === 0 && counts.watches === 1);
  check("another account sees none", s.privateNotes("did:plc:someone").size === 0);
  s.close();
}

console.log("unauthenticated spaces check (classifier)");
{
  check("beta server: InvalidRequest space-ref = supported",
    classifySpacesProbe(400, { error: "InvalidRequest", message: 'Invalid com.atproto.space.getSpace params: Invalid space-ref (got "x")' }) === "supported");
  check("no such method: No service configured = unsupported",
    classifySpacesProbe(400, { error: "InvalidRequest", message: "No service configured for com.atproto.space.getSpace" }) === "unsupported");
  check("auth-gated before routing: 401 AuthMissing = unknown",
    classifySpacesProbe(401, { error: "AuthMissing", message: "Authentication Required" }) === "unknown");
  check("404 / MethodNotImplemented = unsupported", classifySpacesProbe(404, null) === "unsupported" && classifySpacesProbe(400, { error: "MethodNotImplemented" }) === "unsupported");
  check("other 400 = unknown", classifySpacesProbe(400, { error: "InvalidRequest", message: "something else" }) === "unknown");
  check("5xx = unknown", classifySpacesProbe(502, {}) === "unknown");
  const net = stubFetch(() => "throw");
  check("network error = unknown", (await probeSpacesSupport(BSKY, net.f as never)) === "unknown");
  const ok = stubFetch(() => ({ status: 400, body: { error: "InvalidRequest", message: 'Invalid com.atproto.space.getSpace params: Invalid space-ref (got "x")' } }));
  check("probe URL: getSpace?space=x, no auth", (await probeSpacesSupport(BSKY, ok.f as never)) === "supported" && ok.calls[0] === `${BSKY}/xrpc/com.atproto.space.getSpace?space=x`, ok.calls);
}

console.log("lexicons, scope, names");
{
  const lex = (n: string) => JSON.parse(src(`../lexicons/${n}.json`));
  const note = lex("at.stim.tv.note");
  const settings = lex("at.stim.tv.settings");
  const perms = lex("at.stim.tv.permissions");
  const diary = lex("at.stim.tv.diary");
  check("note lexicon: key any, text capped 3000 graphemes", note.id === NOTE_COLLECTION && note.defs.main.key === "any" && note.defs.main.record.properties.text.maxGraphemes === 3000 && note.defs.main.record.properties.text.maxLength === 30000);
  check("settings lexicon: literal:self", settings.id === "at.stim.tv.settings" && settings.defs.main.key === "literal:self");
  const diaryPerm = perms.defs.main.permissions.find((p: { spaceType: string }) => p.spaceType === "at.stim.tv.diary");
  check("permission set: diary grant names at.stim.tv.note", diaryPerm.collection.includes(NOTE_COLLECTION) && diaryPerm.collection.includes(LOG_COLLECTION));
  check("diary space type: collections log + note, no mood", diary.defs.main.collections.includes(NOTE_COLLECTION) && !/mood/i.test(diary.defs.main.description));
  // The full scope checks are in scripts/oauth-scope-check.ts.
  const scope = SPACES_OAUTH_SCOPE;
  for (const g of ["include:at.stim.tv.permissions", "repo:at.stim.tv.log", "repo:at.stim.tv.settings", "repo:at.stim.tv.list", "repo:at.stim.tv.listItem"]) {
    check(`spaces scope carries ${g}`, scope.split(" ").includes(g), scope);
  }
  check("LOG_COLLECTION = records.ts WATCH_COLLECTION", src("../src/lib/atproto/records.ts").includes(`WATCH_COLLECTION = "${LOG_COLLECTION}"`));
  const log = lex("at.stim.tv.log").defs.main.record;
  check(
    "log lexicon: subject/watchedAt/watchedAtPrecision optional, open mediaType + precision, note 3000/30000",
    log.required.join() === "tmdbId,mediaType,createdAt" &&
      log.properties.mediaType.knownValues?.join() === "movie,tv" && !log.properties.mediaType.enum &&
      log.properties.watchedAtPrecision.knownValues?.join() === "year,month,day" &&
      log.properties.note.maxGraphemes === 3000 && log.properties.note.maxLength === 30000,
    log.required,
  );
  // The log route: with a private note, createWatch gets no note (the space
  // got it first, under the same rkey) and neither does the index.
  const post = src("../src/app/api/log/route.ts");
  check(
    "POST /api/log: private note never handed to createWatch or the index",
    (post.match(/note: privateSpace \? undefined : note/g) ?? []).length === 2 && /createWithPrivateNote\(/.test(post) && /writePublic\(rkey\)/.test(post),
  );
  check("POST /api/log: the note's home comes from newNoteSpace (owner's choice or default)", /newNoteSpace\(routing\.notes, routing\.diary, visibility\.value\)/.test(post) && /parseNoteVisibility\(body\.noteVisibility\)/.test(post));
  const noteRoute = src("../src/app/api/log/note/route.ts");
  check(
    "GET /api/log/note: choice only for a public-repo diary with routing.notes.choice; false when routing fails",
    /choice: repo && notes\.choice === true/.test(noteRoute) && /const repo = routing\.diary\.kind === "publicRepo"/.test(noteRoute) && /choice: false, default: "public", friends: "unavailable"/.test(noteRoute),
  );
  check("PUT /api/log/note and /api/log/watch pass the choice to editLog", /edit: \{ note, visibility: visibility\.value \}/.test(noteRoute) && /note,\s+visibility,\s+apply:/.test(src("../src/app/api/log/watch/route.ts")));
  // An editor may start the "grant" upgrade (for=grant: just the spaces
  // client's token, back to the same page), only when Friends or Private is
  // chosen without it. Never the Settings private-notes upgrade (for=private,
  // which also changes the default).
  check("editors start only the grant sign-in (for=grant) for Friends and Private, never the private-notes upgrade", !/auth\/upgrade/.test(src("../src/components/LogDialog.tsx")) && !/auth\/upgrade/.test(src("../src/components/DiaryNotes.tsx")) && /\["for", "grant"\]/.test(src("../src/components/NoteVisibility.tsx")) && (src("../src/components/NoteVisibility.tsx").match(/form\.action = "\/api\/auth\/upgrade"/g) ?? []).length === 1);
  const nv = src("../src/components/NoteVisibility.tsx");
  check("editors show the control only when the server offered the choice", /return options\.length > 1 && options\.includes\(choice\.default\) \? choice\.default : null;/.test(nv) && /\{(noteText && )?shownVisibility && (!visAbove && )?\(/.test(src("../src/components/LogDialog.tsx")) && /\{noteText && shownVisibility &&\s*\(visPlacement === "menu"/.test(src("../src/components/LogDialog.tsx")) && /\{visibility && \(/.test(src("../src/components/DiaryNotes.tsx")));
  check("catch-up and import write no notes", !/\bnote\b/.test(src("../src/app/api/log/catch-up/route.ts")) && !/\bnote\b/.test(src("../src/lib/import/importer.ts")));
}

console.error = realError;
if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall private-notes checks passed");
