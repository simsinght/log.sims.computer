import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** iOS Safari's share glyph, as the install hint draws it inline in text. */
export function IosShareIcon({ strokeWidth = 1.8, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M12 15V3" />
      <path d="m8 7 4-4 4 4" />
      <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
    </Svg>
  );
}
