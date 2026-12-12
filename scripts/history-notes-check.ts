/**
 * Offline checks for /history's has-a-note flag (src/lib/historyNotesCore.ts,
 * src/lib/historyNotes.ts, src/lib/history.ts, src/components/HistoryList.tsx):
 *  - the three homes: a public note flagged from the log record, a private
 *    one from the private-notes index (the store's privateNotes query, a temp
 *    SQLite), a friends-only one from the friends-note metadata index
 *    (friendNoteKeys); an empty private note, or someone else's, flags
 *    nothing;
 *  - a flag only: no note text reaches the page payload;
 *  - one read of each index per page (no per-row lookups), wired into both
 *    the first page and GET /api/history;
 *  - the row: the Activity rows' 12px grey note glyph, labelled "Has a note",
 *    not a link of its own.
 * No network, no accounts. Run: node scripts/history-notes-check.ts
 */
import "./app-loader.ts";
import fs from "node:fs";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const src = (p: string) => fs.readFileSync(p, "utf8");

const { notedKeys, flagNotes, rkeyOfUri, notedGroups, flagGroups } = await import("../src/lib/historyNotesCore.ts");
const { openStore } = await import("../src/lib/appview/store.ts");

const ME = "did:plc:me";
const OTHER = "did:plc:other";
const s = openStore(":memory:");
s.setPrivateNote(ME, "priv1", "A private note.", 1);
s.setPrivateNote(ME, "privblank", "   ", 1);
s.setPrivateNote(OTHER, "theirs", "Not mine.", 1);
s.setFriendNote(ME, "fr1", { tmdbId: "1399", season: 1, episode: 2, updatedMs: 1 });
s.setFriendNote(OTHER, "fr-other", { tmdbId: "1399", season: 1, episode: 3, updatedMs: 1 });
const keys = notedKeys(s.privateNotes(ME), new Set(s.friendNoteKeys(ME)));
check("private note (index query) and friends note (metadata index) flag their rkeys", keys.has("priv1") && keys.has("fr1"), [...keys]);
check("a blank private note, and another account's notes, flag nothing", !keys.has("privblank") && !keys.has("theirs") && !keys.has("fr-other"), [...keys]);
s.close();

const row = (rkey: string, hasNote?: boolean) => ({ uri: `at://${ME}/at.stim.tv.log/${rkey}`, ...(hasNote ? { hasNote } : {}) });
const flagged = flagNotes([row("pub", true), row("priv1"), row("fr1"), row("none")], keys);
check("flagNotes: public kept, private + friends added, a log without a note stays unflagged", flagged.map((e) => !!e.hasNote).join() === "true,true,true,false", flagged);
check("rkeyOfUri takes the last segment (at:// and space URIs)", rkeyOfUri("at://did:plc:x/at.stim.tv.log/3abc") === "3abc" && rkeyOfUri("ats://did:plc:x/space/y/at.stim.tv.log/3def") === "3def");
check("flags only: no note text on a flagged entry", flagged.every((e) => Object.keys(e).every((k) => k === "uri" || k === "hasNote")));

// Shows / Seasons: a group is flagged when any episode log in it has a note,
// whichever home, wherever it is in the history.
const facts = [
  { rkey: "a1", tmdbId: "100", season: 1, note: "Public." },
  { rkey: "a2", tmdbId: "100", season: 2 },
  { rkey: "b1", tmdbId: "200", season: 1 },
  { rkey: "priv1", tmdbId: "300", season: 3 },
  { rkey: "fr1", tmdbId: "400", season: 0 },
  { rkey: "c1", tmdbId: "500", season: 1, note: "   " },
];
const groups = notedGroups(facts, keys);
check("groups: a public note flags its show and its season only", groups.has("100") && groups.has("100:1") && !groups.has("100:2"), [...groups]);
check("groups: a show with no notes, or only a blank one, is not flagged", !groups.has("200") && !groups.has("200:1") && !groups.has("500"));
check("groups: private (index) and friends-only (keys) notes flag their show and season, specials included", groups.has("300") && groups.has("300:3") && groups.has("400") && groups.has("400:0"));
type G = { tmdbId: number; season?: number; hasNote?: boolean };
const shows = flagGroups<G>([{ tmdbId: 100 }, { tmdbId: 200 }], groups);
const seasons = flagGroups<G>([{ tmdbId: 100, season: 1 }, { tmdbId: 100, season: 2 }, { tmdbId: 400, season: 0 }], groups);
check("flagGroups: Shows rows by show, Seasons rows by show + season", shows.map((r) => !!r.hasNote).join() === "true,false" && seasons.map((r) => !!r.hasNote).join() === "true,false,true", [shows, seasons]);
check("groups follow the show/season pages' Notes rule: episode logs with a note (ownNotesHere filters w.note, after the friends/private overlay)", /w\.note &&\s*\(where\.season === undefined \|\| w\.season === where\.season\)/.test(src("src/lib/notesHere.ts")) && /typeof v\.season !== "number" \|\| typeof v\.episode !== "number"\) return null/.test(src("src/lib/watchIndex.ts")));
const hnSrc = src("src/lib/historyNotes.ts");
check("groups read the whole history once per page (episodeWatchFacts + the two indexes), wired into the Shows and Seasons routes", /Promise\.all\(\[episodeWatchFacts\(agent, routing\), otherHomes\(agent, routing\)\]\)/.test(hnSrc) && /withShowNoteFlags\(agent, routing, await historyShowsPage\(/.test(src("src/app/api/history/shows/route.ts")) && /withSeasonNoteFlags\(agent, routing, await historySeasonsPage\(/.test(src("src/app/api/history/seasons/route.ts")));
check("Shows/Seasons rows: the same glyph after the count line, beside (not replacing) the binge line", /\{row\.hasNote && <HistoryNoteGlyph \/>\}/.test(src("src/components/HistoryShows.tsx")) && /<BingeBadge level=\{level\} \/>/.test(src("src/components/HistoryShows.tsx")) && /\.\.\.\(x\.hasNote \? \{ hasNote: true \} : \{\}\)/.test(src("src/components/HistoryShows.tsx")));

const hist = src("src/lib/history.ts");
check("public notes flagged from the page's own records (a boolean, no text)", /const noted = new Set\(watches\.filter\(\(w\) => w\.note\?\.trim\(\)\)\.map\(\(w\) => w\.uri\)\)/.test(hist) && /hasNote: true/.test(hist) && /hasNote\?: boolean/.test(hist));
const hn = src("src/lib/historyNotes.ts");
check("one read of each index per request: privateNotesFor + ownFriendsNoteKeys, once each, no logging", (hn.match(/privateNotesFor\(/g) ?? []).length === 1 && (hn.match(/ownFriendsNoteKeys\(/g) ?? []).length === 1 && !/console\.|logError|metric/i.test(hn.replace(/\/\*[\s\S]*?\*\//g, "")));
check("both the first page and GET /api/history add the flags", /withNoteFlags\(\s*agent,\s*routing,\s*await historyPage\(/.test(src("src/app/history/page.tsx")) && /withNoteFlags\(agent, routing, await historyPage\(/.test(src("src/app/api/history/route.ts")));
const list = src("src/components/HistoryList.tsx");
check("row: the Activity note glyph (12px, grey), labelled, not a link", /entry\.hasNote && <HistoryNoteGlyph \/>/.test(list) && /<span role="img" aria-label="Has a note" className="shrink-0 text-gray-500" data-history-note>\s*<NoteIcon className="h-3 w-3" \/>/.test(src("src/components/HistoryNoteGlyph.tsx")) && /<NoteIcon className="h-3 w-3" \/>/.test(src("src/components/ActivityGlyphs.tsx")) && !/<Link[^>]*data-history-note/.test(list));

console.log(failures === 0 ? "\nall history-notes checks passed" : `\n${failures} history-notes check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
