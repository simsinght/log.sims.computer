import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** A screen on a stand (the no-still placeholder). */
export function TvIcon({ strokeWidth = 1.5, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <rect x="3" y="5" width="18" height="12" rx="2" />
      <path d="M8 21h8" />
    </Svg>
  );
}
