/**
 * "Today" for aired / unaired decisions on the server: the UTC date,
 * "YYYY-MM-DD", compared as a string with TMDB air dates (also YYYY-MM-DD).
 *
 * One rule, one place. Every server-side "has this episode aired?" (show,
 * season and episode pages, the catch-up route, Next up, the Activity row's
 * finished seasons) reads it here, so they always agree with each other.
 * The server can't know the viewer's zone (a page is server-rendered, reused
 * from the client router for 5 minutes and saved by the service worker), so
 * near midnight it can be a day off the viewer's own date: up to a day ahead
 * west of UTC in the evening, a day behind east of UTC in the morning.
 *
 * The client side only ever guards against the future in the viewer's own
 * zone: the date pickers' "Air date" is never after the local today
 * (watchDate.airDateNoon), so an episode the server already counts as aired
 * may not offer its air date for a few hours, but no watch is ever dated in
 * the future. See docs/decisions.md ("Today" is the server's UTC date).
 *
 * Pure, no imports.
 */
export function airedToday(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}
