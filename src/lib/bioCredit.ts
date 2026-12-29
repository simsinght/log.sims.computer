/**
 * TMDB biographies copied from Wikipedia carry their CC BY-SA credit inside
 * the text: a closing paragraph "Description above from the Wikipedia
 * article <Title>, licensed under CC-BY-SA, full list of contributors on
 * Wikipedia." or, less often, a "From Wikipedia, the free encyclopedia"
 * line at the start or the end. splitBioCredit takes those out so the page
 * shows the prose as prose and the credit as an attribution line under it
 * (components/WikipediaCredit). Pure; checked by scripts/bio-credit-check.ts,
 * whose header lists the variants seen in TMDB's data.
 */
import { enWikipediaUrl } from "@/lib/showLinks";

export const CC_BY_SA_URL = "https://creativecommons.org/licenses/by-sa/4.0/";

/** A Wikipedia credit; `title` is the article it names, when it names one. */
export interface BioCredit {
  title: string | null;
}

// Whitespace as TMDB has it: \s (which includes the no-break space) plus the
// zero-width characters that ride along on copied text.
const SPACE = "\\s\\u200b\\u200c\\u200d\\u2060\\ufeff";
const S = `[${SPACE}]`;
const ZW = /[​‌‍⁠﻿]/g;

// The closing credit, from "Description above" to the end of the text.
// Seen: "is from", "the Wikipedia article X," and "the Wikipedia X" (no
// "article", no comma), "CC-BY-SA" / "CC BY-SA" (any case, an optional
// version), ", full list ..." / "; full list ... is on" / ", is a full
// list ...", a missing final "Wikipedia" or full stop.
const DESCRIPTION_TAIL = new RegExp(
  [
    `Description${S}+above${S}+(?:is${S}+)?from${S}+(?:the${S}+)?(?:English${S}+)?Wikipedia`,
    `(?:${S}+article)?${S}+(?:["“]?)([^\\n]+?)(?:["”]?)`,
    `${S}*,?${S}*licen[cs]ed${S}+under${S}+(?:the${S}+)?CC[-${SPACE}]*BY[-${SPACE}]*SA(?:${S}*[\\d.]+)?`,
    `(?:${S}*[,;]?${S}*(?:is${S}+)?(?:a${S}+)?full${S}+list${S}+of${S}+contributors(?:${S}+is)?(?:${S}+(?:on|at)(?:${S}+Wikipedia)?)?)?`,
    `${S}*\\.?${S}*$`,
  ].join(""),
  "i",
);

const FREE_ENCYCLOPEDIA = `From${S}+Wikipedia${S}*,?${S}*the${S}+free${S}+encyclopedia${S}*\\.?`;
const FREE_HEAD = new RegExp(`^${S}*${FREE_ENCYCLOPEDIA}${S}*`, "i");
const FREE_TAIL = new RegExp(`(?:^|\\n)${S}*${FREE_ENCYCLOPEDIA}${S}*$`, "i");

function cleanTitle(raw: string): string | null {
  const t = raw.replace(ZW, "").replace(/\s+/g, " ").trim();
  return t || null;
}

/** The text with trailing whitespace (and zero-width characters) cut. */
function trimEnd(text: string): string {
  return text.replace(new RegExp(`${S}+$`), "");
}

/**
 * The biography without its Wikipedia credit, and the credit (null when it
 * carries none). The body is the text unchanged apart from the cut and the
 * whitespace around it; a bio that is only the credit gives an empty body.
 */
export function splitBioCredit(text: string): { body: string; credit: BioCredit | null } {
  let body = text;
  let credit: BioCredit | null = null;

  const head = body.match(FREE_HEAD);
  if (head) {
    body = body.slice(head[0].length);
    credit = { title: null };
  }
  // Each closing form at most once, either order ("… CC-BY-SA …" then
  // "From Wikipedia, the free encyclopedia" has not been seen, but costs
  // nothing to allow).
  for (let i = 0; i < 2; i++) {
    const tail = body.match(FREE_TAIL);
    if (tail) {
      body = trimEnd(body.slice(0, tail.index));
      credit = { title: credit?.title ?? null };
      continue;
    }
    const desc = body.match(DESCRIPTION_TAIL);
    // Not glued to a word before it ("…theDescription above").
    if (desc && !/[\p{L}\p{N}]$/u.test(body.slice(0, desc.index))) {
      body = trimEnd(body.slice(0, desc.index));
      credit = { title: cleanTitle(desc[1]) ?? credit?.title ?? null };
      continue;
    }
    break;
  }
  if (!credit) return { body: text, credit: null };
  return { body: body.trim(), credit };
}

/**
 * The article a credit points to: its own title, else `fallback` (the
 * person's name, for the "free encyclopedia" form, which names none), else
 * Wikipedia's front page.
 */
export function creditArticleUrl(credit: BioCredit, fallback?: string): string {
  return (
    (credit.title && enWikipediaUrl(credit.title)) ||
    (fallback && enWikipediaUrl(fallback)) ||
    "https://en.wikipedia.org/"
  );
}
