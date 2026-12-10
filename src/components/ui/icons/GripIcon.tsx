import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** Two columns of three dots: a drag handle. */
export function GripIcon({ strokeWidth = 2.6, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" />
    </Svg>
  );
}
