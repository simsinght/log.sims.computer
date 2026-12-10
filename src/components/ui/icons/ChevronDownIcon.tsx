import { Svg, type IconProps } from "@/components/ui/icons/Svg";

export function ChevronDownIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="m6 9 6 6 6-6" />
    </Svg>
  );
}
