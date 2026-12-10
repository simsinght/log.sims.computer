import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** Box with an arrow out of the top (the share action). */
export function ShareIcon({ strokeWidth = 1.6, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M8.5 9.5H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1.5" />
      <path d="M12 2.5v12.5" />
      <path d="M8.5 6 12 2.5 15.5 6" />
    </Svg>
  );
}
