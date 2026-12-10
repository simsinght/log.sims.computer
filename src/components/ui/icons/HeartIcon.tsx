import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** Heart outline, or filled (a lighter stroke so it keeps its size). */
export function HeartIcon({
  filled = false,
  strokeWidth = filled ? 1.2 : 1.6,
  ...p
}: IconProps & { filled?: boolean }) {
  return (
    <Svg strokeWidth={strokeWidth} fill={filled ? "currentColor" : "none"} {...p}>
      <path d="M12 20.25c-.3 0-.6-.1-.84-.3C7.3 16.83 2.75 13.1 2.75 8.9 2.75 6.02 5 3.75 7.8 3.75c1.7 0 3.2.83 4.2 2.15 1-1.32 2.5-2.15 4.2-2.15 2.8 0 5.05 2.27 5.05 5.15 0 4.2-4.55 7.93-8.41 11.05-.24.2-.54.3-.84.3Z" />
    </Svg>
  );
}
