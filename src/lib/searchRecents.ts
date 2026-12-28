/**
 * Search's Recent list (src/components/search2/history.ts keeps it in
 * localStorage): what the person opened from search results — shows, TMDB
 * people and tvlog members — newest first, one entry per thing, at most
 * RECENT_MAX. Typed queries are not kept: a hit is what's worth going back
 * to, and half-typed words are not.
 *
 * Each entry carries what its row draws (name, a second line, the image
 * path or URL) so the list renders from the device alone, with no request.
 *
 * Pure, no imports: scripts/search-recents-check.ts loads it under Node.
 */

export const RECENT_MAX = 10;

export type RecentKind = "show" | "person" | "member";

export interface RecentEntry {
  kind: RecentKind;
  /** tmdbId for a show or person; the handle for a member. */
  id: string;
  /** Title or name. */
  name: string;
  /** A show's year, a person's known-for line, a member's @handle. */
  line: string | null;
  /** A TMDB poster/profile path ("/abc.jpg") or, for a member, the avatar URL. */
  image: string | null;
  at: number;
}

export const recentKey = (e: Pick<RecentEntry, "kind" | "id">) => `${e.kind}:${e.id}`;

/** Opening a hit: it goes to the top, any older copy of it is dropped. */
export function addRecent(list: RecentEntry[], entry: RecentEntry): RecentEntry[] {
  const key = recentKey(entry);
  return [entry, ...list.filter((e) => recentKey(e) !== key)].slice(0, RECENT_MAX);
}

export function removeRecent(list: RecentEntry[], key: string): RecentEntry[] {
  return list.filter((e) => recentKey(e) !== key);
}

const KINDS = new Set<RecentKind>(["show", "person", "member"]);
const str = (v: unknown, max: number) => (typeof v === "string" && v.length > 0 ? v.slice(0, max) : null);

/**
 * Whatever localStorage held, as a clean list: unknown shapes, kinds and
 * duplicates dropped, newest first, capped. Never throws.
 */
export function parseRecents(raw: string | null): RecentEntry[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  const items = Array.isArray((data as { items?: unknown })?.items) ? (data as { items: unknown[] }).items : [];
  const out: RecentEntry[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    const o = it as Record<string, unknown>;
    const kind = o?.kind as RecentKind;
    const id = str(o?.id, 300);
    const name = str(o?.name, 300);
    if (!KINDS.has(kind) || !id || !name) continue;
    if (kind !== "member" && !/^\d+$/.test(id)) continue;
    const e: RecentEntry = {
      kind,
      id,
      name,
      line: str(o.line, 300),
      image: str(o.image, 600),
      at: typeof o.at === "number" && Number.isFinite(o.at) ? o.at : 0,
    };
    const key = recentKey(e);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out.sort((a, b) => b.at - a.at).slice(0, RECENT_MAX);
}

export function serializeRecents(list: RecentEntry[]): string {
  return JSON.stringify({ v: 1, items: list });
}
