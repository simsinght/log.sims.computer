import { Svg, type IconProps } from "@/components/ui/icons/Svg";

export function HomeIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M3.5 11.2 12 4l8.5 7.2" />
      <path d="M6 9.5V20h12V9.5" />
      <path d="M10 20v-5.5h4V20" />
    </Svg>
  );
}
