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
export function PlusIcon({ className }: { className: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M12 4v16M4 12h16" />
    </svg>
  );
}

// How the log "+" is drawn everywhere (episode rows, the episode page): a
// bare plus, or a plus in a 28px circle — a thin dim ring, or a solid white
// disc (the old white "Log" pill's language, shrunk). One switch for all.
export type LogPlusVariant = "plain" | "ring" | "disc";
export const LOG_PLUS_VARIANT: LogPlusVariant = "plain";

// The visible "+" of a log control, sized for an episode row or (a little
// larger, it being the page's primary action) the episode page. Decorative:
// the enclosing button carries the accessible name.
export function LogPlus({
  large = false,
  variant = LOG_PLUS_VARIANT,
}: {
  large?: boolean;
  variant?: LogPlusVariant;
}) {
  if (variant === "plain") {
    return (
      <PlusIcon
        className={`block shrink-0 text-[#ededed] ${large ? "h-6 w-6" : "h-5 w-5"}`}
      />
    );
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
// without taking layout space (20px row plus, 24px page plus, 28px circle).
export function logPlusPad(large: boolean, variant = LOG_PLUS_VARIANT) {
  if (variant !== "plain") return "-m-2 p-2";
  return large ? "-m-2.5 p-2.5" : "-m-3 p-3";
}

// The log entry point for an unwatched episode: just the "+" (this is a TV
// log; a "+" adds to it). The accessible name stays "Log S1E2".
export function LogControl({
  label,
  onClick,
  large = false,
}: {
  label: string;
  onClick: () => void;
  large?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Log ${label}`}
      className={`block shrink-0 transition-opacity hover:opacity-80 active:opacity-50 ${logPlusPad(large)}`}
    >
      <LogPlus large={large} />
    </button>
  );
}

export function episodeKey(season: number, episode: number): string {
  return `${season}-${episode}`;
}
