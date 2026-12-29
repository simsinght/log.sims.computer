/**
 * The person page's Wikipedia credit (src/lib/bioCredit.ts): the credit TMDB
 * leaves inside a biography comes out of the text, with the article it
 * names; prose that only mentions Wikipedia stays. No network. Run: node
 * scripts/bio-credit-check.ts.
 *
 * The variants are TMDB's own, from the biographies of 372 people (TMDB's
 * popular people, the cast and crew of its top-rated shows, ~50 named TV
 * people), Dec 2026; 123 had a credit, all of them handled:
 *   106  "\n\nDescription above from the Wikipedia article <T>, licensed
 *        under CC-BY-SA, full list of contributors on Wikipedia."
 *     4  "... from the Wikipedia <T> licensed under ..." (no "article", no comma)
 *     2  "Description above is from ...; full list of contributors is on Wikipedia."
 *     1  "Description above is from ..., full list of contributors on Wikipedia."
 *     1  "..., is a full list of contributors on Wikipedia."
 *     1  "... on Wikipedia.​" (a zero-width space after it)
 *     1  "... on Wikipedia​" (no full stop)
 *     1  "... full list of contributors on" (cut short)
 *     1  a no-break space inside the article title
 *     3  "From Wikipedia, the free encyclopedia\n\n" at the start (no title)
 *     2  "\n\nFrom Wikipedia, the free encyclopedia" at the end (no title)
 * None in the overviews of 110 shows, their 2098 seasons and the 16435
 * episodes of their first seasons, or 20 movies.
 */
import "./app-loader.ts";

const { splitBioCredit, creditArticleUrl, CC_BY_SA_URL } = await import("../src/lib/bioCredit.ts");

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`, detail === undefined ? "" : JSON.stringify(detail));
  }
}

const PROSE = "Stephen Antuan Glover (born June 18, 1988) is an American screenwriter.\n\nHe co-created Atlanta.";

function expect(name: string, input: string, body: string, title: string | null): void {
  const r = splitBioCredit(input);
  check(name, r.body === body && !!r.credit && r.credit.title === title, r);
}

console.log("closing credits");
expect(
  "the common form",
  `${PROSE}\n\nDescription above from the Wikipedia article Stephen Glover (screenwriter), licensed under CC-BY-SA, full list of contributors on Wikipedia.`,
  PROSE,
  "Stephen Glover (screenwriter)",
);
expect(
  "trailing spaces and newlines",
  `${PROSE}\n\nDescription above from the Wikipedia article Donald Glover, licensed under CC-BY-SA, full list of contributors on Wikipedia.  \n\n`,
  PROSE,
  "Donald Glover",
);
expect(
  "no full stop",
  `${PROSE}\n\nDescription above from the Wikipedia article Olivia Thirlby, licensed under CC-BY-SA, full list of contributors on Wikipedia​`,
  PROSE,
  "Olivia Thirlby",
);
expect(
  "a zero-width space after it",
  `${PROSE}\n\nDescription above from the Wikipedia article Amy Poehler, licensed under CC-BY-SA, full list of contributors on Wikipedia.​`,
  PROSE,
  "Amy Poehler",
);
expect(
  "no-break spaces in it",
  `${PROSE}\n\nDescription above from the Wikipedia article Peter Billingsley, licensed under CC-BY-SA, full list of contributors on Wikipedia.`,
  PROSE,
  "Peter Billingsley",
);
expect(
  "'is from' with a semicolon",
  `${PROSE}\n\nDescription above is from the Wikipedia article Jon Hamm, licensed under CC-BY-SA; full list of contributors is on Wikipedia.`,
  PROSE,
  "Jon Hamm",
);
expect(
  "'is from' with a comma",
  `${PROSE}\n\nDescription above is from the Wikipedia article Chris Pratt, licensed under CC-BY-SA, full list of contributors on Wikipedia.`,
  PROSE,
  "Chris Pratt",
);
expect(
  "', is a full list'",
  `${PROSE}\n\nDescription above from the Wikipedia article Kieran Culkin, licensed under CC-BY-SA, is a full list of contributors on Wikipedia.`,
  PROSE,
  "Kieran Culkin",
);
expect(
  "no 'article', no comma",
  `${PROSE}\n\nDescription above from the Wikipedia Claire Foy licensed under CC-BY-SA, full list of contributors on Wikipedia.`,
  PROSE,
  "Claire Foy",
);
expect(
  "cut short",
  `${PROSE}\n\nDescription above from the Wikipedia article Charlize Theron, licensed under CC-BY-SA, full list of contributors on`,
  PROSE,
  "Charlize Theron",
);
expect(
  "'CC BY-SA 4.0', lower case",
  `${PROSE}\n\ndescription above from the wikipedia article Rainn Wilson, licensed under cc by-sa 4.0, full list of contributors on Wikipedia.`,
  PROSE,
  "Rainn Wilson",
);
expect(
  "on the same line as the prose",
  `${PROSE} Description above from the Wikipedia article Sung Kang, licensed under CC-BY-SA, full list of contributors on Wikipedia.`,
  PROSE,
  "Sung Kang",
);
expect(
  "a comma in the title",
  `${PROSE}\n\nDescription above from the Wikipedia article Washington, D.C., licensed under CC-BY-SA, full list of contributors on Wikipedia.`,
  PROSE,
  "Washington, D.C.",
);
expect(
  "another article than the person's",
  `${PROSE}\n\nDescription above from the Wikipedia article The Duffer Brothers, licensed under CC-BY-SA, full list of contributors on Wikipedia.`,
  PROSE,
  "The Duffer Brothers",
);

console.log("\"From Wikipedia, the free encyclopedia\"");
expect("at the start", `From Wikipedia, the free encyclopedia\n\n${PROSE}`, PROSE, null);
expect("at the end", `${PROSE}​\n\nFrom Wikipedia, the free encyclopedia`, PROSE, null);
expect(
  "with a closing credit too",
  `From Wikipedia, the free encyclopedia\n\n${PROSE}\n\nDescription above from the Wikipedia article Al Pacino, licensed under CC-BY-SA, full list of contributors on Wikipedia.`,
  PROSE,
  "Al Pacino",
);

console.log("only the credit");
expect(
  "nothing left",
  "Description above from the Wikipedia article Greg Daniels, licensed under CC-BY-SA, full list of contributors on Wikipedia.",
  "",
  "Greg Daniels",
);
expect("nothing left, free encyclopedia", "\n From Wikipedia, the free encyclopedia \n", "", null);

console.log("left alone");
for (const [name, text] of [
  ["no credit", PROSE],
  ["empty", ""],
  ["Wikipedia in the prose", "She edited Wikipedia articles before acting. Description above all else: kind."],
  ["the credit mid-text", `Description above from the Wikipedia article X, licensed under CC-BY-SA, full list of contributors on Wikipedia. ${PROSE}`],
  ["'From Wikipedia' mid-text", `${PROSE}\n\nFrom Wikipedia, the free encyclopedia, she learned to read.`],
  ["glued to a word", `${PROSE}theDescription above from the Wikipedia article X, licensed under CC-BY-SA.`],
] as const) {
  const r = splitBioCredit(text);
  check(name, r.body === text && r.credit === null, r);
}

console.log("links");
check(
  "the article from its title",
  creditArticleUrl({ title: "Stephen Glover (screenwriter)" }) === "https://en.wikipedia.org/wiki/Stephen_Glover_(screenwriter)",
  creditArticleUrl({ title: "Stephen Glover (screenwriter)" }),
);
check(
  "accents and commas",
  creditArticleUrl({ title: "Zoe Saldaña, Jr." }) === "https://en.wikipedia.org/wiki/Zoe_Salda%C3%B1a,_Jr.",
  creditArticleUrl({ title: "Zoe Saldaña, Jr." }),
);
check(
  "'&' and '?' escaped",
  creditArticleUrl({ title: "Tom & Jerry?" }) === "https://en.wikipedia.org/wiki/Tom_%26_Jerry%3F",
  creditArticleUrl({ title: "Tom & Jerry?" }),
);
check(
  "no title: the person's name",
  creditArticleUrl({ title: null }, "Robert Davi") === "https://en.wikipedia.org/wiki/Robert_Davi",
);
check("no title, no name: Wikipedia itself", creditArticleUrl({ title: null }) === "https://en.wikipedia.org/");
check("an unusable title falls back", creditArticleUrl({ title: "a|b" }, "Al Pacino") === "https://en.wikipedia.org/wiki/Al_Pacino");
check("the licence", CC_BY_SA_URL === "https://creativecommons.org/licenses/by-sa/4.0/");

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall passed");
