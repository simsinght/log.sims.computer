/**
 * TMDB images straight from TMDB's image CDN, never through the image
 * optimizer (each optimizer job is a sharp resize on the server): the sized
 * copies TMDB already serves, for a plain `img` whose browser picks one from
 * a srcset by the box's width and the screen's pixel ratio.
 */

/** A URL of TMDB's image CDN with a size segment ("w780", "h632", "original"). */
export function isTmdbImage(url: string | null | undefined): url is string {
  return !!url && /^https:\/\/image\.tmdb\.org\/t\/p\/(?:[a-z]\d+|original)\//.test(url);
}

/** The same TMDB image URL at another of TMDB's sizes ("w92", "w500", "h632"…), from any size ("original" too). */
export function tmdbAt(url: string, size: string): string {
  return url.replace(/\/t\/p\/(?:[a-z]\d+|original)\//, `/t/p/${size}/`);
}

/**
 * A show's title logo: the w185 / w300 / w500 PNGs (transparency kept).
 * `url` is the logo's w500 URL (src/lib/showLogo.ts logoOf).
 */
export function logoSources(url: string): { src: string; srcSet: string } {
  const at = (size: string) => tmdbAt(url, size);
  return { src: at("w300"), srcSet: `${at("w185")} 185w, ${at("w300")} 300w, ${url} 500w` };
}

/**
 * A small poster (a search row's 48px-wide box): TMDB's w92 / w154 / w185
 * JPEGs. With `sizes="48px"` a 1x screen takes w92 and 2x/3x take w154
 * (96 / 144 device px wanted). `url` is the poster's URL at any size.
 */
export function smallPosterSources(url: string): { src: string; srcSet: string } {
  const at = (size: string) => tmdbAt(url, size);
  return { src: at("w154"), srcSet: `${at("w92")} 92w, ${at("w154")} 154w, ${at("w185")} 185w` };
}

/**
 * A small profile photo (a search row's 48px circle). TMDB's profile sizes
 * are w45, w185 and h632; w45 is too small for a 48px box at any pixel
 * ratio, so every screen takes w185.
 */
export function smallProfileSrc(url: string): string {
  return tmdbAt(url, "w185");
}

/**
 * What a TMDB image is, for the sizes it is offered at:
 * - poster: 2:3; TMDB's poster sizes w92 · w154 · w185 · w342 · w500 · w780.
 * - wide: a 16:9 backdrop or episode still; w300 · w500 · w780 · w1280.
 *   TMDB lists w300 / w780 / w1280 for backdrops (w92 / w185 / w300 for
 *   stills), but its image server renders any of its sizes for any image
 *   (src/lib/tmdb.ts tmdbImageUrl), and w500 spares a 3x phone's small
 *   tiles and rows a w780 (twice the bytes) for 290-500 device px.
 * - profile: a 2:3 person photo; w45 · w185 · w300 · h632 (632 tall,
 *   ~421 wide). w300 (off TMDB's profile list, rendered all the same) is
 *   enough for a 96px card on a 3x phone at about half h632's bytes.
 */
export type TmdbArt = "poster" | "wide" | "profile";

const LADDERS: Record<TmdbArt, readonly (readonly [string, number])[]> = {
  poster: [["w92", 92], ["w154", 154], ["w185", 185], ["w342", 342], ["w500", 500], ["w780", 780]],
  wide: [["w300", 300], ["w500", 500], ["w780", 780], ["w1280", 1280]],
  profile: [["w45", 45], ["w185", 185], ["w300", 300], ["h632", 421]],
};
/** The `src` for a browser that ignores srcset (none the app supports). */
const FALLBACK: Record<TmdbArt, string> = { poster: "w342", wide: "w780", profile: "h632" };

/**
 * A TMDB image as a srcset of TMDB's own sized copies: with `sizes` (the
 * box's drawn width) the browser takes the smallest copy at least that many
 * device pixels wide, so a 1x, 2x and 3x screen each get a sharp image with
 * no resize on tvlog's server. `url` is the image at any size.
 */
export function tmdbSources(url: string, art: TmdbArt): { src: string; srcSet: string } {
  return {
    src: tmdbAt(url, FALLBACK[art]),
    srcSet: LADDERS[art].map(([size, w]) => `${tmdbAt(url, size)} ${w}w`).join(", "),
  };
}
