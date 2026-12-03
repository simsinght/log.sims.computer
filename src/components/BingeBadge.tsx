import { useId } from "react";
import type { BingeLevel } from "@/lib/showStats";

/**
 * The binge word on a Shows row's pace line, by level (src/lib/showStats.ts):
 * 1 amber "binged", 2 red, 3 on fire — the word on a drawn fire: a calm
 * yellow field behind the letters, flame tongues rising above and licking
 * up the sides, a couple of loose droplets, one red outline around the lot.
 * No emoji, no icon library: the shapes are drawn here.
 *
 * All levels sit inline after "in 2 days · "; the fire's tongues rise into
 * the count line above, behind its text (see HistoryShows).
 */

const LABEL: Record<Exclude<BingeLevel, 0>, string> = {
  1: "binged",
  2: "binged hard",
  3: "binged on fire",
};

/** Whether the badge at `level` draws outside its line (the fire does). */
export function drawsOutside(level: BingeLevel | undefined): boolean {
  return level === 3;
}

/*
 * Drawing space: 1 unit = 1px at a 12px font, so the word's line box is about
 * 36 x 16 (baseline ~12.2, cap top ~3.6). The SVG maps that box onto the word
 * and lets the flames overflow it upward and sideways (never changing the
 * line height).
 */

type Tongue = [bx: number, by: number, w: number, h: number, lean: number, curl: number];
type Drop = [x: number, y: number, size: number, lean: number];
interface Pt {
  x: number;
  y: number;
}

const r = (n: number) => Math.round(n * 100) / 100;

/** A Catmull-Rom curve through `pts` (closed) as cubic Béziers. */
function smooth(pts: Pt[]): string {
  const n = pts.length;
  const at = (i: number) => pts[(i + n) % n];
  let d = `M${r(pts[0].x)} ${r(pts[0].y)}`;
  for (let i = 0; i < n; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d +=
      `C${r(p1.x + (p2.x - p0.x) / 6)} ${r(p1.y + (p2.y - p0.y) / 6)} ` +
      `${r(p2.x - (p3.x - p1.x) / 6)} ${r(p2.y - (p3.y - p1.y) / 6)} ${r(p2.x)} ${r(p2.y)}`;
  }
  return d + "Z";
}

/**
 * One tongue, drawn along an S-shaped spine from its base (bx, by) to a tip
 * `h` above: the spine drifts by `lean`, bows against the hook, then hooks by
 * `curl` at the very end (the sign is the hook's direction). Widest just
 * above the base (half-width ~w), tapering to a point.
 */
function tongue([bx, by, w, h, lean, curl]: Tongue): string {
  const N = 7;
  const spine = (t: number) => ({
    x: bx + lean * t - curl * 0.45 * Math.sin(Math.PI * t) + curl * t ** 4,
    y: by - h * t,
  });
  const half = (t: number) => w * (1 - t) ** 1.1 * (1 + 0.6 * Math.sin(Math.PI * t));
  const left: Pt[] = [];
  const right: Pt[] = [];
  for (let i = 0; i < N; i++) {
    const t = i / N;
    const a = spine(t);
    const b = spine(t + 0.01);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const nx = -(b.y - a.y) / len;
    const ny = (b.x - a.x) / len;
    const hw = half(t);
    left.push({ x: a.x - nx * hw, y: a.y - ny * hw });
    right.push({ x: a.x + nx * hw, y: a.y + ny * hw });
  }
  return smooth([...left, spine(1), ...right.reverse(), { x: bx, y: by + w * 0.35 }]);
}

/** A loose droplet: a small teardrop, point up, leaning by `lean`. */
function droplet([x, y, s, lean]: Drop): string {
  return (
    `M${r(x)} ${r(y + s)}` +
    `C${r(x - s * 0.75)} ${r(y + s)} ${r(x - s * 0.7)} ${r(y + s * 0.1)} ${r(x + lean)} ${r(y - s * 0.9)}` +
    `C${r(x + s * 0.7)} ${r(y + s * 0.1)} ${r(x + s * 0.75)} ${r(y + s)} ${r(x)} ${r(y + s)}Z`
  );
}

// Uneven heights, hooks mostly alternating; the outer two lick up the sides
// from the baseline. Lower on the left, tallest on the right: the badge sits
// after "in 2 days · ", so the count line above usually ends over its left
// half and is empty over its right.
const TONGUES: Tongue[] = [
  [-2.8, 12.8, 2.4, 7, -1, -1.4],
  [-0.4, 6.5, 2.6, 6.5, -0.9, 1.3],
  [4.6, 4.4, 2.8, 7.5, -0.4, -1.4],
  [10, 4.4, 2.7, 7, 0.3, 1.2],
  [15.4, 4.4, 3, 9.5, -0.2, 1.6],
  [21, 4.4, 2.7, 9, 0.6, -1.4],
  [26.4, 4.4, 3, 12.5, 0.3, -1.7],
  [31.6, 4.4, 2.7, 10, 0.9, 1.5],
  [36.2, 6.5, 2.6, 12, 1.1, 1.6],
  [38.8, 12.8, 2.3, 8, 1.2, 1.3],
];
const DROPS: Drop[] = [
  [22.6, -7.6, 0.8, 0.4],
  [33.4, -8.6, 0.85, -0.4],
];
// The field behind the letters: its top is lost in the tongues' bases (same
// fill), its bottom wobbles, lower at the two ends, so it isn't a pill.
const FIELD =
  "M-1.6 7.4C-1.6 5 0.4 3.6 3 3.6L33 3.6C35.6 3.6 37.6 5 37.6 7.4L37.8 12.6" +
  "C38 14.4 37 15.4 35.2 15.4C32.6 15.4 31 14.6 28.2 14.6C25.2 14.6 22.6 15.2 18.8 15.1" +
  "C15 15 12.8 14.5 9.6 14.6C6.6 14.7 4 15.5 1 15.4C-0.8 15.3 -1.8 14.4 -1.8 12.6Z";

const SHAPES = [...TONGUES.map(tongue), ...DROPS.map(droplet), FIELD];

// One fill for the whole fire, top to bottom in drawing units: pale yellow on
// the letters, still yellow through the x-height, then easing through amber
// and orange into red only toward the tips. Stops are bunched where the
// colour turns so no band shows.
const FIRE_STOPS: [number, string][] = [
  [15, "#fef9c3"],
  [9.5, "#fef08a"],
  [6, "#fde047"],
  [4.2, "#fcd34d"],
  [2.8, "#fbbf24"],
  [1.4, "#fba23a"],
  [0, "#fb923c"],
  [-2, "#f97316"],
  [-4.5, "#f05a1a"],
  [-7, "#e2401b"],
  [-9.5, "#dc2626"],
];
const FIRE_TOP = -9.5;
const FIRE_BOTTOM = 15;

function Fire() {
  const id = useId();
  return (
    <span className="relative isolate ml-[0.5em] mr-[0.45em] inline-block">
      <svg
        aria-hidden
        viewBox="0 0 36 16"
        overflow="visible"
        className="pointer-events-none absolute left-0 top-0 -z-10 h-[1.3333em] w-[3em]"
      >
        <defs>
          <linearGradient
            id={id}
            gradientUnits="userSpaceOnUse"
            x1="0"
            y1={FIRE_BOTTOM}
            x2="0"
            y2={FIRE_TOP}
          >
            {FIRE_STOPS.map(([y, c]) => (
              <stop
                key={y}
                offset={r((FIRE_BOTTOM - y) / (FIRE_BOTTOM - FIRE_TOP))}
                stopColor={c}
              />
            ))}
          </linearGradient>
        </defs>
        {/* One red edge around the union: a fat stroke under the fills. */}
        <g fill="#dc2626" stroke="#dc2626" strokeWidth="1.1" strokeLinejoin="round">
          {SHAPES.map((d, i) => (
            <path key={i} d={d} />
          ))}
        </g>
        <g fill={`url(#${id})`}>
          {SHAPES.map((d, i) => (
            <path key={i} d={d} />
          ))}
        </g>
      </svg>
      <span className="text-[#7c1d0f]">binged</span>
    </span>
  );
}

/** The "watched as it aired" badge's words (provisional: not named yet). */
export const AS_AIRED_LABEL = "as it aired";

/** "as it aired": flat text, cool, off the amber-to-red binge ladder. */
export function AsAiredBadge() {
  return <span className="text-sky-300/85">{AS_AIRED_LABEL}</span>;
}

export default function BingeBadge({ level }: { level: BingeLevel }) {
  if (level === 0) return null;
  if (level === 1) return <span className="text-amber-400/80">binged</span>;
  // The look is decoration; screen readers get the level in words.
  return (
    <>
      <span aria-hidden>
        {level === 2 ? <span className="text-red-400/90">binged</span> : <Fire />}
      </span>
      <span className="sr-only">{LABEL[level]}</span>
    </>
  );
}
