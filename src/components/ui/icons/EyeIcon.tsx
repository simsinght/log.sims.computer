import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** An open eye (the show page's watched progress on the year line). */
export function EyeIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </Svg>
  );
}
