import { NextResponse } from "next/server";
import { spacesClientMetadata } from "@/lib/atproto/oauth";
import { requestOrigin } from "@/lib/requestOrigin";

export const runtime = "nodejs";
// Per host: each configured origin is its own client (see @/config/hosts).
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(spacesClientMetadata(await requestOrigin()));
}
