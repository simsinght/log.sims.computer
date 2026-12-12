import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** Three dots in a row: more options. */
export function MoreIcon({ strokeWidth = 2.6, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M6 12h.01M12 12h.01M18 12h.01" />
    </Svg>
  );
}
