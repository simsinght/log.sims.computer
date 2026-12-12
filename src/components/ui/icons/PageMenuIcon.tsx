import { Svg, type IconProps } from "@/components/ui/icons/Svg";

/** Three left-aligned lines, shortening: a page's menu (iPhone Safari's
 *  page-menu button at the left of the address bar, as the install steps
 *  draw it). A generic glyph, not Apple's artwork. */
export function PageMenuIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M4 7h16M4 12h11M4 17h7" />
    </Svg>
  );
}
