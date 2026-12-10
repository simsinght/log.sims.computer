/**
 * Where an account keeps its diary and its notes: the "diary mode".
 *
 *   diaryLocation  "repo"   logs in the public repo (the default everywhere)
 *                  "space"  the whole diary in the account's diary space
 *                           (accounts on pds.sims.computer, via the host list)
 *   noteVisibility "public"  note text inside the public log
 *                  "friends" note text in an at.stim.tv.note record in the
 *                            friends space (members: the account's tvlog
 *                            mutuals; src/lib/friendsNotes), same rkey
 *                  "private" note text in an at.stim.tv.note record in the
 *                            diary space, same rkey as the log; the log has
 *                            no `note` (only meaningful with diaryLocation
 *                            "repo"; a space diary's notes are in the space
 *                            already)
 *
 * The mode is the account's own public record at.stim.tv.settings/self, read
 * WITHOUT auth from its PDS (the login route needs it before there is a
 * token). No record => the host list decides (./spaces-hosts: a listed host
 * keeps the whole diary in a space, everything else is all-public).
 *
 * Fail closed: a read that fails (network, 5xx, anything but a clean "record
 * not found") never turns a private mode public. It falls back to the last
 * mode read successfully (session cookie or this process), and with none of
 * those to the host list, marked unverified; routing then refuses note writes
 * for an unverified repo account (see routing.ts) instead of guessing public.
 *
 * Standalone-loadable (relative .ts imports, injectable fetch) so
 * scripts/private-notes-check.ts can drive it.
 */
import { isSpacesPdsUrl } from "./spaces-hosts.ts";
import { resolveIdentity } from "./identity.ts";
import { guardedFetch } from "../net/safeFetch.ts";

export const SETTINGS_COLLECTION = "at.stim.tv.settings";
export const SETTINGS_RKEY = "self";

export type DiaryLocation = "repo" | "space";
export type NoteVisibility = "public" | "friends" | "private";

export interface DiaryMode {
  diaryLocation: DiaryLocation;
  noteVisibility: NoteVisibility;
}

// A mode that came from a successful read (a record, or a clean "no record"),
// as cached in the session cookie and per process.
export interface CachedMode extends DiaryMode {
  source: "record" | "default";
  checkedAt: number;
}

export interface ResolvedMode extends DiaryMode {
  // "record"/"default": read just now (or within the TTL). "cached": the read
  // failed and the last good answer is used. "fallback": the read failed and
  // there was no good answer to fall back on; the host list was used.
  source: "record" | "default" | "cached" | "fallback";
  // False only for "fallback": nobody has seen this account's settings.
  verified: boolean;
}

export type SettingsRead =
  | { kind: "record"; value: Record<string, unknown> }
  | { kind: "none" }
  | { kind: "error"; detail: string };

// How long a good answer is trusted before the record is read again.
export const MODE_TTL_MS = 5 * 60 * 1000;
const READ_TIMEOUT_MS = 5000;

/**
 * The mode with no settings record: a host-listed account keeps its whole
 * diary in a space (notes in there with it), everyone else is all-public.
 */
export function defaultMode(hostListed: boolean): DiaryMode {
  return hostListed
    ? { diaryLocation: "space", noteVisibility: "private" }
    : { diaryLocation: "repo", noteVisibility: "public" };
}

/**
 * The mode a settings record says. Both fields are open sets: a value this
 * build doesn't know reads as the more private choice ("space", "private"),
 * so a newer setting can never make an older build publish something. A
 * missing diaryLocation falls back to the host list; a missing
 * noteVisibility is public for a repo diary.
 */
export function modeFromRecord(
  value: Record<string, unknown>,
  hostListed: boolean,
): DiaryMode {
  const loc = value.diaryLocation;
  const diaryLocation: DiaryLocation =
    loc === "repo" || loc === "space"
      ? loc
      : loc === undefined
        ? defaultMode(hostListed).diaryLocation
        : "space";
  const vis = value.noteVisibility;
  const noteVisibility: NoteVisibility =
    vis === "public" || vis === "friends" || vis === "private"
      ? vis
      : vis === undefined
        ? diaryLocation === "space"
          ? "private"
          : "public"
        : "private";
  return { diaryLocation, noteVisibility };
}

/**
 * Classifies a com.atproto.repo.getRecord response. Only a 200 with a value
 * is a record and only a 400 RecordNotFound is "none"; everything else
 * (including a missing repo, rate limits, 5xx) is an error.
 */
export function classifySettingsResponse(
  status: number,
  body: unknown,
): SettingsRead {
  const b = (body ?? {}) as { value?: unknown; error?: unknown };
  if (status === 200) {
    if (b.value && typeof b.value === "object" && !Array.isArray(b.value)) {
      return { kind: "record", value: b.value as Record<string, unknown> };
    }
    return { kind: "error", detail: "200 without a record value" };
  }
  if (status === 400 && b.error === "RecordNotFound") return { kind: "none" };
  return {
    kind: "error",
    detail: `${status}${typeof b.error === "string" ? ` ${b.error}` : ""}`,
  };
}

type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal; cache?: "no-store"; headers?: Record<string, string> },
) => Promise<{ status: number; json(): Promise<unknown> }>;

/** Reads at.stim.tv.settings/self from the account's PDS, unauthenticated. */
export async function readSettingsRecord(
  pdsUrl: string,
  did: string,
  fetchImpl: FetchLike = guardedFetch as unknown as FetchLike,
  timeoutMs = READ_TIMEOUT_MS,
): Promise<SettingsRead> {
  try {
    const url = new URL("/xrpc/com.atproto.repo.getRecord", pdsUrl);
    url.searchParams.set("repo", did);
    url.searchParams.set("collection", SETTINGS_COLLECTION);
    url.searchParams.set("rkey", SETTINGS_RKEY);
    const res = await fetchImpl(url.toString(), {
      signal: AbortSignal.timeout(timeoutMs),
      // Never a cached answer (Next de-duplicates fetches in a render).
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    const body = await res.json().catch(() => null);
    return classifySettingsResponse(res.status, body);
  } catch (err) {
    const e = err as { name?: string; code?: string };
    return { kind: "error", detail: e?.name ?? e?.code ?? "fetch failed" };
  }
}

/**
 * The mode after one read attempt. Pure: `cached` is the last good answer
 * (session or process), `now` the clock. Returns the mode to use and, after
 * a successful read, the new good answer to cache.
 */
export function resolveFromRead(
  read: SettingsRead,
  hostListed: boolean,
  cached: CachedMode | undefined,
  now: number,
): { mode: ResolvedMode; cache?: CachedMode } {
  if (read.kind === "record" || read.kind === "none") {
    const m =
      read.kind === "record"
        ? modeFromRecord(read.value, hostListed)
        : defaultMode(hostListed);
    const source = read.kind === "record" ? "record" : "default";
    return {
      mode: { ...m, source, verified: true },
      cache: { ...m, source, checkedAt: now },
    };
  }
  // The read failed. Never turn a known mode public over that: keep the last
  // good answer as it was, however old.
  if (cached) {
    return {
      mode: {
        diaryLocation: cached.diaryLocation,
        noteVisibility: cached.noteVisibility,
        source: "cached",
        verified: true,
      },
    };
  }
  return { mode: { ...defaultMode(hostListed), source: "fallback", verified: false } };
}

/** The fresher of two cached answers (either may be absent). */
export function fresher(
  a: CachedMode | undefined,
  b: CachedMode | undefined,
): CachedMode | undefined {
  if (!a) return b;
  if (!b) return a;
  return b.checkedAt > a.checkedAt ? b : a;
}

/** Whether this mode's token must carry space grants (the spaces client). */
export function needsSpacesClient(mode: DiaryMode): boolean {
  return mode.diaryLocation === "space" || mode.noteVisibility !== "public";
}

// --- per-process cache --------------------------------------------------------

const g = globalThis as unknown as { __tvlogDiaryModes?: Map<string, CachedMode> };
const processCache = (g.__tvlogDiaryModes ??= new Map<string, CachedMode>());

export function cachedModeFor(did: string): CachedMode | undefined {
  return processCache.get(did);
}

/** Records a good answer (after a read, or after the app wrote the record). */
export function rememberMode(did: string, mode: CachedMode): void {
  const prev = processCache.get(did);
  if (!prev || mode.checkedAt >= prev.checkedAt) processCache.set(did, mode);
}

export interface ModeDeps {
  fetchImpl?: FetchLike;
  now?: () => number;
  // Resolves the PDS when the caller doesn't know it.
  resolvePds?: (did: string) => Promise<string>;
}

/**
 * The account's current mode: the fresher of the session's and this
 * process's cached answer while it is under MODE_TTL_MS old, else one
 * unauthenticated read (resolveFromRead). Never throws.
 *
 * `force` reads even within the TTL (sign-in, and Settings).
 * Returns the new good answer to store in the session cookie, if any.
 */
export async function currentDiaryMode(
  opts: {
    did: string;
    pdsUrl?: string | null;
    sessionMode?: CachedMode;
    force?: boolean;
  },
  deps: ModeDeps = {},
): Promise<{ mode: ResolvedMode; cache?: CachedMode }> {
  const now = (deps.now ?? Date.now)();
  const cached = fresher(opts.sessionMode, processCache.get(opts.did));
  if (!opts.force && cached && now - cached.checkedAt < MODE_TTL_MS) {
    return {
      mode: {
        diaryLocation: cached.diaryLocation,
        noteVisibility: cached.noteVisibility,
        source: cached.source,
        verified: true,
      },
      // Hand the process's answer to a cookie that lacks it.
      cache: cached === opts.sessionMode ? undefined : cached,
    };
  }
  let pdsUrl = opts.pdsUrl ?? null;
  if (!pdsUrl && deps.resolvePds) {
    try {
      pdsUrl = await deps.resolvePds(opts.did);
    } catch {
      pdsUrl = null;
    }
  }
  const hostListed = isSpacesPdsUrl(pdsUrl);
  const read: SettingsRead = pdsUrl
    ? await readSettingsRecord(pdsUrl, opts.did, deps.fetchImpl)
    : { kind: "error", detail: "no PDS" };
  if (read.kind === "error") {
    console.error("[diaryMode] settings read failed", { detail: read.detail });
  }
  const out = resolveFromRead(read, hostListed, cached, now);
  if (out.cache) rememberMode(opts.did, out.cache);
  return out;
}

// --- session glue ------------------------------------------------------------

// The slice of the app session this module reads and writes (structural, so
// this file needs no import of the Next-only session module).
export interface ModeSession {
  did?: string;
  pdsUrl?: string;
  diaryMode?: CachedMode;
  spacesExpected?: boolean;
  save?: () => Promise<void>;
}

/**
 * The signed-in account's current mode (currentDiaryMode), with a new good
 * answer written back to the session: `diaryMode`, and `spacesExpected`
 * derived from it. Saves the cookie when the context allows (route
 * handlers); a server component just re-uses the process cache next time.
 */
export async function refreshSessionMode(
  session: ModeSession,
  opts: { force?: boolean } = {},
  deps: ModeDeps = {},
): Promise<ResolvedMode> {
  const did = session.did;
  if (!did) throw new Error("refreshSessionMode without a DID");
  const { mode, cache } = await currentDiaryMode(
    { did, pdsUrl: session.pdsUrl, sessionMode: session.diaryMode, force: opts.force },
    { resolvePds: async (d) => (await resolveIdentity(d)).pdsUrl, ...deps },
  );
  if (cache) {
    session.diaryMode = cache;
    session.spacesExpected = cache.diaryLocation === "space";
    try {
      await session.save?.();
    } catch {
      // read-only cookie context (server component); harmless
    }
  }
  return mode;
}
