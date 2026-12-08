// Watched-state markers shared by the season list, episode rows and the
// episode page (moved here from ShowSeasons unchanged). No "use client": these
// render from server and client components alike.

export function CheckIcon({ className }: { className: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

// "<n> of <m> watched", a green check + "Watched" when every episode is, and
// nothing at all when none are.
export function SeasonProgress({
  watchedCount,
  episodeCount,
}: {
  watchedCount: number;
  episodeCount: number;
}) {
  if (episodeCount <= 0 || watchedCount <= 0) return null;
  if (watchedCount >= episodeCount) {
    return (
      <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-green-400">
        <CheckIcon className="h-3.5 w-3.5" />
        Watched
      </span>
    );
  }
  return (
    <span className="shrink-0 text-xs text-gray-400">
      {watchedCount} of {episodeCount} watched
    </span>
  );
}

// A "+" stroke glyph (two strokes, round caps).
export function PlusIcon({
  className,
  strokeWidth = 2,
}: {
  className: string;
  strokeWidth?: number;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M12 4v16M4 12h16" />
    </svg>
  );
}

// How the log "+" is drawn in episode rows: a bare plus, or a plus in a
// 28px circle — a thin dim ring, or a solid white disc. One switch for all.
// (The episode page has its own, wider control: LogPill below.)
export type LogPlusVariant = "plain" | "ring" | "disc";
export const LOG_PLUS_VARIANT: LogPlusVariant = "plain";

// The visible "+" of an episode row's log control. Decorative: the enclosing
// button carries the accessible name.
export function LogPlus({
  variant = LOG_PLUS_VARIANT,
}: {
  variant?: LogPlusVariant;
}) {
  if (variant === "plain") {
    return <PlusIcon className="block h-5 w-5 shrink-0 text-[#ededed]" />;
  }
  return (
    <span
      aria-hidden="true"
      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
        variant === "disc"
          ? "bg-white text-black"
          : "text-[#ededed] shadow-[inset_0_0_0_1.5px_rgb(75_85_99)]"
      }`}
    >
      <PlusIcon className="block h-4 w-4" />
    </span>
  );
}

// The negative-margin padding that grows a LogPlus to a >= 44px tap target
// without taking layout space (20px plus, 28px circle).
export function logPlusPad(variant = LOG_PLUS_VARIANT) {
  return variant === "plain" ? "-m-3 p-3" : "-m-2 p-2";
}

// The log entry point in an episode row: just the "+" (this is a TV log; a
// "+" adds to it). The accessible name stays "Log S1E2".
export function LogControl({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Log ${label}`}
      className={`block shrink-0 transition-opacity hover:opacity-80 active:opacity-50 ${logPlusPad()}`}
    >
      <LogPlus />
    </button>
  );
}

// The episode page's log control: a solid white pill with a dark "+" in it,
// the same for a watched and an unwatched episode (a watched one gets the
// green "✓ Watched" above it, on the breadcrumb's line). Decorative: the enclosing button carries the accessible name and
// the pressed state (`group`). Keep LOG_PILL_WIDTH in step with the class.
export const LOG_PILL_WIDTH = 56;

// The episode page's header icons beside the pill (EpisodeTitleRow): Share
// alone, or the heart and Share side by side (22px each, gap-4). Here, not
// in the client component, so the server page's placement guess can use it.
export function iconsFootprint(withHeart: boolean): number {
  return withHeart ? 22 * 2 + 16 : 22;
}
export function LogPill() {
  return (
    <span
      aria-hidden="true"
      className="flex h-8 w-14 shrink-0 items-center justify-center rounded-full bg-white text-black transition-colors group-hover:bg-gray-200 group-active:bg-gray-400"
    >
      <PlusIcon className="block h-[18px] w-[18px]" strokeWidth={2.5} />
    </span>
  );
}

export function episodeKey(season: number, episode: number): string {
  return `${season}-${episode}`;
}
