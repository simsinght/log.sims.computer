import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** A plus in a rounded square: "Add to Home Screen" in the install steps. */
export function AddSquareIcon({ strokeWidth = 1.8, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <rect x="4" y="4" width="16" height="16" rx="4" />
      <path d="M12 8.5v7M8.5 12h7" />
    </Svg>
  );
}
