import { Svg, type IconProps } from "@/components/ui/icons/Svg";

export function ChevronLeftIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="m14.5 6-6 6 6 6" />
    </Svg>
  );
}
