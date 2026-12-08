import { useId, type CSSProperties } from "react";
import { bingeStage, type BingeLevel } from "@/lib/showStats";

/**
 * The binge word on a Shows row's pace line, drawn as one fire growing
 * through four stages (bingeStage in src/lib/showStats.ts):
 *  1 smoldering: the word glowing warm, one thin curl of smoke rising off
 *    it and dissolving, now and then a spark;
 *  2 flickering: the fire catching: a small bed of embers under the word's
 *    right half and a couple of little tongues licking up its foot, the same
 *    curl of smoke off the taller one;
 *  3 kindling: a lopsided little fire under the word, building to the
 *    right, a curl of the same smoke off its tallest tongue;
 *  4 fire: the word on a drawn fire: a calm yellow field behind the letters,
 *    flame tongues rising above and licking up the sides, a couple of loose
 *    droplets, one red outline around the lot. (Static, as it always was.)
 * No emoji, no icon library: the shapes are drawn here; the motion is CSS
 * (globals.css, .binge-*), off under prefers-reduced-motion.
 *
 * All stages sit inline after "in 2 days · " and draw outside the word's line
 * box (smoke and tongues rise into the count line above, behind its text;
 * the kindling's band sits just under the baseline), never changing the line height (see
 * HistoryShows).
 */

const LABEL: Record<Exclude<BingeLevel, 0>, string> = {
  1: "binged",
  2: "binged, catching fire",
  3: "binged hard",
  4: "binged on fire",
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
 * The three stages before the fire, in the same drawing space. Smoke is one
 * thin ribbon drawn around a curling spine: a hairline where it leaves the
 * word, fullest low down, thinning to nothing as it rises and leans right
 * (away from the count line above, whose text mostly ends over the word's
 * left half). It rises, stretches, sways and dissolves on two unequal beats,
 * so it never visibly repeats.
 */

// A strand: base (x, y), height, lean to the right by the top, curls along
// the way, the curl's phase, and its fullest width.
type Strand = [x: number, y: number, h: number, lean: number, curls: number, phase: number, w: number];

/** One strand of smoke as a closed ribbon around its spine. */
function strand([x, y, h, lean, curls, phase, w]: Strand): string {
  const N = 30;
  const spine = (t: number) => ({
    x: x + lean * t ** 1.4 + (0.4 + 3.4 * t) * Math.sin(2 * Math.PI * curls * t + phase),
    y: y - h * t,
  });
  // Fine at the base, fullest a third of the way up, a thread at the top.
  const half = (t: number) => w * (0.25 + 1.9 * t) * (1 - t) ** 1.3;
  const left: Pt[] = [];
  const right: Pt[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const a = spine(t);
    const b = spine(Math.min(1, t + 0.01));
    const c = i === N ? spine(t - 0.01) : a;
    const dx = i === N ? a.x - c.x : b.x - a.x;
    const dy = i === N ? a.y - c.y : b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const hw = Math.max(half(t), 0.04);
    left.push({ x: a.x + (dy / len) * hw, y: a.y - (dx / len) * hw });
    right.push({ x: a.x - (dy / len) * hw, y: a.y + (dx / len) * hw });
  }
  return smooth([...left, ...right.reverse()]);
}

// Smoldering: a single thin curl off the right of the word, a hint rather
// than a plume. Beats in seconds: [rise, sway], unequal so it never settles
// into a visible loop.
const SMOLDER_STRANDS: Strand[] = [[27.5, 5, 18, 6, 1.2, 0.9, 0.6]];
const SMOLDER_BEATS: [number, number][] = [[6.3, 8.9]];
// Kindling: the same curl, off its tallest tongue.
const KINDLE_STRANDS: Strand[] = [[35.2, -0.6, 13, 5, 1.1, 1.6, 0.45]];
const KINDLE_BEATS: [number, number][] = [[5.7, 7.9]];

// A spark: where it leaves the word, how far it flies, its period and its
// first delay (seconds). It is unseen most of its period.
type Spark = [x: number, y: number, dx: number, dy: number, period: number, delay: number];
const SMOLDER_SPARKS: Spark[] = [[26, 9.5, 2.2, -12, 7.9, 2.6]];
const KINDLE_SPARKS: Spark[] = [
  [30, 8.5, 2.6, -15, 3.7, 0.4],
  [22, 11, 1.4, -13, 4.9, 2.2],
  [11, 13, -1.2, -10, 6.3, 3.6],
];

// Kindling: a lopsided little fire under the word, as a real one burns:
// low and thin on the left, building to the right, where the tallest
// tongues lean out past the word's end and rise over it. Tongue heights,
// spacing and flicker beats are all uneven. Built like the fire: tongue()
// shapes over a field, one red edge around the union, same colours.
const KINDLE_FIELD =
  "M0.4 15.8C0.2 14.6 1.2 14 2.8 14C5.6 14 7.8 13.3 11 13.1C14.4 12.9 16.8 12.5 20.4 12.3" +
  "C24 12.1 26.6 11.7 30 11.8C33.2 11.9 35.8 11.5 37.5 12.6C38.9 13.5 39.1 15 38.7 16.2" +
  "C38.3 17.4 36.8 17.9 34.6 17.8C31.2 17.6 28.8 18.1 25.2 17.9C21.8 17.7 19 17.4 15.4 17.5" +
  "C11.8 17.6 8.8 17.1 5.6 17.3C2.8 17.4 0.6 17.2 0.4 15.8Z";
const KINDLE_TONGUES: Tongue[] = [
  [0.9, 15.4, 1.7, 5.6, -1, -0.9],
  [6.4, 13.8, 1.7, 3.4, 0.3, 0.7],
  [12.2, 13.4, 2, 5.2, 0.6, -0.8],
  [19.4, 12.8, 2.2, 6.6, 0.9, 1],
  [25.8, 12.4, 2.4, 9.4, 1.4, -1.2],
  [31.4, 12.4, 2.6, 13.4, 2.2, 1.6],
  [37.2, 13.8, 2.1, 9.6, 2.6, 1.4],
];
// Flicker [duration, delay] per tongue, in seconds: no two alike.
const KINDLE_FLICKER: [number, number][] = [
  [1.13, -0.2],
  [0.87, -0.9],
  [1.41, -0.45],
  [0.96, -1.3],
  [1.27, -0.6],
  [0.79, -0.1],
  [1.06, -0.75],
];
const KINDLE_PATHS = KINDLE_TONGUES.map(tongue);
// The fire's colours over the kindling's height: yellow at the base, orange
// up the tall tongues, red only at their tips.
const KINDLE_STOPS: [number, string][] = [
  [17.5, "#fef9c3"],
  [15, "#fde047"],
  [13, "#fbbf24"],
  [10.5, "#fb923c"],
  [7.5, "#f97316"],
  [4, "#e2401b"],
  [0.5, "#dc2626"],
];

// Flickering: the fire catching. A short bed of embers under the end of the
// word (where kindling builds) and three little tongues growing to the right,
// the tallest licking up past the "d": two-thirds of the kindling's height and
// none on the left half, so it is plainly less. Smaller tongues flicker faster.
const FLICKER_FIELD =
  "M22.2 15C22 14.2 22.9 13.8 24.2 13.8C26.6 13.7 28.8 13.4 31.6 13.3" +
  "C34.2 13.2 36.4 13.1 37.9 13.8C38.9 14.3 39.1 15.2 38.7 15.9" +
  "C38.3 16.6 37.2 16.8 35.6 16.7C33.2 16.6 31.4 16.9 28.8 16.7" +
  "C26.6 16.5 25 16.7 23.6 16.5C22.6 16.4 22.3 15.7 22.2 15Z";
const FLICKER_TONGUES: Tongue[] = [
  [25.8, 14.2, 1.4, 3.4, 0.4, -0.7],
  [31, 13.8, 1.8, 5.8, 1, 1.1],
  [36.4, 14, 1.9, 8.4, 2.2, 1.4],
];
const FLICKER_FLICKER: [number, number][] = [
  [0.83, -0.3],
  [1.09, -0.7],
  [0.91, -0.15],
];
const FLICKER_PATHS = FLICKER_TONGUES.map(tongue);
// The kindling's colours over this smaller fire's height.
const FLICKER_STOPS: [number, string][] = [
  [16.8, "#fef9c3"],
  [14.8, "#fde047"],
  [13, "#fbbf24"],
  [11, "#fb923c"],
  [9, "#f97316"],
  [7.2, "#e2401b"],
  [5.6, "#dc2626"],
];
// The same curl of smoke, off the taller tongue's tip.
const FLICKER_STRANDS: Strand[] = [[38.8, 5.8, 14, 4.5, 1.15, 1.2, 0.5]];
const FLICKER_BEATS: [number, number][] = [[6, 8.4]];
const FLICKER_SPARKS: Spark[] = [
  [33, 9, 2.4, -13, 5.3, 1.1],
  [27, 12, 1, -10, 7.1, 3.9],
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
          r="0.5"
          style={v({ "--dx": `${dx}px`, "--dy": `${dy}px`, "--d": `${period}s`, "--delay": `${delay}s` })}
        />
      ))}
    </g>
  );
}

/**
 * Smoke: an outer group sways from the strand's base, the strand
 * inside rises, stretches and dissolves. Pale and faint, densest just above
 * the word, gone by the top of the line above.
 */
function Smoke({ id, strands, beats }: { id: string; strands: Strand[]; beats: [number, number][] }) {
  const top = Math.min(...strands.map(([, y, h]) => y - h));
  const bottom = Math.max(...strands.map(([, y]) => y));
  return (
    <>
      <defs>
        <linearGradient
          id={`${id}-smoke`}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1={bottom}
          x2="0"
          y2={top}
        >
          <stop offset="0" stopColor="#f5f5f4" stopOpacity="0.1" />
          <stop offset="0.12" stopColor="#f5f5f4" stopOpacity="0.85" />
          <stop offset="0.4" stopColor="#d6d3d1" stopOpacity="0.5" />
          <stop offset="0.75" stopColor="#a8a29e" stopOpacity="0.2" />
          <stop offset="1" stopColor="#a8a29e" stopOpacity="0" />
        </linearGradient>
      </defs>
      <g fill={`url(#${id}-smoke)`} opacity="0.75">
        {strands.map((s, i) => (
          <g
            key={i}
            className="binge-sway"
            style={v({ "--d": `${beats[i][1]}s`, "--delay": `${-i * 2.9}s` })}
          >
            <path
              className="binge-strand"
              d={strand(s)}
              style={v({ "--d": `${beats[i][0]}s`, "--delay": `${-i * 1.9 - 0.7}s` })}
            />
          </g>
        ))}
      </g>
    </>
  );
}

/** A faint warm glow behind the foot of the word. */
function Glow({
  id,
  cx = 18,
  cy,
  rx,
  ry,
  strength,
}: {
  id: string;
  cx?: number;
  cy: number;
  rx: number;
  ry: number;
  strength: number;
}) {
  return (
    <>
      <defs>
        <radialGradient id={`${id}-glow`}>
          <stop offset="0" stopColor="#f97316" stopOpacity={strength} />
          <stop offset="0.55" stopColor="#ea580c" stopOpacity={strength * 0.35} />
          <stop offset="1" stopColor="#ea580c" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse className="binge-haze" cx={cx} cy={cy} rx={rx} ry={ry} fill={`url(#${id}-glow)`} />
    </>
  );
}

const svgClass = "pointer-events-none absolute left-0 top-0 -z-10 h-[1.3333em] w-[3em]";

/** Stage 1: the word smoking, warm at its foot, now and then a spark. */
function Smolder() {
  const id = useId();
  return (
    <span className="relative isolate ml-[0.15em] mr-[0.15em] inline-block">
      <svg aria-hidden viewBox="0 0 36 16" overflow="visible" className={svgClass}>
        <Glow id={id} cy={12.5} rx={20} ry={5.5} strength={0.45} />
        <Smoke id={id} strands={SMOLDER_STRANDS} beats={SMOLDER_BEATS} />
        <Sparks sparks={SMOLDER_SPARKS} />
      </svg>
      <span style={{ color: "#fcd34d", textShadow: "0 1px 3px rgb(234 88 12 / 0.65)" }}>
        binged
      </span>
    </span>
  );
}

/**
 * A small fire under the word (stages 2 and 3), built like the fire:
 * tongue() shapes over a field, one red edge around the union, the fire's
 * colours over its own height, plus a glow, a curl of smoke and sparks.
 */
function SmallFire({
  field,
  tongues,
  flicker,
  stops,
  glow,
  strands,
  beats,
  sparks,
  margin,
  text,
}: {
  field: string;
  tongues: string[];
  flicker: [number, number][];
  stops: [number, string][];
  glow: { cx: number; cy: number; rx: number; ry: number; strength: number };
  strands: Strand[];
  beats: [number, number][];
  sparks: Spark[];
  margin: string;
  text: CSSProperties;
}) {
  const id = useId();
  const top = stops[stops.length - 1][0];
  const bottom = stops[0][0];
  return (
    <span className={`relative isolate inline-block ${margin}`}>
      <svg aria-hidden viewBox="0 0 36 16" overflow="visible" className={svgClass}>
        <defs>
          <linearGradient
            id={`${id}-flame`}
            gradientUnits="userSpaceOnUse"
            x1="0"
            y1={bottom}
            x2="0"
            y2={top}
          >
            {stops.map(([y, c]) => (
              <stop key={y} offset={r((bottom - y) / (bottom - top))} stopColor={c} />
            ))}
          </linearGradient>
        </defs>
        <Glow id={id} {...glow} />
        <Smoke id={id} strands={strands} beats={beats} />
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
            <path d={field} />
            {tongues.map((d, i) => (
              <path
                key={i}
                d={d}
                className="binge-tongue"
                style={v({ "--d": `${flicker[i][0]}s`, "--delay": `${flicker[i][1]}s` })}
              />
            ))}
          </g>
        ))}
        <Sparks sparks={sparks} />
      </svg>
      <span style={text}>binged</span>
    </span>
  );
}

/** Stage 2: the fire catching, two little tongues at the word's foot. */
function Flickering() {
  return (
    <SmallFire
      field={FLICKER_FIELD}
      tongues={FLICKER_PATHS}
      flicker={FLICKER_FLICKER}
      stops={FLICKER_STOPS}
      glow={{ cx: 28, cy: 14.5, rx: 20, ry: 6, strength: 0.5 }}
      strands={FLICKER_STRANDS}
      beats={FLICKER_BEATS}
      sparks={FLICKER_SPARKS}
      margin="ml-[0.15em] mr-[0.3em]"
      text={{ color: "#fde68a", textShadow: "0 1px 3px rgb(234 88 12 / 0.75)" }}
    />
  );
}

/** Stage 3: a lopsided little fire under the word, building to the right. */
function Kindling() {
  return (
    <SmallFire
      field={KINDLE_FIELD}
      tongues={KINDLE_PATHS}
      flicker={KINDLE_FLICKER}
      stops={KINDLE_STOPS}
      glow={{ cx: 21, cy: 15.5, rx: 24, ry: 7, strength: 0.5 }}
      strands={KINDLE_STRANDS}
      beats={KINDLE_BEATS}
      sparks={KINDLE_SPARKS}
      margin="ml-[0.45em] mr-[0.45em]"
      text={{ color: "#fed7aa", textShadow: "0 0 2px rgb(69 10 10 / 0.9)" }}
    />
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
        {stage === "smoldering" ? (
          <Smolder />
        ) : stage === "flickering" ? (
          <Flickering />
        ) : stage === "kindling" ? (
          <Kindling />
        ) : (
          <Fire />
        )}
      </span>
      <span className="sr-only">{LABEL[level as Exclude<BingeLevel, 0>]}</span>
    </>
  );
}
