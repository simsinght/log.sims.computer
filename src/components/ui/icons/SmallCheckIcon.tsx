import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** The filter sheet's row tick, on a 20 grid. */
export function SmallCheckIcon({ strokeWidth = 1.8, ...p }: IconProps) {
  return (
    <Svg viewBox="0 0 20 20" strokeWidth={strokeWidth} {...p}>
      <path d="M4.5 10.5l3.5 3.5 7.5-8" />
    </Svg>
  );
}
