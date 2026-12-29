/**
 * A show's title logo straight from TMDB's image CDN, never through the
 * image optimizer (each optimizer job is a sharp resize on the server):
 * the w185 / w300 / w500 copies TMDB already serves (PNG, transparency
 * kept), for the browser to pick by the box's width and the screen's pixel
 * ratio. `url` is the logo's w500 URL (src/lib/showLogo.ts logoOf).
 */
export function logoSources(url: string): { src: string; srcSet: string } {
  const at = (size: string) => url.replace(/\/t\/p\/w500\//, `/t/p/${size}/`);
  return { src: at("w300"), srcSet: `${at("w185")} 185w, ${at("w300")} 300w, ${url} 500w` };
}
