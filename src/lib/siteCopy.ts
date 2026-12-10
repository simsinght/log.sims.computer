// What tvlog says about itself to someone who isn't signed in: the landing
// page, the manifest, and link previews (root layout metadata). The social
// card image (public/og/tvlog-card.png) draws TAGLINE too, pre-outlined: change
// it there with scripts/outline-og-text.py + scripts/build-icons.mjs.
export const TAGLINE = "Log what you watch.";

/** The longer sentence link previews show (≤ 150 chars). */
export const DESCRIPTION =
  "Track the TV you watch, episode by episode, and see what your friends are watching.";
