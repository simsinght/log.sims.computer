/**
 * Fixture watchers for the "Watched by" stack: the debug page's people, and
 * (trial only) TVLOG_WATCHED_BY_FIXTURE=<n> with debug routes on, which makes
 * every WatchedBy answer n fixture people, for screenshots where the test
 * accounts follow nobody who watched. Never real accounts or records.
 */
import type { Watcher } from "@/lib/notesHere";
import { debugRoutesEnabled } from "@/lib/debugRoutes";
import { watchedByFixtureEnv } from "@/lib/config";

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

/** The fixture count asked for, or null (debug routes off, or not set). */
export function watchedByFixtureCount(): number | null {
  const raw = watchedByFixtureEnv();
  if (!raw || !debugRoutesEnabled()) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n <= NAMES.length ? n : null;
}
