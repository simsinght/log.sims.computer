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

const { notedKeys, flagNotes, rkeyOfUri } = await import("../src/lib/historyNotesCore.ts");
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

const hist = src("src/lib/history.ts");
check("public notes flagged from the page's own records (a boolean, no text)", /const noted = new Set\(watches\.filter\(\(w\) => w\.note\?\.trim\(\)\)\.map\(\(w\) => w\.uri\)\)/.test(hist) && /hasNote: true/.test(hist) && /hasNote\?: boolean/.test(hist));
const hn = src("src/lib/historyNotes.ts");
check("one read of each index per page: privateNotesFor + ownFriendsNoteKeys, once each, no logging", (hn.match(/privateNotesFor\(/g) ?? []).length === 1 && (hn.match(/ownFriendsNoteKeys\(/g) ?? []).length === 1 && !/console\.|logError|metric/i.test(hn.replace(/\/\*[\s\S]*?\*\//g, "")));
check("both the first page and GET /api/history add the flags", /withNoteFlags\(\s*agent,\s*routing,\s*await historyPage\(/.test(src("src/app/history/page.tsx")) && /withNoteFlags\(agent, routing, await historyPage\(/.test(src("src/app/api/history/route.ts")));
const list = src("src/components/HistoryList.tsx");
check("row: the Activity note glyph (12px, grey), labelled, not a link", /entry\.hasNote && \(\s*<span role="img" aria-label="Has a note" className="shrink-0 text-gray-500" data-history-note>\s*<NoteIcon className="h-3 w-3" \/>/.test(list) && /<NoteIcon className="h-3 w-3" \/>/.test(src("src/components/ActivityGlyphs.tsx")) && !/<Link[^>]*data-history-note/.test(list));

console.log(failures === 0 ? "\nall history-notes checks passed" : `\n${failures} history-notes check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
