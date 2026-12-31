import { EyeIcon } from "@/components/ui/icons/EyeIcon";
import { LogPlusIcon } from "@/components/ui/icons/LogPlusIcon";

// Watched-state markers shared by the season list, episode rows and the
// episode page (moved here from ShowSeasons unchanged). No "use client": these
// render from server and client components alike.

/**
 * The watched state as a mark: a green eye, labelled "Watched" (the show
 * page's year line, season rows and list, episode rows and pages). Sized by
 * `className` to its line.
 */
export function WatchedEye({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <span role="img" aria-label="Watched" className="inline-flex shrink-0 items-center text-green-400">
      <EyeIcon className={className} />
    </span>
  );
}

/**
 * A watched row's right-hand mark: the green eye over a small grey date (or
 * an empty line of the same height, so eyes line up row to row). Two plain
 * lines for a flex column whose bottom meets the row text's bottom: the
 * episode rows (first watched, src/components/EpisodeList.tsx) and the show
 * page's season list (finished, src/components/SeasonList.tsx).
 */
export function EyeOverDate({ children }: { children?: React.ReactNode }) {
  return (
    <>
      <span className="flex h-[1.203125rem] items-center">
        <WatchedEye className="h-4 w-4" />
      </span>
      <span className="mt-0.5 h-4 whitespace-nowrap text-xs text-gray-500">{children}</span>
    </>
  );
}

// "<n> of <m> watched", the green eye (WatchedEye) when every episode is, and
// nothing at all when none are. Both callers pass the season's aired
// episodes as `episodeCount` (src/lib/showLog.ts airedEpisodeCounts on the
// show page, the episodes' air dates on the season page).
export function SeasonProgress({
  watchedCount,
  episodeCount,
  shownTotal,
  word = false,
}: {
  watchedCount: number;
  episodeCount: number;
  // The episode count already shown beside it ("7 episodes"): when it is
  // episodeCount, the partial text drops "of 7" ("2 watched"). A season
  // still airing (aired fewer than shown) keeps "2 of 5 watched".
  shownTotal?: number;
  // The eye with a grey "Watched" after it (the show page's season poster
  // cards, where the eye alone under the caption looked stranded), or with
  // this in its place (the cards' finish date).
  word?: boolean | React.ReactNode;
}) {
  if (episodeCount <= 0 || watchedCount <= 0) return null;
  if (watchedCount >= episodeCount) {
    if (!word) return <WatchedEye className="h-4 w-4" />;
    return (
      <span className="flex shrink-0 items-center gap-1 text-xs text-gray-400">
        <WatchedEye className="h-4 w-4" />
        {word === true ? "Watched" : word}
      </span>
    );
  }
  return (
    <span className="shrink-0 text-xs text-gray-400">
      {shownTotal === episodeCount ? `${watchedCount} watched` : `${watchedCount} of ${episodeCount} watched`}
    </span>
  );
}

// How the log "+" is drawn in episode rows: a bare plus, or a plus in a
// 28px circle — a thin dim ring, or a solid white disc. One switch for all.
// (The episode page has its own, wider control: LogPill below.)
type LogPlusVariant = "plain" | "ring" | "disc";
const LOG_PLUS_VARIANT: LogPlusVariant = "plain";

// The visible "+" of an episode row's log control. Decorative: the enclosing
// button carries the accessible name.
function LogPlus({
  variant = LOG_PLUS_VARIANT,
}: {
  variant?: LogPlusVariant;
}) {
  if (variant === "plain") {
    return <LogPlusIcon className="block h-5 w-5 shrink-0 text-foreground" />;
  }
  return (
    <span
      aria-hidden="true"
      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
        variant === "disc"
          ? "bg-white text-black"
          : "text-foreground shadow-[inset_0_0_0_1.5px_rgb(75_85_99)]"
      }`}
    >
      <LogPlusIcon className="block h-4 w-4" />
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

// The episode page's header icon beside the pill (EpisodeTitleRow): the
// heart (22px) when signed in, nothing signed out (Share is on the hero).
// Here, not in the client component, so the server page's placement guess
// can use it.
export function iconsFootprint(withHeart: boolean): number {
  return withHeart ? 22 : 0;
}
export function LogPill() {
  return (
    <span
      aria-hidden="true"
      className="flex h-8 w-14 shrink-0 items-center justify-center rounded-full bg-white text-black transition-colors group-hover:bg-gray-200 group-active:bg-gray-400"
    >
      <LogPlusIcon className="block h-[18px] w-[18px]" strokeWidth={2.5} />
    </span>
  );
}

export function episodeKey(season: number, episode: number): string {
  return `${season}-${episode}`;
}
