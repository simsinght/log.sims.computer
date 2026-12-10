import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** X. */
export function CloseIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} join={false} {...p}>
      <path d="M18 6 6 18M6 6l12 12" />
    </Svg>
  );
}
