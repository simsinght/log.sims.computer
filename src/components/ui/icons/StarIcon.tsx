import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** Five-point star outline, or filled (a lighter stroke so it keeps its size). */
export function StarIcon({
  filled = false,
  strokeWidth = filled ? 1.2 : 1.6,
  ...p
}: IconProps & { filled?: boolean }) {
  return (
    <Svg strokeWidth={strokeWidth} fill={filled ? "currentColor" : "none"} {...p}>
      <path d="M12 3.25l2.6 5.52 6.02.74-4.43 4.14 1.13 5.96L12 16.66l-5.32 2.95 1.13-5.96-4.43-4.14 6.02-.74L12 3.25Z" />
    </Svg>
  );
}
