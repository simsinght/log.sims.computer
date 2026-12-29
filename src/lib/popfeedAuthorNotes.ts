/**
 * A person's Popfeed reviews and notes with text (src/lib/appview/
 * popfeedStore.ts) in their profile's Notes row and notes list
 * (src/lib/authorNotes.ts for anyone else's, src/lib/ownNotes.ts for your
 * own): public records, so every viewer may see them; read only; their own
 * date (its linked log's day, else its createdAt); show- and season-level
 * ones labelled ("Season 2", nothing for a show). Index only, plus the show
 * titles a page needs (shared, cached TMDB). Nothing with TVLOG_POPFEED=off
 * or for a hidden account. Server only.
 */
import { getStore } from "@/lib/appview/service";
import { popfeedReadOn } from "@/lib/sources/read";
import { hiddenDids } from "@/lib/sources/popfeedIngest";
import { getShowDetailShared } from "@/lib/tmdb";
import { episodeHref, seasonHref, showHref } from "@/lib/routes";
import type { NoteCandidate } from "@/lib/ownNotesCore";
import type { AuthorWatch } from "@/lib/authorNotesCore";
import type { OwnNoteEntry } from "@/lib/ownNotes";

/** The author's Popfeed notes as notes-list candidates (newest first is the caller's merge). */
export function popfeedAuthorCandidates(author: string): NoteCandidate<AuthorWatch>[] {
  if (!popfeedReadOn() || hiddenDids().has(author)) return [];
  try {
    const st = getStore();
    if (!st) return [];
    return st.popfeedNotesBy(author).map((n) => {
      const episodeLevel = n.season !== null && n.episode !== null;
      const at = new Date(n.atMs).toISOString();
      return {
        watch: {
          rkey: n.rkey,
          watchedAt: at,
          key: {
            rkey: n.rkey,
            tmdbId: n.tmdbId,
            season: episodeLevel ? (n.season as number) : -1,
            episode: episodeLevel ? (n.episode as number) : -1,
            watchedMs: n.atMs,
            watchedAt: at,
            precision: n.dayPrecision ? "day" : null,
            home: "public" as const,
          },
        },
        home: "public" as const,
        text: n.text,
        popfeed: true as const,
        ...(episodeLevel ? {} : { level: { season: n.season } }),
        ...(n.spoiler ? { spoiler: true as const } : {}),
      };
    });
  } catch {
    return [];
  }
}

/**
 * The list entries of a page's Popfeed candidates: the show's title, what
 * it is on ("S2E9 · Episode", "Season 2", nothing for a show), its date.
 * `line` names an episode-level one ("S2E9 · Episode", from the page's own lookups).
 */
export async function popfeedEntries(
  author: string,
  items: readonly NoteCandidate<AuthorWatch>[],
  line: (season: number, episode: number, rkey: string) => string,
): Promise<Map<string, OwnNoteEntry>> {
  const out = new Map<string, OwnNoteEntry>();
  const pf = items.filter((i) => i.popfeed);
  if (pf.length === 0) return out;
  const titles = new Map<number, string>();
  await Promise.all(
    [...new Set(pf.map((i) => i.watch.key.tmdbId))].map(async (id) => {
      const d = await getShowDetailShared(id).catch(() => null);
      if (d?.title) titles.set(id, d.title);
    }),
  );
  for (const i of pf) {
    const k = i.watch.key;
    const s = i.level ? i.level.season : k.season;
    out.set(k.rkey, {
      author,
      rkey: k.rkey,
      title: titles.get(k.tmdbId) ?? "",
      episodeLine: !i.level ? line(k.season, k.episode, k.rkey) : s === null ? "" : s === 0 ? "Specials" : `Season ${s}`,
      href: !i.level ? episodeHref(k.tmdbId, k.season, k.episode) : s === null ? showHref(k.tmdbId) : seasonHref(k.tmdbId, s),
      watchedAt: i.watch.watchedAt,
      ...(k.precision === "day" ? { watchedAtPrecision: "day" as const } : {}),
      note: i.text ?? null,
      home: "public",
      ...(i.spoiler ? { spoiler: true } : {}),
    });
  }
  return out;
}
