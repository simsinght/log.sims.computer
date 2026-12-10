/**
 * What a log line may say about a caught error: its status, XRPC error code,
 * name and message, never a request or response body, a token, a DID or
 * note text. No imports.
 */

/** Structured fields for logging a caught error: status / error / message only. */
export function errFields(err: unknown): {
  status?: number;
  error?: string;
  message?: string;
} {
  const e = err as { status?: number; error?: string; message?: string } | null | undefined;
  return { status: e?.status, error: e?.error, message: e?.message };
}

/** One short token for a caught error ("XRPCError:403:Forbidden"), or "unknown". */
export function errName(err: unknown): string {
  const e = err as { name?: string; status?: number; error?: string };
  return [e?.name, e?.status, e?.error].filter((x) => x !== undefined && x !== "").join(":") || "unknown";
}
