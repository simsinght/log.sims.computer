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
    // `reauth: "lists"`: a new sign-in would allow a Friends / Private list.
    // No X-Tvlog-Reauth header: the control offers the sign-in itself.
    return NextResponse.json(
      { error: err.message, ...(err.reauth ? { reauth: err.reauth } : {}) },
      { status: err.status },
    );
  }
  return upstreamError(err);
}
