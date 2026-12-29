import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** The composite glyph's drawings (candidates for the show page's list control). */
export type ListMarkDesign = "a" | "b" | "c";

/**
 * The watchlist and lists in one glyph (the show page's list control):
 * the bookmark ribbon, outline or filled (`saved`: on the watchlist), with
 * list lines and a plus, or a tick (`listed`: on a custom list). Drawn in
 * the heart and star's weight (stroke 1.6; a filled ribbon 1.2 so it keeps
 * its size).
 * - "a": the ribbon at the left, two list lines at its right, the plus or
 *   tick under them.
 * - "b": the list glyph (three lines) carrying a small ribbon where the plus
 *   was; the short third line turns into the tick.
 * - "c": a larger ribbon with two list lines inside it (cut out when
 *   filled), the plus or tick at its lower right.
 */
export function ListMarkIcon({
  design,
  saved,
  listed,
  strokeWidth = 1.6,
  ...p
}: IconProps & { design: ListMarkDesign; saved: boolean; listed: boolean }) {
  const ribbonStroke = saved ? 1.2 : strokeWidth;
  const fill = saved ? "currentColor" : "none";
  if (design === "a") {
    return (
      <Svg strokeWidth={strokeWidth} {...p}>
        <path
          d="M4.6 3.75h6.3a.6.6 0 0 1 .6.6v15.3a.3.3 0 0 1-.5.23L7.75 17.4l-3.25 2.48a.3.3 0 0 1-.5-.23V4.35a.6.6 0 0 1 .6-.6Z"
          fill={fill}
          strokeWidth={ribbonStroke}
        />
        <path d="M14.25 6.5h6.5M14.25 10.75h6.5" />
        <path d={listed ? "M14 17.5l2.25 2.25L21 15" : "M17.5 14v6.5M14.25 17.25h6.5"} />
      </Svg>
    );
  }
  if (design === "b") {
    return (
      <Svg strokeWidth={strokeWidth} {...p}>
        <path d="M3.5 6.5h13M3.5 11.5h13" />
        <path d={listed ? "M3.5 16.75l2.25 2.25L10 14.75" : "M3.5 16.5h7.5"} />
        <path
          d="M14.6 13.75h5.3a.6.6 0 0 1 .6.6v6.55a.3.3 0 0 1-.5.23l-2.75-2.1-2.75 2.1a.3.3 0 0 1-.5-.23v-6.55a.6.6 0 0 1 .6-.6Z"
          fill={fill}
          strokeWidth={ribbonStroke}
        />
      </Svg>
    );
  }
  // "c": the ribbon with the lines inside; filled, the lines are cut out
  // in the page colour.
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path
        d="M4.6 3h9.3a.6.6 0 0 1 .6.6v16.65a.3.3 0 0 1-.5.23L9.25 17l-4.75 3.48a.3.3 0 0 1-.5-.23V3.6a.6.6 0 0 1 .6-.6Z"
        fill={fill}
        strokeWidth={ribbonStroke}
      />
      <path d="M7 7.5h4.5M7 10.75h4.5" stroke="currentColor" className={saved ? "text-background" : undefined} strokeWidth={1.6} />
      <path d={listed ? "M15.75 18l1.9 1.9L21.5 16" : "M18.75 13.5v6M15.75 16.5h6"} />
    </Svg>
  );
}
