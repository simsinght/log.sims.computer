/**
 * Offline checks for public notes' link previews (/note/<author>/<rkey>):
 * the target and card URLs, the words (title, clamped description), which
 * notes get a preview (public only; friends-only, private, missing, not
 * indexed, an older version: all the same null), that a preview reads
 * nothing but the index and caches (no PDS, no TMDB request), and the
 * wiring: the card route rechecks the note before serving, signed-in
 * requests still get the real page. No network.
 * Run: node scripts/note-unfurl-check.ts
 */
import fs from "node:fs";
import { buildNotePreview, noteCardVersion, type NotePreviewSources } from "../src/lib/preview/note.ts";
import { NOTE_DESCRIPTION_MAX, noteText } from "../src/lib/preview/meta.ts";
import { imagePath, imageTargetForPath, previewTargetForPath } from "../src/lib/preview/targets.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const RK = "3lzzzzzzzzz2a";
const CID = "bafyreiabcdefghijklmnopqrstuvwxyz234567abcdefghij";

console.log("targets");
check("/note/<did>/<rkey> is a preview target", JSON.stringify(previewTargetForPath(`/note/${A}/${RK}`)) === JSON.stringify({ kind: "note", author: A, rkey: RK }));
check("…with the DID %3A-encoded too", previewTargetForPath(`/note/${A.replace(/:/g, "%3A")}/${RK}`)?.kind === "note");
check("not a DID, or a junk DID: no target", previewTargetForPath(`/note/alice.example.com/${RK}`) === null && previewTargetForPath(`/note/did:plc:short/${RK}`) === null);
const v = noteCardVersion(CID)!;
const img = { kind: "note" as const, author: A, rkey: RK, v };
check("card path round trip", JSON.stringify(imageTargetForPath(imagePath(img))) === JSON.stringify(img), imagePath(img));
check("card version: the end of the CID, base32 only", v === CID.slice(-20) && noteCardVersion("x") === null);

console.log("words");
const long = "word ".repeat(120).trim();
const t = noteText({ name: "Sim", show: "Severance", season: 2, episode: 2, episodeTitle: "Goodbye, Mrs. Selvig", text: long });
check("og:title: <Name> on <Show> · S2E2", t.title === "Sim on Severance · S2E2", t.title);
check("og:description clamped at a word boundary with …, never the whole note", t.description.length <= NOTE_DESCRIPTION_MAX && t.description.endsWith("…") && !t.description.includes("wor…") && t.description.length < long.length, t.description);
check("a short note is the description as is", noteText({ name: "Sim", show: "X", season: null, episode: null, episodeTitle: null, text: "Loved it." }).description === "Loved it.");
check("season-only and show-only titles", noteText({ name: "Sim", show: "X", season: 3, episode: null, episodeTitle: null, text: "t" }).title === "Sim on X · Season 3" && noteText({ name: "Sim", show: null, season: null, episode: null, episodeTitle: null, text: "t" }).title === "Sim on a show");

console.log("which notes");
const calls: string[] = [];
function sources(log: Record<string, unknown> | null, opts: { cid?: string | null; showCached?: boolean } = {}): NotePreviewSources {
  return {
    store: {
      publicLogCid: () => (log ? (opts.cid === undefined ? CID : opts.cid) : null),
      recordValue: () => (log ? { value: log } : null),
      networkProfiles: () => new Map([[A, { did: A, handle: "sim.example.com", displayName: "Sim", avatar: null }]]),
      getAccount: () => ({ handle: "sim.example.com" }),
    },
    showDetail: async (id) => {
      calls.push(`show:${id}`);
      if (opts.showCached === false) throw new Error("not cached");
      return { title: "Severance", backdropPath: "/bd.jpg", posterPath: "/p.jpg", seasons: [{ seasonNumber: 2, posterPath: "/s2.jpg" }] };
    },
    seasonEpisodes: async () => [{ episodeNumber: 2, name: "Goodbye, Mrs. Selvig", stillPath: null }],
    indexedName: () => null,
    imageUrl: (p, size) => (p ? `https://image.tmdb.org/t/p/${size}${p}` : null),
  };
}
const log = (extra: Record<string, unknown>) => ({ mediaType: "tv", tmdbId: "95396", season: 2, episode: 2, watchedAt: "2026-12-01T00:00:00.000Z", ...extra });
const pub = await buildNotePreview(A, RK, undefined, sources(log({ note: "  A public note.  " })));
check("public note → preview (text trimmed, Show · S2E2 line, episode title)", pub?.note.text === "A public note." && pub.note.line === "Severance · S2E2" && pub.note.episodeTitle === "Goodbye, Mrs. Selvig" && pub.image.v === v, pub);
check("header art: the still, else the backdrop (as the note page)", pub?.photo === "https://image.tmdb.org/t/p/w1280/bd.jpg");
const nostill = await buildNotePreview(A, RK, undefined, sources(log({ note: "n" }), { showCached: false }));
check("show not cached: drawn without it (no art, 'a show')", nostill !== null && nostill.photo === null && nostill.text.title === "Sim on a show · S2E2");
const outcomes = await Promise.all([
  buildNotePreview(A, RK, undefined, sources(log({}))), // friends-only or private: the public log has no note
  buildNotePreview(A, RK, undefined, sources(log({ note: "   " }))),
  buildNotePreview(A, RK, undefined, sources(null)), // missing / not indexed
  buildNotePreview(A, RK, undefined, sources(log({ note: "x", mediaType: "movie" }))),
  buildNotePreview(A, RK, "abcdefghijklmnop", sources(log({ note: "x" }))), // an older version's card URL
  buildNotePreview(A, RK, undefined, sources(log({ note: "x" }), { cid: null })),
]);
check("friends-only / private / blank / missing / movie / older version / no CID: all the same null", outcomes.every((o) => o === null), outcomes);

console.log("reads only the index and caches (source)");
const read = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const data = read("src/lib/preview/data.ts");
const wire = data.slice(data.indexOf("async function notePreview"), data.indexOf("function keyOf"));
check("wired to the cache-only TMDB reads", /getShowDetailCachedOnly\(id\)/.test(wire) && /getSeasonEpisodesCachedOnly\(id, season\)/.test(wire) && !/Shared|ForPreview|getShowDetail\(/.test(wire));
const note = read("src/lib/preview/note.ts");
check("no PDS reads, no network profile fetches, no handle resolution", !/getPublicRecord|listPublicRecords|resolveActor|profilesFor|fetch\(/.test(note) && !/getPublicRecord|resolveActor|profilesFor/.test(wire));
const cache = read("src/lib/tmdbCache/cache.ts");
const co = cache.slice(cache.indexOf("if (memoOpts.cacheOnly)"), cache.indexOf("if (hot) {", cache.indexOf("if (memoOpts.cacheOnly)")));
check("TMDB cacheOnly: memory, else disk, else throw — no load(), no refresh", /throw new TmdbNotCached\(\)/.test(co) && !/load\(|refresh|fetchNet/.test(co));
check("notes are never remembered as missing (made public later shows at once)", /if \(t\.kind === "note"\) return notePreview/.test(data));

console.log("card route and page (source)");
const server = read("src/lib/preview/server.ts");
check("card route: the note is rechecked before any cache hit is served", server.indexOf('const noteData = target.kind === "note" ? await loadPreview(target) : null;') > 0 && server.indexOf("noteData") < server.indexOf("const hit = cache.get(key, maxAge)"));
check("card route: a note card is cached an hour, never stale; no card → short generic", /const NOTE_CARD = "public, max-age=3600, s-maxage=3600";/.test(server) && /MISSING_NOTE = "public, max-age=300, s-maxage=300"/.test(server));
const page = read("src/app/note/[author]/[rkey]/page.tsx");
check("signed in: the real note page (requireAgent), unchanged", /requireAgent\(\)/.test(page));

console.log(failures ? `\n${failures} failure(s)` : "\nall ok");
process.exit(failures ? 1 : 0);
