import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** Two overlapping rounded squares: a browser's tabs button (the install
 *  steps' drawing of Safari's bottom bar). */
export function TabsIcon({ strokeWidth = 1.8, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <rect x="8" y="8" width="12" height="12" rx="3" />
      <path d="M16 5.5A2.5 2.5 0 0 0 13.5 4H7a3 3 0 0 0-3 3v6.5A2.5 2.5 0 0 0 5.5 16" />
    </Svg>
  );
}
