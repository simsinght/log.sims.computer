import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** History's bar search glyph, on a 20 grid. */
export function SmallSearchIcon({ strokeWidth = 1.6, ...p }: IconProps) {
  return (
    <Svg viewBox="0 0 20 20" strokeWidth={strokeWidth} join={false} {...p}>
      <circle cx="8.5" cy="8.5" r="5.75" />
      <path d="M13 13l4.25 4.25" />
    </Svg>
  );
}
