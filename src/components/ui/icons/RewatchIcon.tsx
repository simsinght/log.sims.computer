import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** Two arrows chasing round (a rewatch). */
export function RewatchIcon({ strokeWidth = 1.8, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M4.5 12a7.5 7.5 0 0 1 12.9-5.2L19.5 9" />
      <path d="M19.5 4.5V9H15" />
      <path d="M19.5 12a7.5 7.5 0 0 1-12.9 5.2L4.5 15" />
      <path d="M4.5 19.5V15H9" />
    </Svg>
  );
}
