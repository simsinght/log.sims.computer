import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** Three shortening lines (the search scope switch). */
export function ScopeIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} join={false} {...p}>
      <path d="M4 7h16M7 12h10M10 17h4" />
    </Svg>
  );
}
