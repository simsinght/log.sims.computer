import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** A speech bubble outline (replies on a note). */
export function ReplyIcon({ strokeWidth = 1.6, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M12 4.25c4.83 0 8.75 3.25 8.75 7.25s-3.92 7.25-8.75 7.25c-1.02 0-2-.14-2.9-.41L5 19.75l1.04-3.37C4.3 15.07 3.25 13.36 3.25 11.5c0-4 3.92-7.25 8.75-7.25Z" />
    </Svg>
  );
}
