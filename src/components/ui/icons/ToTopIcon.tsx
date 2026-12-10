import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** An arrow up to a bar: move to the top. */
export function ToTopIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M6 4h12M12 20V9M7 13l5-5 5 5" />
    </Svg>
  );
}
