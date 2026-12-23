/**
 * The plumbing every API route shares, so a route reads as: who is asking →
 * parse the request → one domain call → the response. Error strings and
 * statuses here are part of the API (the client shows some verbatim).
 */
import { NextResponse, type NextRequest } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { hasDid, type AuthedAgent } from "@/lib/authedAgent";
import { upstreamError, type UpstreamErrorOptions } from "@/lib/apiErrors";
import { isSessionUnavailable } from "@/lib/atproto/restoreErrors";

export type { AuthedAgent };

/** The 401 every route answers when no server-side session backs the cookie. */
export function notAuthenticated(): NextResponse {
  return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
}

/** `{ error }` with a status (400 unless given). */
export function errorJson(error: string, status = 400): NextResponse {
  return NextResponse.json({ error }, { status });
}

/**
 * The signed-in account's agent, or null (no cookie, or a session that is
 * gone). Throws SessionUnavailableError when it couldn't be restored for a
 * passing reason (withAuth answers 503).
 */
export async function authedAgent(): Promise<AuthedAgent | null> {
  const agent = await getAuthedAgent();
  return hasDid(agent) ? agent : null;
}

/**
 * The signed-in account's agent, or the answer when there is none: 401
 * signed out, 503 when the account's server couldn't be reached to restore
 * the session (still signed in: try again). What withAuth uses; a route that
 * must check something before the session (a body, a gate) calls it itself.
 */
export async function authedAgentOrResponse(): Promise<AuthedAgent | Response> {
  let agent: AuthedAgent | null;
  try {
    agent = await authedAgent();
  } catch (err) {
    // The account's server couldn't be reached: still signed in, try again.
    if (isSessionUnavailable(err)) return errorJson("Couldn't reach your account's server. Try again.", 503);
    throw err;
  }
  return agent ?? notAuthenticated();
}

/**
 * A route handler that needs a signed-in account: 401 first, otherwise the
 * handler with the agent. `ctx` is Next's second argument (dynamic params).
 */
export function withAuth(
  handler: (agent: AuthedAgent, request: NextRequest) => Promise<Response>,
): (request: NextRequest) => Promise<Response>;
export function withAuth<Ctx>(
  handler: (agent: AuthedAgent, request: NextRequest, ctx: Ctx) => Promise<Response>,
): (request: NextRequest, ctx: Ctx) => Promise<Response>;
export function withAuth<Ctx>(
  handler: (agent: AuthedAgent, request: NextRequest, ctx: Ctx) => Promise<Response>,
): (request: NextRequest, ctx: Ctx) => Promise<Response> {
  return async (request, ctx) => {
    const agent = await authedAgentOrResponse();
    if (agent instanceof Response) return agent;
    return handler(agent, request, ctx);
  };
}

/** The 400 for a body that isn't JSON (or, from readJsonObject, isn't an object). */
export function invalidJson(): NextResponse {
  return errorJson("Invalid JSON body");
}

/**
 * The request's JSON body, or the 400 to answer with when it doesn't parse.
 * `T` is the shape the route expects; nothing checks it (the route checks
 * each field, typed unknown).
 */
export async function readJson<T = unknown>(request: Request): Promise<T | Response> {
  try {
    return (await request.json()) as T;
  } catch {
    return invalidJson();
  }
}

/** Like readJson, but a body that is not a plain object (array, null, a number) is the same 400. */
export async function readJsonObject<T extends object = Record<string, unknown>>(request: Request): Promise<T | Response> {
  const body = await readJson(request);
  if (body instanceof Response) return body;
  return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as T) : invalidJson();
}

/** A domain error that carries its own answer: a status, and sometimes a `reauth` hint for the client. */
type StatusError = Error & { status: number; reauth?: string | boolean };

/**
 * One of `known` (a domain error class whose status and message are the
 * answer, plus `reauth` when set) as `{ error, reauth? }`; anything else as
 * an upstream failure (src/lib/apiErrors.ts).
 */
export function errorResponse(
  err: unknown,
  known: readonly (abstract new (...args: never[]) => StatusError)[],
  opts?: UpstreamErrorOptions,
): Response {
  for (const K of known) {
    if (err instanceof K) {
      return NextResponse.json(
        { error: err.message, ...(err.reauth ? { reauth: err.reauth } : {}) },
        { status: err.status },
      );
    }
  }
  return upstreamError(err, opts);
}

/** A TMDB id: a positive whole number, sent as a number or a numeric string. */
export function parseTmdbId(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** A string field trimmed, or "" when it isn't a string. */
export function trimmedString(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}
