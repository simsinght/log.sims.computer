import type { ReactNode } from "react";

// The app's stroke icons (one module per icon, so a page's bundle carries
// only the icons it draws). No "use client": server and client components
// both render them. Every icon is a currentColor stroke drawing, hidden from
// assistive tech (the control around it carries the label). Size comes from
// `className` (h-/w- utilities) or `size` (width/height attributes); each
// icon keeps its own default stroke width, overridable per call site.

export type IconProps = {
  className?: string;
  /** Width and height attributes, for icons sized without classes. */
  size?: number;
  strokeWidth?: number;
};

export function Svg({
  className,
  size,
  strokeWidth,
  viewBox = "0 0 24 24",
  join = true,
  fill = "none",
  children,
}: IconProps & {
  viewBox?: string;
  /** Round line joins (off for glyphs drawn without them). */
  join?: boolean;
  fill?: string;
  children: ReactNode;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={viewBox}
      fill={fill}
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin={join ? "round" : undefined}
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}
