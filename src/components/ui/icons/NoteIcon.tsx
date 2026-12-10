import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** A page with lines (an entry has a note). */
export function NoteIcon({ strokeWidth = 1.8, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M6 3.75h8.5L19 8.25V20.25H6Z" />
      <path d="M9 12h7M9 15.5h7M9 8.5h3.5" />
    </Svg>
  );
}
