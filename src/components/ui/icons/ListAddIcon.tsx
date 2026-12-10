import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** A list glyph with a small plus (add to list). */
export function ListAddIcon({ strokeWidth = 1.6, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M4 6.5h12M4 11.5h12M4 16.5h7M17.5 14v6M14.5 17h6" />
    </Svg>
  );
}
