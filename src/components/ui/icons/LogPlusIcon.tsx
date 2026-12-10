import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** Plus, full width (the episode rows' log "+"); drawn without round joins. */
export function LogPlusIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} join={false} {...p}>
      <path d="M12 4v16M4 12h16" />
    </Svg>
  );
}
