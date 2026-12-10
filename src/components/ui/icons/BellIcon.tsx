import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** A bell (notifications): outline, the profile icon's weight. */
export function BellIcon({ strokeWidth = 1.8, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15l1.5-2Z" />
      <path d="M10 21a2.2 2.2 0 0 0 4 0" />
    </Svg>
  );
}
