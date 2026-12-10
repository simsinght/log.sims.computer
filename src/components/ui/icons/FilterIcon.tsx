import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** A funnel (History's Filters). */
export function FilterIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M4 5h16l-6.25 7.5V19l-3.5 1.75V12.5L4 5z" />
    </Svg>
  );
}
