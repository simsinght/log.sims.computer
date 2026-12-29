import type { IconProps } from "@/components/ui/icons/Svg";

// The bookmark (BookmarkIcon's ribbon) and the add-to-list glyph
// (ListAddIcon: three lines and the plus), each whole, side by side.
const RIBBON = "M6.5 3.75h11a.75.75 0 0 1 .75.75v15.6a.4.4 0 0 1-.63.33L12 16.5l-5.62 3.93a.4.4 0 0 1-.63-.33V4.5a.75.75 0 0 1 .75-.75Z";
const LIST_LINES = "M4 6.5h12M4 11.5h12M4 16.5h7";
const LIST_PLUS = "M17.5 14v6M14.5 17h6";
const LIST_TICK = "M14.25 17.25l2.25 2.25L20.75 14.5";
// The drawing is 36 x 24: the ribbon's 24-box shifted left, the list's
// right, with a little air between them.
const WIDTH = 36;
const RIBBON_X = -4.25;
const LIST_X = 14;

/**
 * The watchlist and lists in one glyph (the show page's list control):
 * the bookmark, outline or filled (`saved`: on the watchlist), then the
 * add-to-list glyph, its plus a tick when `listed` (on a custom list). The
 * heart and star's stroke (1.6; a filled ribbon 1.2 so it keeps its size).
 * `size` is the height; it is 1.5 times as wide (33 x 22 in the action row).
 */
export function ListMarkIcon({
  saved,
  listed,
  size = 22,
  strokeWidth = 1.6,
  className,
}: IconProps & { saved: boolean; listed: boolean }) {
  return (
    <svg
      width={Math.round((size * WIDTH) / 24)}
      height={size}
      viewBox={`0 0 ${WIDTH} 24`}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path
        d={RIBBON}
        transform={`translate(${RIBBON_X} 0)`}
        fill={saved ? "currentColor" : "none"}
        strokeWidth={saved ? 1.2 : strokeWidth}
      />
      <g transform={`translate(${LIST_X} 0)`}>
        <path d={LIST_LINES} />
        <path d={listed ? LIST_TICK : LIST_PLUS} />
      </g>
    </svg>
  );
}
