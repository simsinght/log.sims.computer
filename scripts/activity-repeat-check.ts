/**
 * The home Activity row's neighbours (src/lib/friends/feed.ts mergeRowCards,
 * spreadImages): a person's run of a show and their favorite of one of its
 * episodes, side by side, are one card (a Watchlist add never merges into
 * either); two runs of one show by one person
 * side by side are one card; no two neighbouring cards show the same picture
 * when either has another. Made-up data only. Run with
 * `node scripts/activity-repeat-check.ts` (Node >= 22.18).
 */
import {
  collapseFriendsItems,
  imageChoices,
  mergeRowCards,
  spreadImages,
  withImage,
  type FriendLog,
  type RowFavoriteCard,
  type RowLogCard,
} from "../src/lib/friends/feed.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const HOUR = 3600_000;
const T0 = Date.parse("2026-12-19T21:00:00Z");
const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const SLOW = 95396;
const BOBS = 32726;

const img = (s: string) => `https://image.tmdb.org/t/p/w780/${s}.jpg`;
type Art = { stillUrl: string | null; backdropUrl: string | null; posterUrl: string | null };
type Log = RowLogCard & Art & { key: string; season: number; episode: number; altStillUrls: string[] };
type Fav = RowFavoriteCard & { key: string; subject: Art & { season: number | null; episode: number | null } };
type Card = Log | Fav;

const flags = (o: Partial<RowLogCard["flags"]> = {}) => ({ note: false, rewatch: false, heart: false, ...o });

// The owner's screenshot: person A logged Slow Horses S2E1 and S2E2 (a note
// on one, so the note mark; and they favorited S2E2, so the heart), then
// favorited S2E2 (its own card), and earlier logged Bob's Burgers S16E15.
const run: Log = {
  kind: "log",
  did: A,
  tmdbId: SLOW,
  key: `${A}/r2`,
  season: 2,
  episode: 2,
  episodes: 2,
  createdMs: T0 - 1 * HOUR,
  members: [
    { rkey: "r2", season: 2, episode: 2 },
    { rkey: "r1", season: 2, episode: 1 },
  ],
  flags: flags({ note: true, heart: true }),
  stillUrl: img("slow-s2e2"),
  altStillUrls: [img("slow-s2e1")],
  backdropUrl: img("slow-backdrop"),
  posterUrl: img("slow-poster"),
};
const fav: Fav = {
  kind: "favorite",
  did: A,
  key: `${A}/e/f1`,
  createdMs: T0 - 1 * HOUR + 60_000,
  count: 1,
  shows: [SLOW],
  subject: { season: 2, episode: 2, stillUrl: img("slow-s2e2"), backdropUrl: img("slow-backdrop"), posterUrl: img("slow-poster") },
};
const bobs: Log = {
  kind: "log",
  did: A,
  tmdbId: BOBS,
  key: `${A}/r0`,
  season: 16,
  episode: 15,
  episodes: 1,
  createdMs: T0 - 3 * HOUR,
  members: [{ rkey: "r0", season: 16, episode: 15 }],
  flags: flags(),
  stillUrl: img("bobs-s16e15"),
  altStillUrls: [],
  backdropUrl: img("bobs-backdrop"),
  posterUrl: img("bobs-poster"),
};

console.log("merge: a run and a favorite of one of its episodes");
{
  const row = mergeRowCards<Card>([fav, run, bobs]);
  check("three cards become two", row.length === 2, row.map((c) => c.kind));
  const first = row[0] as Log;
  check("the merged card is the log run", first.kind === "log" && first.key === run.key && first.episodes === 2);
  check("it keeps the note and heart marks", first.flags.note && first.flags.heart);
  check("it takes the newer time (stays where the pair was)", first.createdMs === fav.createdMs);
  check("the other show stays its own card", row[1].kind === "log" && (row[1] as Log).tmdbId === BOBS);
  // Order the other way round (the log newer than the favorite): the same.
  const later = { ...run, createdMs: fav.createdMs + 1 };
  const r2 = mergeRowCards<Card>([later, fav, bobs]);
  check("log then favorite: one card too", r2.length === 2 && r2[0].kind === "log");
  // A run without a heart takes it from the favorite it absorbs.
  const r3 = mergeRowCards<Card>([fav, { ...run, flags: flags() }]);
  check("the heart comes from the favorite", r3.length === 1 && (r3[0] as Log).flags.heart);
}

console.log("merge: what stays apart");
{
  const otherPerson = { ...fav, did: B, key: `${B}/e/f1` };
  check("another person's favorite of the same episode stays", mergeRowCards<Card>([otherPerson, run]).length === 2);
  const mixed = { ...fav, count: 2, shows: [SLOW, BOBS] };
  check("a favorite card of several shows stays", mergeRowCards<Card>([mixed, run]).length === 2);
  const between = { ...bobs, createdMs: fav.createdMs - 1 };
  check("not neighbours (another show between): no merge", mergeRowCards<Card>([fav, between, run]).length === 3);
}

console.log("merge: Watchlist adds (their own cards, like favorites)");
{
  const add: Fav = { ...fav, kind: "watchlist", key: `${A}/e/w1`, subject: { ...fav.subject, season: null, episode: null } };
  check("an add next to a log of the same show stays its own card (no heart)", mergeRowCards<Card>([add, { ...run, flags: flags() }]).length === 2);
  const r = mergeRowCards<Card>([{ ...run, flags: flags() }, add]);
  check("...either order", r.length === 2 && !(r[0] as Log).flags.heart);
  check("an add next to a favorite of the same show stays its own card", mergeRowCards<Card>([add, fav]).length === 2 && mergeRowCards<Card>([fav, add]).length === 2);
  const older = { ...add, key: `${A}/e/w0`, createdMs: add.createdMs - HOUR };
  const two = mergeRowCards<Card>([add, older]);
  check("two adds of one show by one person: one card, counts added, the newer time", two.length === 1 && two[0].kind === "watchlist" && (two[0] as Fav).count === 2 && two[0].createdMs === add.createdMs);
  check("another person's add stays", mergeRowCards<Card>([add, { ...older, did: B }]).length === 2);
}

console.log("merge: two runs of one show by one person, a day apart");
{
  // collapseFriendsItems splits a person's logs of a show more than a day apart.
  const L = (rkey: string, ep: number, t: number): FriendLog => ({ did: A, rkey, tmdbId: SLOW, season: 2, episode: ep, createdMs: t });
  const items = collapseFriendsItems([L("r4", 4, T0), L("r3", 3, T0 - HOUR), L("r2", 2, T0 - 30 * HOUR), L("r1", 1, T0 - 31 * HOUR)]);
  check("the collapse rule makes two runs", items.length === 2 && items[0].episodes === 2 && items[1].episodes === 2);
  const cards: Card[] = items.map((it, i) => ({
    ...it,
    kind: "log" as const,
    members: it.members ?? [],
    flags: flags(i === 1 ? { rewatch: true } : {}),
    stillUrl: img(`slow-s2e${it.episode}`),
    altStillUrls: [],
    backdropUrl: img("slow-backdrop"),
    posterUrl: img("slow-poster"),
  }));
  const row = mergeRowCards(cards);
  const one = row[0] as Log;
  check("side by side in the row: one card", row.length === 1);
  check("counting every episode", one.episodes === 4, one.episodes);
  check("the newest episode leads", one.episode === 4 && one.key === items[0].key);
  check("a mark on either is kept", one.flags.rewatch);
  check("all members kept (for the glyphs/anchor)", (one.members ?? []).length === 4);
  // The same episode logged twice (a rewatch) counts once.
  const dup = mergeRowCards<Card>([
    { ...run, members: [{ rkey: "x2", season: 2, episode: 2 }], episodes: 1 },
    { ...run, createdMs: run.createdMs - 40 * HOUR, members: [{ rkey: "x1", season: 2, episode: 2 }], episodes: 1 },
  ]);
  check("a re-logged episode counts once", dup.length === 1 && (dup[0] as Log).episodes === 1);
}

console.log("pictures: no two neighbours share one");
{
  const pics = (row: Card[]) => {
    const art = (c: Card) => (c.kind === "log" ? c : c.subject);
    const chosen = spreadImages(
      row.map((c) => imageChoices(art(c), c.kind === "log" ? c.altStillUrls : [])),
      row.map((c) => c.kind === "log" && c.episodes === 1),
    );
    return row.map((c, i) => {
      const a = withImage(art(c), chosen[i]);
      return a.stillUrl ?? a.backdropUrl ?? a.posterUrl;
    });
  };
  // Unmerged (another person's favorite of the episode, beside A's single log of it).
  const single: Log = { ...run, episodes: 1, members: [{ rkey: "r2", season: 2, episode: 2 }], altStillUrls: [] };
  const otherFav: Fav = { ...fav, did: B };
  const p1 = pics([otherFav, single]);
  check("the single episode keeps its own still", p1[1] === img("slow-s2e2"), p1);
  check("the favorite next to it gives way (the backdrop)", p1[0] === img("slow-backdrop"), p1);
  // A run beside a single log of its newest episode: the run uses another member's still.
  const p2 = pics([run, { ...single, did: B }]);
  check("a run gives way to another member's still", p2[0] === img("slow-s2e1") && p2[1] === img("slow-s2e2"), p2);
  // Two people's single logs of the same episode: the second shows the backdrop.
  const p3 = pics([single, { ...single, did: B }]);
  check("two single logs of one episode: different pictures", p3[0] !== p3[1] && p3[0] === img("slow-s2e2"), p3);
  // No still at all on either (both fall back to the backdrop): one shows the poster.
  const bare = { ...single, stillUrl: null };
  const p4 = pics([bare, { ...bare, did: B }]);
  check("both on the backdrop: one moves to the poster", p4[0] !== p4[1], p4);
  // Nothing else to show: left as is (never blank).
  const only = { ...single, stillUrl: null, backdropUrl: null };
  const p5 = pics([only, { ...only, did: B }]);
  check("no alternative: both keep the one picture", p5[0] === img("slow-poster") && p5[1] === img("slow-poster"), p5);
  // A change never creates a repeat with the card on the other side.
  const p6 = pics([single, { ...single, did: B }, { ...bare, did: A, tmdbId: SLOW }]);
  check("no repeat anywhere along the row", p6.every((u, i) => i === 0 || u !== p6[i - 1]), p6);
  // Different pictures already: untouched.
  const p7 = pics([run, bobs]);
  check("different pictures stay as they are", p7[0] === img("slow-s2e2") && p7[1] === img("bobs-s16e15"), p7);
}

console.log("pictures: withImage");
{
  const a = { stillUrl: "s", backdropUrl: "b", posterUrl: "p" };
  check("still chosen: unchanged", withImage(a, "s") === a);
  check("backdrop chosen: no still", JSON.stringify(withImage(a, "b")) === JSON.stringify({ stillUrl: null, backdropUrl: "b", posterUrl: "p" }));
  check("poster chosen: poster only", JSON.stringify(withImage(a, "p")) === JSON.stringify({ stillUrl: null, backdropUrl: null, posterUrl: "p" }));
  check("another still chosen: it", withImage(a, "s2").stillUrl === "s2");
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall activity-repeat checks passed");
