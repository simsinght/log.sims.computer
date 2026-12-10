import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** Circled "i", on a 20 grid. */
export function InfoIcon({ strokeWidth = 1.5, ...p }: IconProps) {
  return (
    <Svg viewBox="0 0 20 20" strokeWidth={strokeWidth} join={false} {...p}>
      <circle cx="10" cy="10" r="7.25" />
      <path d="M10 9v4.5" />
      <circle cx="10" cy="6.4" r="0.4" fill="currentColor" />
    </Svg>
  );
}
