import { NextResponse } from "next/server";
import { errorJson, errorResponse, parseTmdbId, readJsonObject, withAuth } from "@/lib/route";
import { ListError, moveShowInList } from "@/lib/atproto/lists";
import { OrderError } from "@/lib/atproto/order";

export const runtime = "nodejs";

type Params = { params: Promise<{ rkey: string }> };

/**
 * Reorders one show on a custom list (any home): body { key, after?,
 * before? }, keys being TMDB ids; `after` is the show it now follows
 * (absent: the top), `before` the one it now precedes. The server re-reads
 * the list and computes the position(s) (src/lib/ordering.ts); the answer
 * is the resulting order (TMDB ids as strings).
 */
export const POST = withAuth<Params>(async (agent, request, { params }) => {
  const { rkey } = await params;
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const key = parseTmdbId(body.key);
  if (key === null) return errorJson("Invalid key");
  const neighbour = (raw: unknown): string | null | "invalid" => {
    if (raw === undefined || raw === null) return null;
    const n = parseTmdbId(raw);
    return n === null ? "invalid" : String(n);
  };
  const after = neighbour(body.after);
  const before = neighbour(body.before);
  if (after === "invalid" || before === "invalid") return errorJson("Invalid neighbour");
  try {
    return NextResponse.json(await moveShowInList(agent, agent.did, rkey, { key: String(key), after, before }));
  } catch (err) {
    return errorResponse(err, [ListError, OrderError]);
  }
});
