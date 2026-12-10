// What tvlog says about itself to someone who isn't signed in: the landing
// page, the manifest, and link previews (root layout metadata). The social
// card image (public/og/tvlog-card.png) draws TAGLINE too, pre-outlined: change
// it there with scripts/outline-og-text.py + scripts/build-icons.mjs.
export const TAGLINE = "Log what you watch.";

/** The longer sentence link previews show (≤ 150 chars). */
export const DESCRIPTION =
  "Track the TV you watch, episode by episode, and see what your friends are watching.";

/**
 * The generic link-preview card (public/og/tvlog-card.png): the root
 * layout's og:image, and what a page without a per-page preview (or whose
 * preview can't be looked up) shows.
 */
export const DEFAULT_CARD = {
  url: "/og/tvlog-card.png",
  width: 1200,
  height: 630,
  alt: `tvlog: a line drawing of a little TV on a log, and the line “${TAGLINE}”`,
  type: "image/png",
};
