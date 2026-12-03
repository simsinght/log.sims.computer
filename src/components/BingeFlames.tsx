import { useId, type CSSProperties, type ReactNode } from "react";

/**
 * Drawn-flame takes on the fiery (level 3) binge word: flat, illustrative
 * flame shapes around "binged" rather than a gradient on the letters. Picked
 * by BINGE_FIERY_VARIANT in BingeBadge.
 *
 *  E  flame wall: a row of tongues rising behind the word, red outline,
 *     orange body, yellow at the base; the word in pale cream on top
 *  F  line art: two outlined flames (no fill) bracketing the word, each
 *     with a tongue drawn inside; the word in red
 *  G  licks: filled tongues climbing the word's two ends (two small on the
 *     left, three spreading on the right); the word in the ember gradient
 *  H  sticker: the word in bold cream with a red outline, in a full flame
 *     halo with a warm glow at its base and a few loose droplets
 *  I  swaying: G's licks, each tongue swaying on its own slow beat
 *
 * Drawing space: 1 unit = 1px at a 12px font, so the word's line box is
 * about 36 x 16 (baseline ~12.2, cap top ~3.6); the SVG maps that box onto
 * the word and lets the flames overflow it (never changing the line height).
 */

type Tongue = [bx: number, by: number, w: number, h: number, lean: number, curl: number];
type Drop = [x: number, y: number, size: number, lean: number];

const r = (n: number) => Math.round(n * 100) / 100;

/**
 * One tongue, drawn along an S-shaped spine from its base (bx, by) to a tip
 * `h` above: the spine drifts by `lean`, bows against the hook, then hooks
 * hard by `curl` at the very end (the sign is the hook's direction). The
 * body is widest just above the base (half-width ~w) and tapers to a point;
 * the outline is smoothed through the sampled edges. `open` leaves the base
 * off, for line art.
 */
function tongue([bx, by, w, h, lean, curl]: Tongue, open = false): string {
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
    // Normal to the spine.
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    const nx = -dy / len;
    const ny = dx / len;
    const hw = half(t);
    left.push({ x: a.x - nx * hw, y: a.y - ny * hw });
    right.push({ x: a.x + nx * hw, y: a.y + ny * hw });
  }
  const tip = spine(1);
  const pts = [...left, tip, ...right.reverse()];
  if (open) return smooth(pts, false);
  // Round the base a little below by.
  pts.push({ x: bx, y: by + w * 0.35 });
  return smooth(pts, true);
}

interface Pt {
  x: number;
  y: number;
}

/** A Catmull-Rom curve through `pts` as cubic Béziers. */
function smooth(pts: Pt[], closed: boolean): string {
  const n = pts.length;
  const at = (i: number) => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  let d = `M${r(pts[0].x)} ${r(pts[0].y)}`;
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    d +=
      `C${r(p1.x + (p2.x - p0.x) / 6)} ${r(p1.y + (p2.y - p0.y) / 6)} ` +
      `${r(p2.x - (p3.x - p1.x) / 6)} ${r(p2.y - (p3.y - p1.y) / 6)} ${r(p2.x)} ${r(p2.y)}`;
  }
  return closed ? d + "Z" : d;
}

/** A loose droplet: a small teardrop, point up, leaning by `lean`. */
function droplet(x: number, y: number, s: number, lean: number): string {
  return (
    `M${r(x)} ${r(y + s)}` +
    `C${r(x - s * 0.75)} ${r(y + s)} ${r(x - s * 0.7)} ${r(y + s * 0.1)} ${r(x + lean)} ${r(y - s * 0.9)}` +
    `C${r(x + s * 0.7)} ${r(y + s * 0.1)} ${r(x + s * 0.75)} ${r(y + s)} ${r(x)} ${r(y + s)}Z`
  );
}

// E: the wall. Uneven heights, hooks mostly alternating but not strictly
// (two in a row hook right near the middle), a couple of loose droplets.
const WALL: Tongue[] = [
  [-1.5, 11.5, 2.4, 7, -1.2, -2],
  [3.5, 11, 2.8, 11, -0.8, 2.2],
  [8.8, 11, 2.4, 8.4, 0.4, -1.8],
  [13.8, 11, 3, 13.2, -0.6, 2.6],
  [19.2, 11, 2.5, 9.7, 0.8, 2],
  [24.4, 11, 3, 14.1, 0.2, -2.6],
  [29.6, 11, 2.6, 8.8, 1, 1.8],
  [34.2, 11, 2.8, 11.4, 1.2, 2.4],
  [38.4, 11.5, 2.2, 6.6, 1.6, 1.6],
];
// Yellow hearts inside the wall's taller tongues.
const WALL_CORE: Tongue[] = [
  [3.5, 11.5, 1.6, 6, -0.3, 1],
  [13.8, 11.5, 1.8, 7.5, -0.3, 1.2],
  [24.4, 11.5, 1.8, 8, 0.1, -1.2],
  [34.2, 11.5, 1.6, 6.5, 0.6, 1.1],
];
const WALL_DROPS: Drop[] = [
  [18.2, -3.4, 0.85, 0.4],
  [30.8, -2.2, 0.75, -0.3],
];

// F: two drawn flames bracketing the word, each an outline with a smaller
// tongue inside, hooking in toward it.
const BRACKETS: Tongue[] = [
  [-4.4, 12.6, 3.3, 12, -0.4, 1.3],
  [-4.1, 12.6, 1.5, 6, 0.2, 0.6],
  [40.6, 12.6, 3.4, 14.5, 0.5, -1.5],
  [40.3, 12.6, 1.6, 7.5, -0.2, -0.7],
];

// G and I: licks climbing the word's ends, a small pair on the left and a
// bigger, spreading three on the right, hooking in over the letters.
const LICKS: Tongue[] = [
  [-5.4, 12.6, 1.5, 5.5, -0.2, 1],
  [-2.6, 12.6, 2.2, 9.5, 0.6, 1.8],
  [45.6, 12.6, 1.3, 5.5, 0.2, -1],
  [42.4, 12.6, 1.9, 10, -0.4, -1.8],
  [38.4, 12.6, 2.6, 15, -0.8, -2.6],
];
const LICK_CORES: Tongue[] = [
  [-2.6, 12.9, 1.2, 4.5, 0.3, 0.8],
  [38.4, 12.9, 1.4, 7, -0.4, -1.2],
];

// H: a fuller halo behind a bolder, wider word (~40 units).
const HALO: Tongue[] = [
  [-3.6, 12.5, 2.4, 7.4, -1.6, -2],
  [0.8, 10.5, 2.8, 10.2, -1.2, 2.2],
  [5.6, 9.5, 2.6, 12.7, -0.4, -2.4],
  [10.5, 9.5, 2.8, 9, 0.4, 2],
  [15.5, 9.5, 3, 13.5, -0.2, 2.6],
  [21, 9.5, 2.6, 9.8, 0.8, -2],
  [26, 9.5, 3, 13.1, 0.4, -2.6],
  [31, 9.5, 2.6, 9.4, 1, 2],
  [35.8, 10.5, 2.8, 11.5, 1.2, 2.4],
  [40.2, 11.5, 2.4, 8.2, 1.8, 2],
  [44.2, 12.5, 2, 5.7, 2, 1.6],
];
const HALO_CORE: Tongue[] = [
  [5.6, 11, 1.7, 7, -0.2, -1],
  [15.5, 11, 1.9, 8, -0.1, 1.1],
  [26, 11, 1.9, 7.5, 0.2, -1.1],
  [35.8, 11.5, 1.7, 6.5, 0.6, 1],
];
const HALO_DROPS: Drop[] = [
  [18.6, -5.2, 0.95, 0.5],
  [29.2, -4.2, 0.85, -0.4],
  [37.8, -2.6, 0.8, 0.5],
];

const FILL_RED = "#dc2626";
const OUTLINE = "#b91c1c";

const CREAM_WORD: CSSProperties = {
  color: "#fff4e0",
  // A dark rim so the pale letters hold against the orange behind them.
  textShadow: "0 0 1px #3b0a06, 0 0 1px #3b0a06, 0 0 2px #3b0a06",
};

function Wrap({
  children,
  word,
  className = "",
  wordStyle,
}: {
  children: ReactNode;
  word?: boolean;
  className?: string;
  wordStyle?: CSSProperties;
}) {
  return (
    <span className={`relative isolate inline-block ${className}`}>
      <svg
        aria-hidden
        viewBox="0 0 36 16"
        overflow="visible"
        className="pointer-events-none absolute left-0 top-0 -z-10 h-[1.3333em] w-[3em]"
      >
        {children}
      </svg>
      {word !== false && <span style={wordStyle}>binged</span>}
    </span>
  );
}

/** A vertical fire gradient in drawing units, base at y = `base`. */
function FireGradient({ id, top, base }: { id: string; top: number; base: number }) {
  return (
    <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="0" y1={base} x2="0" y2={top}>
      <stop offset="0" stopColor="#fbbf24" />
      <stop offset="0.22" stopColor="#fb923c" />
      <stop offset="0.6" stopColor="#f97316" />
      <stop offset="1" stopColor="#ea580c" />
    </linearGradient>
  );
}

export function FlameWall() {
  const id = useId();
  return (
    <Wrap className="ml-[0.25em]" wordStyle={CREAM_WORD}>
      <defs>
        <FireGradient id={`${id}f`} top={-4} base={11} />
      </defs>
      <g fill={`url(#${id}f)`} stroke={OUTLINE} strokeWidth="0.6" strokeLinejoin="round">
        {WALL.map((t, i) => (
          <path key={i} d={tongue(t)} />
        ))}
        {WALL_DROPS.map(([x, y, sz, l], i) => (
          <path key={`d${i}`} d={droplet(x, y, sz, l)} />
        ))}
      </g>
      <g fill="#fde047">
        {WALL_CORE.map((t, i) => (
          <path key={i} d={tongue(t)} />
        ))}
      </g>
    </Wrap>
  );
}

export function FlameLines() {
  const id = useId();
  return (
    <Wrap className="ml-[0.6em] mr-[0.6em] text-red-400">
      <defs>
        <linearGradient id={`${id}s`} gradientUnits="userSpaceOnUse" x1="0" y1="13" x2="0" y2="-5">
          <stop offset="0" stopColor="#fbbf24" />
          <stop offset="0.4" stopColor="#f97316" />
          <stop offset="1" stopColor="#ef4444" />
        </linearGradient>
      </defs>
      <g
        fill="none"
        stroke={`url(#${id}s)`}
        strokeWidth="0.85"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {BRACKETS.map((t, i) => (
          <path key={i} d={tongue(t)} />
        ))}
      </g>
    </Wrap>
  );
}

function Licks({ sway, wordStyle }: { sway?: boolean; wordStyle: CSSProperties }) {
  const id = useId();
  const cls = (i: number) => (sway ? `binge-sway binge-sway-${i % 3}` : undefined);
  return (
    <Wrap className="ml-[0.6em] mr-[0.95em]" wordStyle={wordStyle}>
      <defs>
        <FireGradient id={`${id}f`} top={-2} base={12.6} />
      </defs>
      <g fill={`url(#${id}f)`} stroke={OUTLINE} strokeWidth="0.55" strokeLinejoin="round">
        {LICKS.map((t, i) => (
          <path key={i} className={cls(i)} d={tongue(t)} />
        ))}
      </g>
      <g fill="#fde047">
        {LICK_CORES.map((t, i) => (
          <path key={i} className={cls(i === 0 ? 0 : 2)} d={tongue(t)} />
        ))}
      </g>
    </Wrap>
  );
}

export function FlameLicks({ wordStyle }: { wordStyle: CSSProperties }) {
  return <Licks wordStyle={wordStyle} />;
}

export function FlameSway({ wordStyle }: { wordStyle: CSSProperties }) {
  return <Licks sway wordStyle={wordStyle} />;
}

export function FlameSticker() {
  const id = useId();
  return (
    <span className="relative isolate ml-[0.55em] mr-[0.45em] inline-block h-[1.3333em] w-[3.4em] align-top">
      <svg
        aria-hidden
        viewBox="0 0 41 16"
        overflow="visible"
        className="pointer-events-none absolute left-0 top-0 h-[1.3333em] w-[3.4em]"
      >
        <defs>
          <FireGradient id={`${id}f`} top={-7} base={11} />
          <radialGradient id={`${id}g`} cy="0.6">
            <stop offset="0" stopColor="#fef3c7" />
            <stop offset="0.35" stopColor="#fde047" />
            <stop offset="0.75" stopColor="#fbbf24" />
            <stop offset="1" stopColor="#fb923c" stopOpacity="0" />
          </radialGradient>
        </defs>
        <g fill={`url(#${id}f)`} stroke={FILL_RED} strokeWidth="0.6" strokeLinejoin="round">
          {HALO.map((t, i) => (
            <path key={i} d={tongue(t)} />
          ))}
          {HALO_DROPS.map(([x, y, sz, l], i) => (
            <path key={`d${i}`} d={droplet(x, y, sz, l)} />
          ))}
        </g>
        <g fill="#fde047">
          {HALO_CORE.map((t, i) => (
            <path key={i} d={tongue(t)} />
          ))}
        </g>
        <ellipse cx="20.5" cy="8" rx="19" ry="4.6" fill={`url(#${id}g)`} />
        <text
          x="20.5"
          y="12.2"
          textAnchor="middle"
          fontSize="12"
          fontWeight="700"
          textLength="39"
          lengthAdjust="spacingAndGlyphs"
          fill="#fff7ea"
          stroke={FILL_RED}
          strokeWidth="1.6"
          strokeLinejoin="round"
          paintOrder="stroke"
        >
          binged
        </text>
      </svg>
    </span>
  );
}

/*
 * J–M: the fire lives ABOVE the word (and off its sides); nothing with a
 * contrast edge crosses the letters, which is what keeps the word legible.
 * Tongues rise from just above the cap line (~y 3) into the line above.
 */

// J and K: a wall of tongues standing on the word's top edge, plus one tall
// lick up each side from the baseline.
const ROOF: Tongue[] = [
  [0.8, 2.2, 2.6, 8.5, -0.9, -1.3],
  [6.2, 2.6, 3, 12, -0.4, 1.5],
  [11.8, 2.8, 2.6, 9, 0.3, -1.2],
  [17.4, 2.8, 3.1, 13, -0.2, 1.7],
  [23, 2.8, 2.7, 9.8, 0.5, -1.4],
  [28.6, 2.6, 3, 12.4, 0.4, 1.6],
  [34.4, 2.2, 2.6, 9, 1, 1.3],
];
const ROOF_SIDES: Tongue[] = [
  [-3.2, 12.4, 2.1, 10, -0.6, -1.3],
  [39.2, 12.4, 2.2, 12, 0.8, 1.5],
];
const ROOF_CORE: Tongue[] = [
  [6.3, 2.8, 1.3, 5.5, -0.2, 0.9],
  [17.5, 3, 1.4, 6, -0.1, 1],
  [28.7, 2.8, 1.4, 5.8, 0.1, 0.9],
  [-3.2, 12.6, 1, 5, -0.3, -0.7],
  [39.2, 12.6, 1.1, 5.5, 0.4, 0.8],
];

// L: a crown, one tongue growing out of the top of each letter (behind it),
// none at the sides.
const CROWN: Tongue[] = [
  [1.5, 4.6, 1.2, 9, -0.6, -1.2], // b's stem
  [8, 4.6, 1, 7.5, 0.2, 1], // i's dot
  [12.8, 6.4, 2, 10.5, -0.3, 1.4], // n
  [19.4, 6.4, 1.9, 8.5, 0.4, -1.2], // g
  [26, 6.4, 2.1, 11.5, 0.2, 1.5], // e
  [34.3, 4.6, 1.2, 8.5, 0.7, 1.2], // d's stem
];
const CROWN_CORE: Tongue[] = [
  [12.8, 6.6, 1.1, 5, -0.1, 0.7],
  [26, 6.6, 1.2, 5.6, 0.1, 0.8],
];

// M: a full halo above and around the sides, standing on a calm yellow
// field behind the letters (the fire's base), like the sticker reference.
const CROWN_HALO: Tongue[] = [
  [-2.8, 12.8, 2.4, 8, -1, -1.4],
  [-0.4, 6.5, 2.6, 9, -0.9, 1.4],
  [4.6, 4.4, 2.8, 11, -0.4, -1.5],
  [10, 4.4, 2.7, 8.6, 0.3, 1.3],
  [15.4, 4.4, 3, 12.5, -0.2, 1.7],
  [21, 4.4, 2.7, 9, 0.6, -1.4],
  [26.4, 4.4, 3, 12, 0.3, -1.6],
  [31.6, 4.4, 2.7, 8.8, 0.9, 1.4],
  [36.2, 6.5, 2.6, 10, 1.1, 1.5],
  [38.8, 12.8, 2.3, 7.5, 1.2, 1.3],
];
const CROWN_HALO_DROPS: Drop[] = [
  [12.6, -9.6, 0.85, 0.4],
  [29, -9, 0.8, -0.4],
];
// The field: a calm, flat yellow behind the letters, its top lost in the
// tongues' bases and its ends in the side licks.
const FIELD =
  "M-1.6 7.4C-1.6 5 0.4 3.6 3 3.6L33 3.6C35.6 3.6 37.6 5 37.6 7.4L37.6 12.4C37.6 14 36.4 14.9 34.6 14.9L1.4 14.9C-0.4 14.9 -1.6 14 -1.6 12.4Z";

const ROOF_WORD: CSSProperties = { color: "#fff4e0" };
const ROOT_WORD: CSSProperties = { color: "#fbbf24" };
const FIELD_WORD: CSSProperties = { color: "#7c1d0f" };

function Roof({ wordStyle }: { wordStyle: CSSProperties }) {
  const id = useId();
  return (
    <Wrap className="ml-[0.45em] mr-[0.5em]" wordStyle={wordStyle}>
      <defs>
        <FireGradient id={`${id}f`} top={-9} base={2.6} />
        <FireGradient id={`${id}s`} top={1} base={12.4} />
        <filter id={`${id}b`} x="-30%" y="-60%" width="160%" height="220%">
          <feGaussianBlur stdDeviation="2" />
        </filter>
      </defs>
      {/* A soft ember glow behind the letters: no edges to fight them. */}
      <ellipse cx="18" cy="7" rx="19" ry="5" fill="#9a3412" opacity="0.5" filter={`url(#${id}b)`} />
      {/* Outline the union, not each tongue: a fat red stroke under the
          fills, so only the fire's outer edge shows red. */}
      <g fill={OUTLINE} stroke={OUTLINE} strokeWidth="1.1" strokeLinejoin="round">
        {[...ROOF, ...ROOF_SIDES].map((t, i) => (
          <path key={i} d={tongue(t)} />
        ))}
      </g>
      {ROOF.map((t, i) => (
        <path key={i} fill={`url(#${id}f)`} d={tongue(t)} />
      ))}
      {ROOF_SIDES.map((t, i) => (
        <path key={`s${i}`} fill={`url(#${id}s)`} d={tongue(t)} />
      ))}
      <g fill="#fde047">
        {ROOF_CORE.map((t, i) => (
          <path key={i} d={tongue(t)} />
        ))}
      </g>
    </Wrap>
  );
}

export function FlameRoof() {
  return <Roof wordStyle={ROOF_WORD} />;
}

export function FlameRoofRoot() {
  return <Roof wordStyle={ROOT_WORD} />;
}

export function FlameCrown({ wordStyle }: { wordStyle: CSSProperties }) {
  const id = useId();
  return (
    <Wrap wordStyle={wordStyle}>
      <defs>
        <linearGradient id={`${id}f`} gradientUnits="userSpaceOnUse" x1="0" y1="6" x2="0" y2="-6">
          <stop offset="0" stopColor="#fb923c" />
          <stop offset="0.45" stopColor="#f97316" />
          <stop offset="1" stopColor="#dc2626" />
        </linearGradient>
      </defs>
      <g fill={`url(#${id}f)`}>
        {CROWN.map((t, i) => (
          <path key={i} d={tongue(t)} />
        ))}
      </g>
      <g fill="#fcd34d">
        {CROWN_CORE.map((t, i) => (
          <path key={i} d={tongue(t)} />
        ))}
      </g>
    </Wrap>
  );
}

export function FlameField() {
  const id = useId();
  return (
    <Wrap className="ml-[0.5em] mr-[0.45em]" wordStyle={FIELD_WORD}>
      <defs>
        <linearGradient id={`${id}f`} gradientUnits="userSpaceOnUse" x1="0" y1="5" x2="0" y2="-8">
          <stop offset="0" stopColor="#fde047" />
          <stop offset="0.25" stopColor="#fb923c" />
          <stop offset="0.65" stopColor="#f97316" />
          <stop offset="1" stopColor="#ea580c" />
        </linearGradient>
        <linearGradient id={`${id}g`} gradientUnits="userSpaceOnUse" x1="0" y1="3.6" x2="0" y2="14.9">
          <stop offset="0" stopColor="#fde047" />
          <stop offset="0.7" stopColor="#fde047" />
          <stop offset="1" stopColor="#fbbf24" />
        </linearGradient>
      </defs>
      {/* One red edge around the whole fire (tongues, droplets and field),
          drawn as a fat stroke under the fills. */}
      <g fill={FILL_RED} stroke={FILL_RED} strokeWidth="1.1" strokeLinejoin="round">
        {CROWN_HALO.map((t, i) => (
          <path key={i} d={tongue(t)} />
        ))}
        {CROWN_HALO_DROPS.map(([x, y, sz, l], i) => (
          <path key={`d${i}`} d={droplet(x, y, sz, l)} />
        ))}
        <path d={FIELD} />
      </g>
      <g fill={`url(#${id}f)`}>
        {CROWN_HALO.map((t, i) => (
          <path key={i} d={tongue(t)} />
        ))}
        {CROWN_HALO_DROPS.map(([x, y, sz, l], i) => (
          <path key={`d${i}`} d={droplet(x, y, sz, l)} />
        ))}
      </g>
      <path d={FIELD} fill={`url(#${id}g)`} />
    </Wrap>
  );
}
