import { NextRequest, NextResponse } from "next/server";
import { establishPasswordSession } from "@/lib/atproto/passwordSession";
import { errorJson, readJson } from "@/lib/route";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const body = await readJson<{ handle?: unknown; password?: unknown }>(request);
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
