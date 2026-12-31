/**
 * What the sign-in field (or a remembered account's form) sent, ready for
 * resolution: trimmed, and one leading "@" dropped, since the field shows an
 * "@" before the handle and people type or paste "@name.bsky.social" anyway
 * (the identity resolver refuses a handle that starts with "@"). DIDs and
 * PDS URLs pass through unchanged. Null when nothing is left.
 */
export function signInIdentifier(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().replace(/^@/, "").trim();
  return v || null;
}
