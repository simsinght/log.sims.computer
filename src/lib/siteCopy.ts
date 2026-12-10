// What tvlog says about itself to someone who isn't signed in: the landing
// page, the manifest, and link previews (root layout metadata). The social
// card image (public/og/tvlog-card.png) draws TAGLINE too, pre-outlined: change
// it there with scripts/outline-og-text.py + scripts/build-icons.mjs.
export const TAGLINE = "Log what you watch. Keep it yours.";

/** The longer sentence link previews show (≤ 150 chars). */
export const DESCRIPTION =
  "A personal TV log: track shows episode by episode, with your history kept in your own atproto account.";
