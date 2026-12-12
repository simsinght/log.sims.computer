// Offline check for log sheet drafts (src/lib/logDraft.ts): save / restore,
// expiry, per account, per episode and per log, clearing (one, one
// account's, everything at sign-out), the edit sheet's base, and the
// sign-in return marker. A Map-backed Storage stands in for localStorage.
// Run: node scripts/log-draft-check.mjs
await import("./app-loader.ts");
const D = await import("../src/lib/logDraft.ts");

let failed = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(got)}${ok ? "" : `  want ${JSON.stringify(want)}`}`);
}

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
    _keys: () => [...m.keys()],
  };
}

const A = "did:plc:alice";
const B = "did:plc:bob";
const ep = { tmdbId: 1396, season: 1, episode: 3 };
const draft = (over = {}) => ({
  note: "A note in progress",
  chips: ["at-home"],
  tagDraft: "",
  dateSet: false,
  date: "2026-12-11T20:00:00.000Z",
  precision: "day",
  undated: false,
  visibility: "friends",
  catchUp: false,
  expanded: true,
  ...over,
});
const t0 = Date.UTC(2026, 11, 11, 20);

// --- save / restore --------------------------------------------------------
{
  const s = memoryStorage();
  const k = D.draftKey(A, ep);
  D.saveDraft(s, k, draft(), t0);
  const back = D.loadDraft(s, k, t0 + 60_000);
  eq("restores what was saved", back && { ...back, savedAt: undefined }, { ...draft(), savedAt: undefined });
  eq("keys differ per account", D.draftKey(A, ep) === D.draftKey(B, ep), false);
  eq("…per episode", D.draftKey(A, ep) === D.draftKey(A, { ...ep, episode: 4 }), false);
  eq("…and the edit sheet's per log", D.draftKey(A, { ...ep, rkey: "3abc" }) === D.draftKey(A, ep), false);
  eq("another account sees nothing", D.loadDraft(s, D.draftKey(B, ep), t0), null);
  eq("the key carries no note text", k.includes("note in progress"), false);
}

// --- expiry --------------------------------------------------------------------
{
  const s = memoryStorage();
  const k = D.draftKey(A, ep);
  D.saveDraft(s, k, draft(), t0);
  eq("kept for 7 days", D.loadDraft(s, k, t0 + D.DRAFT_TTL_MS - 1) !== null, true);
  eq("gone after 7 days", D.loadDraft(s, k, t0 + D.DRAFT_TTL_MS + 1), null);
  eq("…and removed from storage", s.length, 0);
  D.saveDraft(s, D.draftKey(A, ep), draft(), t0);
  D.saveDraft(s, D.draftKey(B, ep), draft(), t0 + D.DRAFT_TTL_MS);
  D.sweepDrafts(s, t0 + D.DRAFT_TTL_MS + 10);
  eq("a sweep drops only expired drafts", s._keys().map((k) => k.includes(B)), [true]);
  s.setItem(D.draftKey(A, ep), "{not json");
  eq("a corrupt entry reads as none and is dropped", [D.loadDraft(s, D.draftKey(A, ep), t0), s.getItem(D.draftKey(A, ep))], [null, null]);
}

// --- empty and clearing ---------------------------------------------------------
{
  eq("nothing written: empty", D.isEmptyDraft(draft({ note: " ", chips: [], tagDraft: "", dateSet: false, catchUp: false })), true);
  eq("a tag alone is worth keeping", D.isEmptyDraft(draft({ note: "", chips: ["x"] })), false);
  eq("a picked date alone is worth keeping", D.isEmptyDraft(draft({ note: "", chips: [], dateSet: true })), false);
  const s = memoryStorage();
  D.saveDraft(s, D.draftKey(A, ep), draft(), t0);
  D.saveDraft(s, D.draftKey(A, { ...ep, episode: 4 }), draft(), t0);
  D.saveDraft(s, D.draftKey(B, ep), draft(), t0);
  D.markReturn(s, A, { path: "/show/1396", target: { tmdbId: 1396 } }, t0);
  s.setItem("unrelated", "1");
  D.clearDraft(s, D.draftKey(A, ep));
  eq("clearing one draft (a successful log)", D.loadDraft(s, D.draftKey(A, ep), t0), null);
  D.clearAllDrafts(s, A);
  eq("clearing one account's drafts and return marker", s._keys().sort(), [D.draftKey(B, ep), "unrelated"].sort());
  D.clearAllDrafts(s);
  eq("sign-out clears every draft, leaves other keys", s._keys(), ["unrelated"]);
}

// --- the edit sheet's base ------------------------------------------------------
{
  const w = { rkey: "3abc", watchedAt: "2024-09-08T07:00:00.000Z", watchedAtPrecision: "day", tags: ["b", "a"], note: "n", noteFriends: true };
  eq("same log, same base (tag order aside)", D.editBase(w) === D.editBase({ ...w, tags: ["a", "b"] }), true);
  eq("a changed note changes the base", D.editBase(w) === D.editBase({ ...w, note: "m" }), false);
  eq("a moved note (friends -> public) changes the base", D.editBase(w) === D.editBase({ ...w, noteFriends: false }), false);
  eq("a changed date changes the base", D.editBase(w) === D.editBase({ ...w, watchedAt: "2024-09-09T07:00:00.000Z" }), false);
}

// --- the sign-in return marker ---------------------------------------------------
{
  const s = memoryStorage();
  const target = { tmdbId: 1396, season: 1, episode: 3, title: "Breaking Bad" };
  D.markReturn(s, A, { path: "/show/1396/season/1/episode/3", target, rkey: "3abc" }, t0);
  eq("another page: nothing (marker kept)", D.takeReturn(s, A, "/", t0 + 1000), null);
  eq("another account: nothing", D.takeReturn(s, B, "/show/1396/season/1/episode/3", t0 + 1000), null);
  const r = D.takeReturn(s, A, "/show/1396/season/1/episode/3", t0 + 5 * 60_000);
  eq("back on the page: reopen with target and log", r && [r.target.title, r.rkey], ["Breaking Bad", "3abc"]);
  eq("…used once", D.takeReturn(s, A, "/show/1396/season/1/episode/3", t0 + 5 * 60_000), null);
  D.markReturn(s, A, { path: "/x", target }, t0);
  eq("a stale marker (past 30 min) is dropped", D.takeReturn(s, A, "/x", t0 + D.RETURN_TTL_MS + 1), null);
}

// --- asking before discarding a note ------------------------------------------
{
  const ask = D.needsDiscardConfirm;
  eq("empty: no", ask(""), false);
  eq("three words: no", ask("so much fun"), false);
  eq("four words: yes", ask("omg that was fun"), true);
  eq("spaces around don't count as words", ask("   fun   fun   "), false);
  eq("a long word or two (with a space) under 4 words: no", ask("supercalifragilistic expialidocious"), false);
  eq("no spaces, 19 characters: no", ask("面白かった面白かった面白かった面白かっ"), false);
  eq("no spaces, 20 characters: yes", ask("面白かった面白かった面白かった面白かった"), true);
  eq("edit sheet: unchanged note: no", ask("the same saved note here", "the same saved note here"), false);
  eq("edit sheet: changed by trailing space only: no", ask("the same saved note here  ", "the same saved note here"), false);
  eq("edit sheet: changed note of 4+ words: yes", ask("the same saved note, edited", "the same saved note here"), true);
  eq("emoji graphemes count once", ask("👨‍👩‍👧‍👦".repeat(19)), false);
}

// --- storage that throws (private mode, full) ------------------------------------
{
  const bad = { getItem() { throw new Error("no") }, setItem() { throw new Error("no") }, removeItem() { throw new Error("no") }, key() { throw new Error("no") }, get length() { throw new Error("no") } };
  let threw = false;
  try {
    D.saveDraft(bad, "k", draft(), t0); D.loadDraft(bad, "k", t0); D.clearAllDrafts(bad); D.sweepDrafts(bad, t0);
    D.markReturn(bad, A, { path: "/", target: {} }, t0); D.takeReturn(bad, A, "/", t0);
  } catch { threw = true; }
  eq("blocked storage never throws", threw, false);
}

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nall passed");
