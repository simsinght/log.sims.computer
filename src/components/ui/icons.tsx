import type { ReactNode } from "react";

// The app's stroke icons in one place. No "use client": server and client
// components both render them. Every icon is a currentColor stroke drawing,
// hidden from assistive tech (the control around it carries the label).
// Size comes from `className` (h-/w- utilities) or `size` (width/height
// attributes); each icon keeps its own default stroke width, overridable per
// call site, so every glyph draws exactly as it did where it was inlined.

export type IconProps = {
  className?: string;
  /** Width and height attributes, for icons sized without classes. */
  size?: number;
  strokeWidth?: number;
};

function Svg({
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

/** Tick, "M20 6 9 17l-5-5". */
export function CheckIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M20 6 9 17l-5-5" />
    </Svg>
  );
}

/** The search scope menu's tick (a flatter, wider one). */
export function MenuCheckIcon({ strokeWidth = 2.4, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </Svg>
  );
}

/** The filter sheet's row tick, on a 20 grid. */
export function SmallCheckIcon({ strokeWidth = 1.8, ...p }: IconProps) {
  return (
    <Svg viewBox="0 0 20 20" strokeWidth={strokeWidth} {...p}>
      <path d="M4.5 10.5l3.5 3.5 7.5-8" />
    </Svg>
  );
}

/** Plus, inset (the watchlist / follow pills). */
export function PlusIcon({ strokeWidth = 2.2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  );
}

/** Plus, full width (the episode rows' log "+"); drawn without round joins. */
export function LogPlusIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} join={false} {...p}>
      <path d="M12 4v16M4 12h16" />
    </Svg>
  );
}

/** X. */
export function CloseIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} join={false} {...p}>
      <path d="M18 6 6 18M6 6l12 12" />
    </Svg>
  );
}

export function SearchIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
    </Svg>
  );
}

/** History's bar search glyph, on a 20 grid. */
export function SmallSearchIcon({ strokeWidth = 1.6, ...p }: IconProps) {
  return (
    <Svg viewBox="0 0 20 20" strokeWidth={strokeWidth} join={false} {...p}>
      <circle cx="8.5" cy="8.5" r="5.75" />
      <path d="M13 13l4.25 4.25" />
    </Svg>
  );
}

export function HomeIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M3.5 11.2 12 4l8.5 7.2" />
      <path d="M6 9.5V20h12V9.5" />
      <path d="M10 20v-5.5h4V20" />
    </Svg>
  );
}

export function ProfileIcon({ strokeWidth = 1.8, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 20c0-3.5 3.6-6 8-6s8 2.5 8 6" />
    </Svg>
  );
}

export function SettingsIcon({ strokeWidth = 1.8, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </Svg>
  );
}

export function ChevronRightIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="m9 6 6 6-6 6" />
    </Svg>
  );
}

export function ChevronDownIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="m6 9 6 6 6-6" />
    </Svg>
  );
}

export function PencilIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </Svg>
  );
}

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

/** A list glyph with a small plus (add to list). */
export function ListAddIcon({ strokeWidth = 1.6, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M4 6.5h12M4 11.5h12M4 16.5h7M17.5 14v6M14.5 17h6" />
    </Svg>
  );
}

/** Box with an arrow out of the top (the share action). */
export function ShareIcon({ strokeWidth = 1.6, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M8.5 9.5H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1.5" />
      <path d="M12 2.5v12.5" />
      <path d="M8.5 6 12 2.5 15.5 6" />
    </Svg>
  );
}

/** iOS Safari's share glyph, as the install hint draws it inline in text. */
export function IosShareIcon({ strokeWidth = 1.8, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M12 15V3" />
      <path d="m8 7 4-4 4 4" />
      <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
    </Svg>
  );
}

/** A funnel (History's Filters). */
export function FilterIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <path d="M4 5h16l-6.25 7.5V19l-3.5 1.75V12.5L4 5z" />
    </Svg>
  );
}

/** Three shortening lines (the search scope switch). */
export function ScopeIcon({ strokeWidth = 2, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} join={false} {...p}>
      <path d="M4 7h16M7 12h10M10 17h4" />
    </Svg>
  );
}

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

/** A screen on a stand (the no-still placeholder). */
export function TvIcon({ strokeWidth = 1.5, ...p }: IconProps) {
  return (
    <Svg strokeWidth={strokeWidth} {...p}>
      <rect x="3" y="5" width="18" height="12" rx="2" />
      <path d="M8 21h8" />
    </Svg>
  );
}
