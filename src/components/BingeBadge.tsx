import { useId, type CSSProperties } from "react";
import type { BingeLevel } from "@/lib/showStats";
import {
  FlameCrown,
  FlameField,
  FlameLicks,
  FlameLines,
  FlameRoof,
  FlameRoofRoot,
  FlameSticker,
  FlameSway,
  FlameWall,
} from "@/components/BingeFlames";

/**
 * The binge word after a Shows row's pace ("in 2 days · binged"), by level
 * (src/lib/showStats.ts): 1 amber, 2 red, 3 fiery. Flat type, no pills, no
 * emoji; the fiery look is one of four variants, picked here.
 *
 *  A  ember word: the word filled with a radial ember gradient
 *  B  flame + red word: a small inline SVG flame before a red word
 *  C  glowing ember word: A plus a soft warm glow that slowly flickers
 *  D  hot row: flame + ember word, and the row's progress line turns ember
 *  E–I drawn flames around the word (BingeFlames.tsx): E flame wall,
 *      F line art, G licks at the ends, H sticker halo, I swaying licks
 *  J–M drawn flames only above / beside the word, never across it: J roof
 *      of tongues over a cream word, K the same over a flat amber word,
 *      L a crown growing out of the letters' tops over the ember word,
 *      M a full halo on a calm yellow field behind a dark red word
 */
export type FieryVariant = "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "I" | "J" | "K" | "L" | "M";
export const BINGE_FIERY_VARIANT: FieryVariant = "A";

const LABEL: Record<Exclude<BingeLevel, 0>, string> = {
  1: "binged",
  2: "binged hard",
  3: "binged on fire",
};

// Hot core low in the letters, cooling to deep red at the tips; the stops are
// bunched toward the core so the colour changes fast, then lingers in red.
const EMBER_TEXT: CSSProperties = {
  backgroundImage:
    "radial-gradient(120% 140% at 50% 115%, #fff4c2 0%, #fcd34d 22%, #fb923c 40%, #f2552c 58%, #dc2626 78%, #b91c1c 100%)",
  WebkitBackgroundClip: "text",
  backgroundClip: "text",
  color: "transparent",
  WebkitTextFillColor: "transparent",
};

// The progress line of a level-3 row in variant D: dim embers at the start,
// burning brighter toward the watched end.
export const EMBER_LINE =
  "linear-gradient(90deg, rgba(185,28,28,0.55) 0%, #dc2626 45%, #f97316 78%, #fbbf24 94%, #fde68a 100%)";

/**
 * Where a drawn fiery badge (E–M) sits on the pace line: after "in 2 days ·"
 * (inline), or at the far end of the text column (end), where the line
 * above is empty, so the flames rise into free space.
 */
export const BINGE_FIERY_AT_END: boolean = true;

/**
 * Whether the badge at `level` draws outside its line (variants E–I): the
 * pace line must then not clip (no `truncate`), since flames rise above it.
 */
export function drawsOutside(level: BingeLevel | undefined): boolean {
  return level === 3 && "EFGHIJKLM".includes(BINGE_FIERY_VARIANT);
}

/** Whether a row at `level` gets the ember progress line (variant D). */
export function hotRow(level: BingeLevel | undefined): boolean {
  return level === 3 && BINGE_FIERY_VARIANT === "D";
}

function Flame() {
  const id = useId();
  // A main tongue leaning left, a small lick on the right shoulder, a hollow
  // heart (even-odd): drawn like a glyph so it sits with the type, hot gold
  // at the base cooling to red at the tips.
  return (
    <svg
      aria-hidden
      viewBox="0 0 11 16"
      className="mr-[3px] inline-block h-[1.1em] w-auto align-[-0.2em]"
    >
      <defs>
        <linearGradient id={id} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#fde68a" />
          <stop offset="0.18" stopColor="#fbbf24" />
          <stop offset="0.42" stopColor="#f97316" />
          <stop offset="0.7" stopColor="#ef4444" />
          <stop offset="1" stopColor="#b91c1c" />
        </linearGradient>
      </defs>
      <path
        fill={`url(#${id})`}
        fillRule="evenodd"
        d="M5 15.6C2.4 15.6.8 13.8.8 11.6.8 8.9 3.1 7.4 3.9 5.2 4.4 3.8 4.2 2 3.6.4 6.5 1.6 7.9 4 7.7 6.4 8.3 6 8.7 5.3 8.8 4.5 9.8 5.9 10.2 7.6 10.2 9.8 10.2 13.4 8 15.6 5 15.6ZM5 14.1C3.9 14.1 3.2 13.3 3.2 12.3 3.2 11 4.3 10.2 4.8 8.8 5.9 9.8 6.8 10.9 6.8 12.3 6.8 13.3 6 14.1 5 14.1Z"
      />
    </svg>
  );
}

export default function BingeBadge({ level }: { level: BingeLevel }) {
  if (level === 0) return null;
  if (level === 1) return <span className="text-amber-400/80">binged</span>;
  // The look is decoration; screen readers get the level in words.
  return (
    <>
      <span aria-hidden>
        <Look level={level} />
      </span>
      <span className="sr-only">{LABEL[level]}</span>
    </>
  );
}

function Look({ level }: { level: 2 | 3 }) {
  if (level === 2) return <span className="text-red-400/90">binged</span>;
  switch (BINGE_FIERY_VARIANT as FieryVariant) {
    case "A":
      return (
        <span className="font-medium" style={EMBER_TEXT}>
          binged
        </span>
      );
    case "B":
      return (
        <span className="whitespace-nowrap text-red-400">
          <Flame />
          binged
        </span>
      );
    case "C":
      return (
        <span className="binge-glow font-medium" style={EMBER_TEXT}>
          binged
        </span>
      );
    case "D":
      return (
        <span className="whitespace-nowrap">
          <Flame />
          <span className="font-medium" style={EMBER_TEXT}>
            binged
          </span>
        </span>
      );
    case "E":
      return <FlameWall />;
    case "F":
      return <FlameLines />;
    case "G":
      return <FlameLicks wordStyle={EMBER_TEXT} />;
    case "H":
      return <FlameSticker />;
    case "I":
      return <FlameSway wordStyle={EMBER_TEXT} />;
    case "J":
      return <FlameRoof />;
    case "K":
      return <FlameRoofRoot />;
    case "L":
      return <FlameCrown wordStyle={EMBER_TEXT} />;
    case "M":
      return <FlameField />;
  }
}
