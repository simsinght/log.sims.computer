import { NextRequest, NextResponse } from "next/server";
import { establishPasswordSession } from "@/lib/atproto/passwordSession";
import { passwordSignInAllowed } from "@/lib/debugRoutes";
import { errorJson, readJsonObject } from "@/lib/route";

export const runtime = "nodejs";

// Password sign-in is for testing only (@/lib/debugRoutes
// passwordSignInAllowed): people sign in with OAuth. Off, this answers the
// same 404 as an absent route.
function notFound(): NextResponse {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

export async function POST(request: NextRequest) {
  const headerKey = request.headers.get("x-tvlog-password-key");
  const body = await readJsonObject<{ handle?: unknown; password?: unknown; key?: unknown }>(request);
  const bodyKey = !(body instanceof Response) && typeof body.key === "string" ? body.key : null;
  if (!passwordSignInAllowed(headerKey ?? bodyKey)) return notFound();
  if (body instanceof Response) return body;

  const handle = typeof body.handle === "string" ? body.handle.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!handle || !password) {
    return errorJson("handle and password are required");
  }

  try {
    const result = await establishPasswordSession(handle, password);
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid credentials";
    return errorJson(message, 401);
  }
}

// Any other method: the same 404 (Next would answer 405, which says the
// route exists).
export function GET() {
  return notFound();
}
