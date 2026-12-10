import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** Plus, inset (the watchlist / follow pills). */
export function PlusIcon({ strokeWidth = 2.2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  );
}
