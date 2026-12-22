import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** Bookmark (the watchlist): outline, or filled when the thing is on it (a lighter stroke so it keeps its size). */
export function BookmarkIcon({
  filled = false,
  strokeWidth = filled ? 1.2 : 2,
  ...p
}: IconProps & { filled?: boolean }) {
  return (
    <Svg strokeWidth={strokeWidth} fill={filled ? "currentColor" : "none"} {...p}>
      <path d="M6.5 3.75h11a.75.75 0 0 1 .75.75v15.6a.4.4 0 0 1-.63.33L12 16.5l-5.62 3.93a.4.4 0 0 1-.63-.33V4.5a.75.75 0 0 1 .75-.75Z" />
    </Svg>
  );
}
