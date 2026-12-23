// "Oct 14, 1993" for a TMDB YYYY-MM-DD air date. Formatted in UTC so the
// server render and the client hydration always agree.
function formatAirDate(airDate: string | null): string | null {
  if (!airDate || !/^\d{4}-\d{2}-\d{2}$/.test(airDate)) return null;
  return new Date(`${airDate}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

// The air-date line for an episode: "Oct 14, 1993", "Airs Dec 25, 2026" for
// one still to come, or "Air date TBA". `today` is YYYY-MM-DD, passed in by the
// server page so every row agrees on it.
export function airDateLabel(airDate: string | null, today: string): string {
  const formatted = formatAirDate(airDate);
  if (!formatted || !airDate) return "Air date TBA";
  return airDate > today ? `Airs ${formatted}` : formatted;
}

export function formatRuntime(minutes: number | null): string | null {
  if (!minutes) return null;
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

// An episode row's dim line: "Jun 18, 2025 · 24 min", the same parts as the
// episode page. Without an air date it is just the runtime ("24 min"); with
// neither it falls back to airDateLabel's "Air date TBA".
export function episodeMetaLabel(
  airDate: string | null,
  runtime: number | null,
  today: string,
): string {
  const length = formatRuntime(runtime);
  if (!formatAirDate(airDate) && length) return length;
  return [airDateLabel(airDate, today), length].filter(Boolean).join(" · ");
}

// "SB" for "Sara Boustany": a person's initials, for a tile when TMDB has no
// photo of them.
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const last = parts.length > 1 ? parts[parts.length - 1][0] : "";
  return (parts[0][0] + last).toUpperCase();
}

/** "now", "5m", "3h" today-ish; then "Dec 7" (and the year when it isn't this one). */
export function shortAgo(ms: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - ms) / 60000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)}h`;
  const d = new Date(ms);
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}),
  });
}

/** "1 episode", "3 episodes": the count and the noun with a plain "s" past one. */
export function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * "about 12 minutes", "about 3 hours", "about 2 days" (rate-limit waits:
 * src/lib/atproto/writeBudget.ts, the Settings import card).
 */
export function aboutDuration(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  if (min === 1) return "about a minute";
  if (min < 90) return `about ${min} minutes`;
  const hours = Math.round(min / 60);
  if (hours < 36) return `about ${hours} hours`;
  return `about ${Math.round(hours / 24)} days`;
}
