/**
 * TMDB images straight from TMDB's image CDN, never through the image
 * optimizer (each optimizer job is a sharp resize on the server): the sized
 * copies TMDB already serves, for a plain `img` whose browser picks one from
 * a srcset by the box's width and the screen's pixel ratio.
 */

/** The same TMDB image URL at another of TMDB's sizes ("w92", "w500", "h632"…). */
export function tmdbAt(url: string, size: string): string {
  return url.replace(/\/t\/p\/[a-z]\d+\//, `/t/p/${size}/`);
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
