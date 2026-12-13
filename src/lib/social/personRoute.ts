import { NextResponse } from "next/server";
import { errorJson } from "@/lib/route";
import { parseActor, resolveActor } from "./actor";

/**
 * The DID a /api/profile/<actor>/… route is about, or the error response to
 * send instead (an actor that doesn't parse or resolve: 404; a failed
 * lookup: 502).
 */
export async function personDidFor(params: Promise<{ actor: string }>): Promise<string | NextResponse> {
  const input = parseActor((await params).actor);
  if (!input) return errorJson("Not found", 404);
  try {
    const actor = await resolveActor(input);
    return actor ? actor.did : errorJson("Not found", 404);
  } catch {
    return errorJson("Lookup failed", 502);
  }
}

export const NO_STORE = { headers: { "Cache-Control": "private, no-store" } };
