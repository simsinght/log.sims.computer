import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** The search scope menu's tick (a flatter, wider one). */
export function MenuCheckIcon({ strokeWidth = 2.4, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </Svg>
  );
}
