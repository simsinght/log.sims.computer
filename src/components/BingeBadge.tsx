import { useId, type CSSProperties } from "react";
import { bingeStage, type BingeLevel } from "@/lib/showStats";

/**
 * The binge word on a Shows row's pace line, drawn as one fire growing
 * through three stages (bingeStage in src/lib/showStats.ts):
 *  1 smoldering: a bed of embers under the word, glowing and dimming in
 *    turn, a thin wisp of smoke rising, now and then a spark;
 *  2 kindling: low flames along the same bed, licking up the word's sides,
 *    sparks more often;
 *  3 fire: the word on a drawn fire: a calm yellow field behind the letters,
 *    flame tongues rising above and licking up the sides, a couple of loose
 *    droplets, one red outline around the lot. (Static, as it always was.)
 * No emoji, no icon library: the shapes are drawn here; the motion is CSS
 * (globals.css, .binge-*), off under prefers-reduced-motion.
 *
 * All stages sit inline after "in 2 days · " and draw outside the word's line
 * box (smoke and tongues rise into the count line above, behind its text;
 * embers sit just under the baseline), never changing the line height (see
 * HistoryShows).
 */

const LABEL: Record<Exclude<BingeLevel, 0>, string> = {
  1: "binged",
  2: "binged hard",
  3: "binged on fire",
};

/** Whether the badge at `level` draws outside its line (every stage does). */
export function drawsOutside(level: BingeLevel | undefined): boolean {
  return bingeStage(level) !== null;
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

/*
 * The two stages before the fire, in the same drawing space. An ember is a
 * lumpy coal: a dark body with a hot core that glows and dims (its group's
 * --d duration), so neighbours' dark rims read as the cracks between coals.
 */

type Coal = [cx: number, cy: number, w: number, h: number, shape: number, group: number];

// Radius wobble per shape, so no two neighbouring coals are the same lump.
const LUMPS = [
  [1, 0.84, 1.08, 0.9, 1.04, 0.8, 0.98],
  [0.9, 1.08, 0.84, 1, 0.94, 1.1, 0.86],
  [1.06, 0.9, 1, 1.12, 0.84, 0.96, 1.06],
];

/** A coal: a wobbly 7-point lump, flatter underneath where it rests. */
function coal([cx, cy, w, h, shape]: Coal): string {
  const k = LUMPS[shape % LUMPS.length];
  const pts = k.map((j, i) => {
    const a = (i / k.length) * 2 * Math.PI - Math.PI / 2 + 0.3;
    const sy = Math.sin(a);
    return { x: cx + w * Math.cos(a) * j, y: cy + h * sy * j * (sy > 0 ? 0.55 : 1) };
  });
  return smooth(pts);
}

// The bed: a small mound under the middle of the word (narrower than the
// word, so it never reads as an underline), three coals deep at its peak,
// which overlaps the letters' feet behind them, and a few stray bits.
// Drawn in order, so each row rests on the one below.
const BED: Coal[] = [
  [3.8, 17.6, 0.95, 0.6, 1, 2],
  [34.2, 17.7, 0.85, 0.55, 0, 0],
  [8.4, 17, 2.2, 1.4, 0, 0],
  [12.8, 17.1, 2.5, 1.45, 1, 1],
  [17.6, 17, 2.7, 1.5, 2, 2],
  [22.6, 17.1, 2.6, 1.45, 0, 0],
  [27.4, 17, 2.4, 1.4, 1, 1],
  [31.3, 17.3, 1.6, 1.1, 2, 2],
  [11, 15.1, 2.2, 1.6, 2, 2],
  [15.6, 14.8, 2.6, 1.75, 0, 0],
  [20.6, 14.8, 2.7, 1.8, 1, 1],
  [25.4, 15.1, 2.4, 1.6, 2, 2],
  [18, 13, 2.3, 1.55, 1, 0],
  [22.8, 13.2, 2, 1.45, 2, 1],
];
const BED_PATHS = BED.map(coal);
// Each group breathes on its own beat (seconds), so the glow wanders.
const BEATS = [2.9, 3.7, 4.6];

// Smoke from the top of the heap: up behind the word and on, curling. Two
// wisps, each rising and fading on the same beat, half a beat apart.
const WISPS = [
  "M19.6 12.2C18.8 8.6 21.2 6.6 20.4 3.6C19.7 0.8 17.8 -1.2 18.9 -4.2" +
    "C19.9 -6.8 22.2 -8 21.5 -11.4C21 -13.6 19.6 -15 19.8 -17.2",
  "M20.4 12.2C21.4 8.8 19.4 6.4 20.6 3.4C21.6 0.9 23.4 -0.8 22.6 -3.9" +
    "C21.9 -6.6 19.6 -7.6 20.2 -11C20.6 -13.2 22.2 -14.6 22 -16.8",
];
// A spark: where it leaves the bed, how far it flies, its period and its
// first delay (seconds). It is unseen most of its period.
type Spark = [x: number, y: number, dx: number, dy: number, period: number, delay: number];
const SMOLDER_SPARKS: Spark[] = [
  [19.5, 12.2, 1.8, -14, 5.3, 1.2],
  [12.4, 14, -2, -11, 7.7, 4.1],
];
const KINDLE_SPARKS: Spark[] = [
  [17, 12.5, 1.6, -15, 3.3, 0.4],
  [29.5, 12.8, 2.4, -13, 4.4, 1.9],
  [6.5, 12.8, -2.2, -12, 5.6, 3.1],
];

// Kindling: a low band of flame along the heap with short tongues rising
// from it, tips at the letters' middles, and two taller ones licking up the
// word's sides (where the fire's outer tongues are). Built like the fire:
// tongue() shapes over a field, one red edge around the union.
const KINDLE_FIELD =
  "M-1.4 15.2C-1.4 13.6 0 12.8 2 12.9C5 13.1 7.4 12.4 10.6 12.6C14 12.8 16.4 12.2 19.8 12.4" +
  "C23.2 12.6 25.6 12.1 28.8 12.5C31.6 12.8 33.6 12.4 35.4 12.8C37 13.1 37.6 14 37.4 15.4" +
  "C37.2 16.8 36 17.4 34.2 17.3C31 17.1 28.6 17.6 25 17.5C21.4 17.4 18.8 17.8 15 17.6" +
  "C11.4 17.4 8.6 17.8 5 17.6C2 17.5 -1.4 17.2 -1.4 15.2Z";
const KINDLE_TONGUES: Tongue[] = [
  [-1.6, 15.6, 2.1, 9, -0.9, -1.3],
  [4.2, 13.6, 2.1, 6.4, 0.2, 0.9],
  [10.2, 13.4, 2.2, 5.2, -0.3, -0.8],
  [16.4, 13.2, 2.3, 7.2, 0.3, 1],
  [22.6, 13.2, 2.2, 5.8, -0.2, -0.9],
  [28.6, 13.4, 2.2, 6.8, 0.3, 0.9],
  [37.6, 15.4, 2.2, 10.5, 1.1, 1.4],
];
const KINDLE_PATHS = KINDLE_TONGUES.map(tongue);
// The fire's colours over the kindling's height: yellow at the bed, red tips.
const KINDLE_STOPS: [number, string][] = [
  [17.5, "#fef9c3"],
  [15, "#fde047"],
  [13, "#fbbf24"],
  [11.5, "#fb923c"],
  [10, "#f97316"],
  [8, "#e2401b"],
  [6, "#dc2626"],
];

const v = (vars: Record<string, string | number>) => vars as CSSProperties;

function Sparks({ sparks }: { sparks: Spark[] }) {
  return (
    <g fill="#fde68a">
      {sparks.map(([x, y, dx, dy, period, delay], i) => (
        <circle
          key={i}
          className="binge-spark"
          cx={x}
          cy={y}
          r="0.55"
          style={v({ "--dx": `${dx}px`, "--dy": `${dy}px`, "--d": `${period}s`, "--delay": `${delay}s` })}
        />
      ))}
    </g>
  );
}

/** The ember bed, its warm haze, and (`hot`) a brighter glow for kindling. */
function Embers({ id, hot }: { id: string; hot?: boolean }) {
  return (
    <>
      <defs>
        <radialGradient id={`${id}-haze`}>
          <stop offset="0" stopColor="#f97316" stopOpacity={hot ? 0.55 : 0.6} />
          <stop offset="0.55" stopColor="#ea580c" stopOpacity={hot ? 0.22 : 0.2} />
          <stop offset="1" stopColor="#ea580c" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}-dim`} cx="0.5" cy="0.4" r="0.6">
          <stop offset="0" stopColor="#7c2d12" />
          <stop offset="0.6" stopColor="#431407" />
          <stop offset="1" stopColor="#140603" />
        </radialGradient>
        <radialGradient id={`${id}-hot`} cx="0.5" cy="0.42" r="0.55">
          <stop offset="0" stopColor="#fff7d6" />
          <stop offset="0.2" stopColor="#fcd34d" />
          <stop offset="0.45" stopColor="#f97316" />
          <stop offset="0.72" stopColor="#c2410c" stopOpacity="0.8" />
          <stop offset="1" stopColor="#7f1d1d" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse
        className="binge-haze"
        cx="19.5"
        cy="15.2"
        rx={hot ? 24 : 17}
        ry={hot ? 7 : 6.5}
        fill={`url(#${id}-haze)`}
      />
      {/* Dark crusts with a darker rim each: the cracks between coals. */}
      <g
        fill={`url(#${id}-dim)`}
        stroke="#0f0503"
        strokeWidth="0.4"
        opacity={hot ? 0.55 : undefined}
      >
        {BED_PATHS.map((d, i) => (
          <path key={i} d={d} />
        ))}
      </g>
      {BEATS.map((beat, g) => (
        <g
          key={g}
          className="binge-ember"
          fill={`url(#${id}-hot)`}
          style={v({ "--d": `${hot ? beat * 0.7 : beat}s`, "--delay": `${-g * 1.3}s` })}
        >
          {BED.map((c, i) => (c[5] === g ? <path key={i} d={BED_PATHS[i]} /> : null))}
        </g>
      ))}
    </>
  );
}

const svgClass = "pointer-events-none absolute left-0 top-0 -z-10 h-[1.3333em] w-[3em]";

/** Stage 1: embers under the word, a wisp of smoke, now and then a spark. */
function Smolder() {
  const id = useId();
  return (
    <span className="relative isolate ml-[0.2em] mr-[0.15em] inline-block">
      <svg aria-hidden viewBox="0 0 36 16" overflow="visible" className={svgClass}>
        <defs>
          <linearGradient
            id={`${id}-smoke`}
            gradientUnits="userSpaceOnUse"
            x1="0"
            y1="12.2"
            x2="0"
            y2="-17.2"
          >
            <stop offset="0" stopColor="#d6d3d1" stopOpacity="0" />
            <stop offset="0.25" stopColor="#e7e5e4" stopOpacity="0.75" />
            <stop offset="0.6" stopColor="#a8a29e" stopOpacity="0.4" />
            <stop offset="1" stopColor="#a8a29e" stopOpacity="0" />
          </linearGradient>
        </defs>
        {WISPS.map((d, i) => (
          <g key={i} className="binge-wisp" style={v({ "--delay": `${-i * 2.2}s` })}>
            <path
              d={d}
              fill="none"
              stroke={`url(#${id}-smoke)`}
              strokeWidth="1"
              strokeLinecap="round"
            />
          </g>
        ))}
        <Embers id={id} />
        <Sparks sparks={SMOLDER_SPARKS} />
      </svg>
      <span style={{ color: "#fcd34d", textShadow: "0 1px 3px rgb(234 88 12 / 0.65)" }}>
        binged
      </span>
    </span>
  );
}

/** Stage 2: low flames along the embers, licking up the word's sides. */
function Kindling() {
  const id = useId();
  return (
    <span className="relative isolate ml-[0.45em] mr-[0.45em] inline-block">
      <svg aria-hidden viewBox="0 0 36 16" overflow="visible" className={svgClass}>
        <defs>
          <linearGradient
            id={`${id}-flame`}
            gradientUnits="userSpaceOnUse"
            x1="0"
            y1={KINDLE_STOPS[0][0]}
            x2="0"
            y2={KINDLE_STOPS[KINDLE_STOPS.length - 1][0]}
          >
            {KINDLE_STOPS.map(([y, c]) => (
              <stop
                key={y}
                offset={r(
                  (KINDLE_STOPS[0][0] - y) /
                    (KINDLE_STOPS[0][0] - KINDLE_STOPS[KINDLE_STOPS.length - 1][0]),
                )}
                stopColor={c}
              />
            ))}
          </linearGradient>
        </defs>
        {/* One red edge around the union: fat strokes under all the fills.
            A tongue's edge and fill flicker on the same beat. */}
        {(["#dc2626", `url(#${id}-flame)`] as const).map((fill, layer) => (
          <g
            key={layer}
            fill={fill}
            {...(layer === 0
              ? { stroke: "#dc2626", strokeWidth: 1.1, strokeLinejoin: "round" as const }
              : {})}
          >
            <path d={KINDLE_FIELD} />
            {KINDLE_PATHS.map((d, i) => (
              <path
                key={i}
                d={d}
                className="binge-tongue"
                style={v({ "--d": `${0.9 + (i % 3) * 0.23}s`, "--delay": `${-i * 0.37}s` })}
              />
            ))}
          </g>
        ))}
        {/* The same heap, raised a little into the band of flame. */}
        <g transform="translate(0 -0.9)">
          <Embers id={id} hot />
        </g>
        <Sparks sparks={KINDLE_SPARKS} />
      </svg>
      <span style={{ color: "#fed7aa", textShadow: "0 0 2px rgb(69 10 10 / 0.9)" }}>binged</span>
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
  const stage = bingeStage(level);
  if (!stage) return null;
  // The look is decoration; screen readers get the level in words.
  return (
    <>
      <span aria-hidden>
        {stage === "smoldering" ? <Smolder /> : stage === "kindling" ? <Kindling /> : <Fire />}
      </span>
      <span className="sr-only">{LABEL[level as Exclude<BingeLevel, 0>]}</span>
    </>
  );
}
