/**
 * The words in a link preview (pure; its one import is pure too): the shell's <title> /
 * og:title, its description, and the two lines drawn on the card.
 *
 * Spoilers: an episode's or a season's preview describes the SHOW (its
 * overview), never that episode's synopsis or the season's summary. A
 * profile says who it is and nothing about what they watch.
 */
import { handleAsName } from "../displayName.ts";

export const DESCRIPTION_MAX = 150;

/** Whitespace collapsed, cut at a word boundary to `max` characters with "…". */
export function clampText(text: string, max = DESCRIPTION_MAX): string {
  const s = text.replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  const base = space > max * 0.6 ? cut.slice(0, space) : cut;
  return `${base.replace(/[\s,;:.\-–—]+$/, "")}…`;
}

/** What a preview says: page title/description, and the card's lines. */
export interface PreviewText {
  title: string;
  description: string;
  /** Large line on the card. */
  heading: string;
  /** Smaller line under it (null for none). */
  subheading: string | null;
  /** Image alt text. */
  alt: string;
}

export function showText(show: { title: string; year: string | null; overview: string }): PreviewText {
  const title = show.year ? `${show.title} (${show.year})` : show.title;
  return {
    title,
    description: clampText(show.overview),
    heading: show.title,
    subheading: show.year,
    alt: title,
  };
}

/** "Season 2", or TMDB's name for season 0 ("Specials"). */
export function seasonLabel(season: number, name?: string | null): string {
  if (season === 0) return name?.trim() || "Specials";
  return `Season ${season}`;
}

export function seasonText(
  show: { title: string; overview: string },
  season: number,
  seasonName?: string | null,
): PreviewText {
  const label = seasonLabel(season, seasonName);
  return {
    title: `${show.title} · ${label}`,
    // The show's overview: a season summary can give away earlier seasons.
    description: clampText(show.overview),
    heading: show.title,
    subheading: label,
    alt: `${show.title}, ${label}`,
  };
}

/** "S2E9" */
export function episodeCode(season: number, episode: number): string {
  return `S${season}E${episode}`;
}

export function episodeText(
  show: { title: string; overview: string },
  season: number,
  episode: number,
  episodeName: string | null,
): PreviewText {
  const code = episodeCode(season, episode);
  // TMDB's placeholder name ("Episode 9") adds nothing to the code.
  const name = episodeName?.trim() && episodeName.trim() !== `Episode ${episode}` ? episodeName.trim() : null;
  const sub = name ? `${code} · ${name}` : code;
  return {
    title: `${show.title} · ${sub}`,
    // Spoiler rule: never the episode's synopsis.
    description: clampText(show.overview),
    heading: show.title,
    subheading: sub,
    alt: `${show.title}, ${sub}`,
  };
}

/** "A, B and C" */
function joinTitles(titles: string[]): string {
  if (titles.length <= 1) return titles.join("");
  return `${titles.slice(0, -1).join(", ")} and ${titles[titles.length - 1]}`;
}

export function personText(person: { name: string; shows: { title: string }[] }): PreviewText {
  const titles = [...new Set(person.shows.map((s) => s.title.trim()).filter(Boolean))].slice(0, 3);
  return {
    title: person.name,
    description: titles.length ? clampText(`Known for ${joinTitles(titles)}`) : "",
    heading: person.name,
    subheading: titles.length ? titles.slice(0, 2).join(" · ") : null,
    alt: person.name,
  };
}

/**
 * A profile: "<name> on tvlog", described by "@handle". The name is their
 * tvlog display name, else their Bluesky display name, else the handle as a
 * name (handleAsName). The
 * same wording for any account that resolves, member or not.
 */
export function profileText(p: { name: string | null; handle: string | null }): PreviewText | null {
  const name = p.name?.trim() || handleAsName(p.handle);
  if (!name) return null;
  return {
    title: `${name} on tvlog`,
    description: p.handle ? `@${p.handle}` : "",
    heading: name,
    // No display name: the handle is already the heading.
    subheading: p.handle && name !== p.handle ? `@${p.handle}` : null,
    alt: name,
  };
}

/** How long a note's description may be (og:description); the card clamps on its own. */
export const NOTE_DESCRIPTION_MAX = 200;

/**
 * A public note: "<Name> on <Show> · S2E2" (the episode code when the log
 * names one; "Season 2" for a season), described by the note text clamped
 * at a word boundary, never the whole note. The card's heading is the show,
 * its subheading the code with the episode's title when TMDB has one.
 */
export function noteText(n: {
  name: string;
  show: string | null;
  season: number | null;
  episode: number | null;
  episodeTitle: string | null;
  text: string;
}): PreviewText {
  const show = n.show?.trim() || "a show";
  const code =
    n.season !== null && n.episode !== null
      ? episodeCode(n.season, n.episode)
      : n.season !== null
        ? seasonLabel(n.season)
        : null;
  const epTitle =
    n.episodeTitle?.trim() && n.episode !== null && n.episodeTitle.trim() !== `Episode ${n.episode}` ? n.episodeTitle.trim() : null;
  const on = code ? `${show} · ${code}` : show;
  return {
    title: `${n.name} on ${on}`,
    description: clampText(n.text, NOTE_DESCRIPTION_MAX),
    heading: show,
    subheading: code ? (epTitle ? `${code} · ${epTitle}` : code) : null,
    alt: `${n.name}'s note on ${on}`,
  };
}
