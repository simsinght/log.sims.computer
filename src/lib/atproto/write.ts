/**
 * The single write interface for tvlog records. Every create/put/delete/batch
 * write to a repo goes through here with a WriteDestination, so a record type
 * (e.g. at.stim.tv.log) can be written to the user's public repo
 * (com.atproto.repo.*) or into a permissioned space (com.atproto.space.*)
 * without the call site knowing which.
 *
 * Private is a location, not a schema: the same record shapes go either way.
 * Self-ops (writing/reading your OWN repo, in a space or not) use the user's
 * normal Bearer session — no DPoP/credential dance. Cross-member reads need the
 * credential flow, which is a later slice and deliberately not built here.
 *
 * All space URI handling lives in ./space-uri — this module never string-munges
 * a space URI itself.
 */
import type { Agent } from "@atproto/api";
// Relative path + .ts extension (not the @/ alias) so the importer's CLI, run
// by Node's native TS strip-types, can resolve this module too.
import {
  normalizeSpaceUri,
  parseSpaceUri,
  formatSpaceRecordUri,
} from "./space-uri.ts";
import { notifyWrite, rkeyFromUri } from "./writeObserver.ts";
import { POINTS, observeRateLimited, observeWrite, rateLimitResetAt } from "./writeBudget.ts";
import { count, hostClass } from "../metrics/counters.ts";

export type WriteDestination =
  | { kind: "publicRepo" }
  | { kind: "space"; spaceUri: string };

export const PUBLIC_REPO: WriteDestination = { kind: "publicRepo" };

// Common result across destinations. Deliberately omits commit/rev: space
// writes return none (the app trusts its own host; sync machinery is out of
// scope for v1), so the seam does not promise it for the public repo either.
export interface WriteResult {
  uri: string;
  cid: string;
  validationStatus?: string;
}

export interface WriteParams {
  repo: string;
  collection: string;
  record: Record<string, unknown>;
  rkey?: string;
  validate?: boolean;
  // putRecord, public repo only: compare-and-swap on the record's current
  // CID (null: it must not exist yet). A mismatch fails with InvalidSwap.
  swapRecord?: string | null;
}

export interface BatchCreate {
  collection: string;
  value: Record<string, unknown>;
  rkey?: string;
}

export async function createRecord(
  agent: Agent,
  dest: WriteDestination,
  params: WriteParams,
): Promise<WriteResult> {
  const res = await budgeted(agent, params.repo, POINTS.create, () =>
    dest.kind === "space"
      ? agent.com.atproto.space.createRecord({
          space: normalizeSpaceUri(dest.spaceUri),
          repo: params.repo,
          collection: params.collection,
          rkey: params.rkey,
          record: params.record,
          validate: params.validate,
        })
      : agent.com.atproto.repo.createRecord({
          repo: params.repo,
          collection: params.collection,
          rkey: params.rkey,
          record: params.record,
          validate: params.validate,
        }),
  );
  return observed(dest, params, reshape(res.data));
}

export async function putRecord(
  agent: Agent,
  dest: WriteDestination,
  params: WriteParams & { rkey: string },
): Promise<WriteResult> {
  // Counted as an update (2 points); a put that creates costs 3, so the
  // local count errs low by 1 there and the next response corrects it.
  const res = await budgeted(agent, params.repo, POINTS.update, () =>
    dest.kind === "space"
      ? agent.com.atproto.space.putRecord({
          space: normalizeSpaceUri(dest.spaceUri),
          repo: params.repo,
          collection: params.collection,
          rkey: params.rkey,
          record: params.record,
          validate: params.validate,
        })
      : agent.com.atproto.repo.putRecord({
          repo: params.repo,
          collection: params.collection,
          rkey: params.rkey,
          record: params.record,
          validate: params.validate,
          ...(params.swapRecord !== undefined ? { swapRecord: params.swapRecord } : {}),
        }),
  );
  return observed(dest, params, reshape(res.data));
}

export async function deleteRecord(
  agent: Agent,
  dest: WriteDestination,
  params: { repo: string; collection: string; rkey: string },
): Promise<void> {
  await budgeted(agent, params.repo, POINTS.delete, () =>
    dest.kind === "space"
      ? agent.com.atproto.space.deleteRecord({
          space: normalizeSpaceUri(dest.spaceUri),
          repo: params.repo,
          collection: params.collection,
          rkey: params.rkey,
        })
      : agent.com.atproto.repo.deleteRecord({
          repo: params.repo,
          collection: params.collection,
          rkey: params.rkey,
        }),
  );
  notifyWrite({ op: "delete", did: params.repo, dest, ...pick(params) });
}

export async function applyWritesCreate(
  agent: Agent,
  dest: WriteDestination,
  params: { repo: string; creates: BatchCreate[]; validate?: boolean },
): Promise<void> {
  // A batch costs the sum of its writes (batching saves requests, not points).
  const points = params.creates.length * POINTS.create;
  if (dest.kind === "space") {
    const res = await budgeted(agent, params.repo, points, () =>
      agent.com.atproto.space.applyWrites({
        space: normalizeSpaceUri(dest.spaceUri),
        repo: params.repo,
        validate: params.validate,
        writes: params.creates.map((c) => ({
          $type: "com.atproto.space.applyWrites#create",
          collection: c.collection,
          rkey: c.rkey,
          value: c.value,
        })) as never,
      }),
    );
    observedBatch(dest, params, res.data.results);
    return;
  }
  const res = await budgeted(agent, params.repo, points, () =>
    agent.com.atproto.repo.applyWrites({
      repo: params.repo,
      validate: params.validate,
      writes: params.creates.map((c) => ({
        $type: "com.atproto.repo.applyWrites#create",
        collection: c.collection,
        rkey: c.rkey,
        value: c.value,
      })) as never,
    }),
  );
  observedBatch(dest, params, res.data.results);
}

// A mixed batch (creates + deletes) committed in ONE applyWrites call. On the
// public repo that is a single atomic commit, so a create and the delete it
// pairs with land together or not at all.
export type BatchWrite =
  | { op: "create" | "update"; collection: string; rkey: string; value: Record<string, unknown> }
  | { op: "delete"; collection: string; rkey: string };

export async function applyWrites(
  agent: Agent,
  dest: WriteDestination,
  params: { repo: string; writes: BatchWrite[]; validate?: boolean },
): Promise<void> {
  const ns = dest.kind === "space" ? "com.atproto.space" : "com.atproto.repo";
  const writes = params.writes.map((w) =>
    w.op === "delete"
      ? { $type: `${ns}.applyWrites#delete`, collection: w.collection, rkey: w.rkey }
      : { $type: `${ns}.applyWrites#${w.op}`, collection: w.collection, rkey: w.rkey, value: w.value },
  ) as never;
  const points = params.writes.reduce((n, w) => n + POINTS[w.op], 0);
  const res = await budgeted(agent, params.repo, points, async () =>
    dest.kind === "space"
      ? await agent.com.atproto.space.applyWrites({
          space: normalizeSpaceUri(dest.spaceUri),
          repo: params.repo,
          validate: params.validate,
          writes,
        })
      : await agent.com.atproto.repo.applyWrites({
          repo: params.repo,
          validate: params.validate,
          writes,
        }),
  );
  for (const w of params.writes) {
    if (w.op === "delete") {
      notifyWrite({ op: "delete", did: params.repo, dest, collection: w.collection, rkey: w.rkey });
    }
  }
  // Creates and updates are both upserts for the write-through.
  const upserts = params.writes.filter((w) => w.op !== "delete");
  if (upserts.length === 0) return;
  // Results come back one per write, in request order; keep the upserts'.
  const results = res.data.results as readonly object[] | undefined;
  observedBatch(
    dest,
    { repo: params.repo, creates: upserts.map((c) => ({ collection: c.collection, rkey: c.rkey, value: c.value })) },
    results && results.length === params.writes.length
      ? params.writes.flatMap((w, i) => (w.op !== "delete" ? [results[i]] : []))
      : undefined,
  );
}

export interface SeamRecord {
  uri: string;
  cid: string;
  value: Record<string, unknown>;
}

// Self-read counterpart: lists records from the caller's OWN repo. In a space
// that is a plain-Bearer self-op — cross-member reads (credential flow) are a
// later slice and are NOT this function.
export async function listRecords(
  agent: Agent,
  dest: WriteDestination,
  params: { repo: string; collection: string; limit?: number; cursor?: string },
): Promise<{ records: SeamRecord[]; cursor?: string }> {
  if (dest.kind === "space") {
    const spaceUri = normalizeSpaceUri(dest.spaceUri);
    const space = parseSpaceUri(spaceUri);
    const res = await countedRead(agent, () =>
      agent.com.atproto.space.listRecords({
        space: spaceUri,
        repo: params.repo,
        collection: params.collection,
        limit: params.limit,
        cursor: params.cursor,
      }),
    );
    // Space records identify by (collection, rkey); synthesize the full record
    // URI so callers get the same shape as the public repo path.
    return {
      records: res.data.records.map((r) => ({
        uri: formatSpaceRecordUri({
          ...space,
          writerDid: params.repo,
          collection: r.collection,
          rkey: r.rkey,
        }),
        cid: r.cid,
        value: (r.value ?? {}) as Record<string, unknown>,
      })),
      cursor: res.data.cursor,
    };
  }
  const res = await countedRead(agent, () =>
    agent.com.atproto.repo.listRecords({
      repo: params.repo,
      collection: params.collection,
      limit: params.limit,
      cursor: params.cursor,
    }),
  );
  return {
    records: res.data.records.map((r) => ({
      uri: r.uri,
      cid: r.cid,
      value: r.value as Record<string, unknown>,
    })),
    cursor: res.data.cursor,
  };
}

// Self-read of ONE record from the caller's own repo (public or space), for a
// read-modify-write such as editing a diary note. Null when the record doesn't
// exist; any other failure throws.
export async function getRecord(
  agent: Agent,
  dest: WriteDestination,
  params: { repo: string; collection: string; rkey: string },
): Promise<SeamRecord | null> {
  try {
    if (dest.kind === "space") {
      const spaceUri = normalizeSpaceUri(dest.spaceUri);
      const res = await countedRead(agent, () =>
        agent.com.atproto.space.getRecord({
          space: spaceUri,
          repo: params.repo,
          collection: params.collection,
          rkey: params.rkey,
        }),
      );
      return {
        uri: formatSpaceRecordUri({
          ...parseSpaceUri(spaceUri),
          writerDid: params.repo,
          collection: params.collection,
          rkey: params.rkey,
        }),
        cid: res.data.cid,
        value: (res.data.value ?? {}) as Record<string, unknown>,
      };
    }
    const res = await countedRead(agent, () =>
      agent.com.atproto.repo.getRecord({
        repo: params.repo,
        collection: params.collection,
        rkey: params.rkey,
      }),
    );
    return {
      uri: res.data.uri,
      cid: res.data.cid ?? "",
      value: res.data.value as Record<string, unknown>,
    };
  } catch (err) {
    if ((err as { error?: unknown })?.error === "RecordNotFound") return null;
    throw err;
  }
}

/**
 * Runs one write against `did`'s budget (./writeBudget): a success hands its
 * cost and the response headers (@atproto/xrpc's XRPCResponse.headers, a
 * plain object with lower-cased names) to observeWrite; a rate-limit refusal
 * (429 / RateLimitExceeded) is recorded and rethrown as RateLimitedError,
 * carrying the reset time. Any other error passes through unchanged.
 */
async function budgeted<T>(
  agent: Agent,
  did: string,
  points: number,
  fn: () => Promise<T>,
): Promise<T> {
  let res: T;
  const host = agentHost(agent);
  count(`pds.write.${hostClass(host)}`);
  try {
    res = await fn();
  } catch (err) {
    count("pds.writeFailures");
    if (rateLimitResetAt(err) !== undefined) {
      count("pds.rateLimited");
      throw observeRateLimited(did, host, err);
    }
    throw err;
  }
  try {
    count("pds.writePoints", points);
    const headers = (res as { headers?: Record<string, string> } | null)?.headers;
    observeWrite(did, host, headers, points);
  } catch {
    // Bookkeeping never fails a write that happened.
  }
  return res;
}

/**
 * Resource metrics (src/lib/metrics): one PDS read, by host class. A missing
 * record is an answer, not a failure.
 */
async function countedRead<T>(agent: Agent, fn: () => Promise<T>): Promise<T> {
  count(`pds.read.${hostClass(agentHost(agent))}`);
  try {
    return await fn();
  } catch (err) {
    const e = err as { error?: unknown; status?: unknown };
    if (e?.error !== "RecordNotFound") count("pds.readFailures");
    if (e?.status === 429) count("pds.rateLimited");
    throw err;
  }
}

/**
 * The PDS host this agent writes to, for telling Bluesky's own hosts (where
 * the documented limits apply) from others: an app-password AtpAgent knows
 * its PDS; an OAuth session's issuer is bsky.social for Bluesky-hosted
 * accounts and the PDS itself for most self-hosted ones.
 */
export function agentHost(agent: Agent): string | null {
  const a = agent as unknown as {
    pdsUrl?: URL;
    serviceUrl?: URL;
    sessionManager?: { serverMetadata?: { issuer?: string }; serviceUrl?: URL };
  };
  try {
    const url =
      a.pdsUrl ??
      a.sessionManager?.serviceUrl ??
      a.serviceUrl ??
      (a.sessionManager?.serverMetadata?.issuer ? new URL(a.sessionManager.serverMetadata.issuer) : undefined);
    return url ? new URL(String(url)).host : null;
  } catch {
    return null;
  }
}

// Write-through (./writeObserver): report each successful write. Never throws.
function observed(
  dest: WriteDestination,
  params: WriteParams,
  result: WriteResult,
): WriteResult {
  notifyWrite({
    op: "upsert",
    did: params.repo,
    dest,
    collection: params.collection,
    rkey: params.rkey ?? rkeyFromUri(result.uri),
    cid: result.cid,
    record: params.record,
  });
  return result;
}

function pick(params: { collection: string; rkey: string }) {
  return { collection: params.collection, rkey: params.rkey };
}

// applyWrites results come back in request order (one per create); without
// them (older hosts), ask the listener to re-read instead.
function observedBatch(
  dest: WriteDestination,
  params: { repo: string; creates: BatchCreate[] },
  results: readonly object[] | undefined,
): void {
  if (!results || results.length !== params.creates.length) {
    notifyWrite({
      op: "unknownBatch",
      did: params.repo,
      dest,
      collections: [...new Set(params.creates.map((c) => c.collection))],
    });
    return;
  }
  params.creates.forEach((c, i) => {
    const r = results[i] as { uri?: unknown; cid?: unknown };
    if (typeof r?.uri !== "string" || typeof r.cid !== "string") return;
    notifyWrite({
      op: "upsert",
      did: params.repo,
      dest,
      collection: c.collection,
      rkey: rkeyFromUri(r.uri),
      cid: r.cid,
      record: c.value,
    });
  });
}

function reshape(data: {
  uri: string;
  cid: string;
  validationStatus?: string;
}): WriteResult {
  return {
    uri: data.uri,
    cid: data.cid,
    validationStatus: data.validationStatus,
  };
}
