import type { NextRequest } from "next/server";
import { cardResponse } from "@/lib/preview/server";

// Link-preview card images: /og/show/<id>.jpg, /og/show/<id>/s/<n>.jpg,
// /og/show/<id>/s/<n>/e/<e>.jpg, /og/person/<id>.jpg, /og/profile/<DID>.jpg,
// /og/note/<DID>/<rkey>/<version>.jpg (a public note).
// Public (the auth gate lists /og/), ids only; src/lib/preview/server.ts
// bounds the work. The static default card, /og/tvlog-card.png, is a file in
// public/ and never reaches this route.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest): Promise<Response> {
  return cardResponse(request.nextUrl.pathname, request.headers);
}
