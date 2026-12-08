import { NextResponse } from "next/server";
import { upstreamError } from "@/lib/apiErrors";
import { ListError } from "@/lib/atproto/lists";

// Shared by the /api/lists routes (a route file may only export handlers).

export function parseTmdbId(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** A ListError as its status and message; anything else as an upstream failure. */
export function listError(err: unknown) {
  if (err instanceof ListError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  return upstreamError(err);
}
