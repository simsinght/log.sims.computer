/**
 * Fixture watchers for the debug page's "Watched by" stack
 * (src/app/debug/watched-by, debug routes only): fixture people with a mix of
 * hearts and ratings, never real accounts or records.
 */
import type { Watcher } from "@/lib/notesHere";

const NAMES = ["Avery", "Blake", "Casey", "Drew", "Emery", "Finley", "Gray", "Harper"];

export function fixtureWatchers(n: number): Watcher[] {
  return NAMES.slice(0, n).map((name, i) => ({
    did: `did:plc:fixture${i}`,
    name,
    handle: null,
    avatar: null,
    lastAt: new Date(Date.UTC(2026, 11, 12 - i)).toISOString(),
    noteRkey: null,
    // A mix to judge the sheet by: rating + heart, rating only, heart only, neither.
    ...([{ rating: 9, favorite: true }, { rating: 7 }, { favorite: true }, {}][i % 4]),
  }));
}
