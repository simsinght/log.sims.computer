import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** Tick, "M20 6 9 17l-5-5". */
export function CheckIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M20 6 9 17l-5-5" />
    </Svg>
  );
}
