import { NextResponse } from "next/server";
import { errorJson, errorResponse, readJsonObject, withAuth } from "@/lib/route";
import { OrderError, favoriteKey, moveFavorite } from "@/lib/atproto/order";
import { indexedFavoriteOrder } from "@/lib/appview/readers";

export const runtime = "nodejs";

/**
 * Reorders one favorite within its kind (show / season / episode): body
 * { key, after?, before? }, keys being favorite record keys; `after` is the
 * favorite it now follows (absent: the top), `before` the one it now
 * precedes. The server re-reads the current order and computes the
 * position(s) (src/lib/ordering.ts); the answer is the resulting order.
 */
export const POST = withAuth(async (agent, request) => {
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const key = favoriteKey(body.key);
  if (!key) return errorJson("Invalid key");
  const neighbour = (raw: unknown): string | null | "invalid" =>
    raw === undefined || raw === null ? null : (favoriteKey(raw) ?? "invalid");
  const after = neighbour(body.after);
  const before = neighbour(body.before);
  if (after === "invalid" || before === "invalid") return errorJson("Invalid neighbour");
  try {
    const r = await moveFavorite(agent, agent.did, { key, after, before }, (kind) =>
      indexedFavoriteOrder(agent.did, kind),
    );
    return NextResponse.json(r);
  } catch (err) {
    return errorResponse(err, [OrderError]);
  }
});
