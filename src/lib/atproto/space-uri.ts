/**
 * The single home for space-URI string handling. No other file may parse or
 * build these URIs.
 *
 * Spaces public beta (@atproto/syntax 0.8.0, lexicon format `space-ref`): a
 * space URI is an AT URI with the `at:space/` prefix, the space's authority DID
 * first, then the space type and key; a record in the space appends the
 * writer's DID, collection and rkey:
 *
 *   space:         at:space/<authority-did>/<type>/<skey>
 *   space record:  at:space/<authority-did>/<type>/<skey>/<writer-did>/<collection>/<rkey>
 *
 * The alpha (13 Nov 2026 builds) used `at://<authority-did>/space/<type>/<skey>`
 * instead. Parsing still accepts that legacy form (and the `ats://` variant
 * floated during the alpha) so a URI stored before the beta never throws;
 * formatting always emits the beta form. A beta PDS rejects the legacy form
 * (400 InvalidSpaceUri), so anything sent over the wire goes through
 * formatSpaceUri/normalizeSpaceUri first.
 */

export const SPACE_URI_PREFIX = "at:space/";

// Legacy alpha form: scheme, authority, then a `space` marker segment.
const LEGACY_SCHEME_RE = /^ats?:\/\//;
const LEGACY_SPACE_MARKER = "space";

export interface SpaceUriParts {
  authority: string;
  type: string;
  skey: string;
}

export interface SpaceRecordUriParts extends SpaceUriParts {
  writerDid: string;
  collection: string;
  rkey: string;
}

// The path segments after the prefix (or legacy scheme), with the legacy
// `space` marker dropped, so both forms read as [authority, type, skey, ...].
function segments(uri: string): string[] {
  if (uri.startsWith(SPACE_URI_PREFIX)) {
    return uri.slice(SPACE_URI_PREFIX.length).split("/");
  }
  const m = LEGACY_SCHEME_RE.exec(uri);
  if (m) {
    const parts = uri.slice(m[0].length).split("/");
    if (parts[1] === LEGACY_SPACE_MARKER) return [parts[0], ...parts.slice(2)];
  }
  throw new Error(`not a space URI: ${uri}`);
}

function nonEmpty(parts: string[], uri: string): string[] {
  if (parts.some((p) => !p)) throw new Error(`not a space URI: ${uri}`);
  return parts;
}

/** True for a space URI in the pre-beta (alpha) form, which a beta PDS rejects. */
export function isLegacySpaceUri(uri: string): boolean {
  return !uri.startsWith(SPACE_URI_PREFIX) && LEGACY_SCHEME_RE.test(uri);
}

export function parseSpaceUri(uri: string): SpaceUriParts {
  const parts = segments(uri);
  if (parts.length !== 3) throw new Error(`not a space URI: ${uri}`);
  const [authority, type, skey] = nonEmpty(parts, uri);
  return { authority, type, skey };
}

export function formatSpaceUri(p: SpaceUriParts): string {
  return `${SPACE_URI_PREFIX}${p.authority}/${p.type}/${p.skey}`;
}

export function parseSpaceRecordUri(uri: string): SpaceRecordUriParts {
  const parts = segments(uri);
  if (parts.length !== 6) throw new Error(`not a space record URI: ${uri}`);
  const [authority, type, skey, writerDid, collection, rkey] = nonEmpty(parts, uri);
  return { authority, type, skey, writerDid, collection, rkey };
}

export function formatSpaceRecordUri(p: SpaceRecordUriParts): string {
  return `${formatSpaceUri(p)}/${p.writerDid}/${p.collection}/${p.rkey}`;
}

// Re-emit a space URI in the beta form, accepting the legacy alpha form on
// input. Lets callers hand over a stored URI of either vintage.
export function normalizeSpaceUri(uri: string): string {
  return formatSpaceUri(parseSpaceUri(uri));
}
