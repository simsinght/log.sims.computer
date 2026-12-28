import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** The add-to-list glyph with a tick for its plus (on one or more lists). */
export function ListCheckIcon({ strokeWidth = 1.6, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M4 6.5h12M4 11.5h12M4 16.5h7M14 17.25l2.25 2.25L21 14.75" />
    </Svg>
  );
}
