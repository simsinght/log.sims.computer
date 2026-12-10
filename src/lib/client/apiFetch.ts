// Browser-side helpers for calling tvlog's own /api routes. The routes answer
// JSON, with `{ error }` (a user-facing message) on failure and, where a write
// needs a wider OAuth grant, `{ reauth }`.

/** The fields every route's JSON body may carry. */
export type ApiBody = { error?: string; reauth?: unknown };

export type ApiInit = Omit<RequestInit, "body"> & {
  /** A JSON request body: sent stringified, with a JSON Content-Type. */
  json?: unknown;
  body?: BodyInit | null;
};

/** `fetch`, plus `json` for a JSON request body. Never throws on HTTP status. */
export function apiFetch(url: string, init: ApiInit = {}): Promise<Response> {
  const { json, ...rest } = init;
  if (json === undefined) return fetch(url, rest);
  return fetch(url, {
    ...rest,
    headers: { "Content-Type": "application/json", ...rest.headers },
    body: JSON.stringify(json),
  });
}

/** A response's JSON body; a missing or unparseable body reads as `{}`. */
export async function readJson<T extends object = Record<string, unknown>>(
  res: Response,
): Promise<Partial<T> & ApiBody> {
  return (await res.json().catch(() => ({}))) as Partial<T> & ApiBody;
}

/** The error a failed response carries: its body's `error`, else `fallback`. */
export async function apiError(res: Response, fallback: string): Promise<Error> {
  const body = await readJson(res);
  return new Error(body.error ?? fallback);
}

/**
 * `apiFetch` for the common case: the parsed body on success; on a non-OK
 * status, throws an Error with the body's `error` (or `fallback`).
 */
export async function apiJson<T extends object = Record<string, unknown>>(
  url: string,
  init: ApiInit,
  fallback: string,
): Promise<Partial<T> & ApiBody> {
  const res = await apiFetch(url, init);
  const body = await readJson<T>(res);
  if (!res.ok) throw new Error(body.error ?? fallback);
  return body;
}
