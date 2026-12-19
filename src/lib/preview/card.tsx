/**
 * Draws a link-preview card (1200x630) with next/og (satori + resvg, built
 * into Next), then re-encodes it as JPEG (./jpeg.ts): a photo backdrop as
 * PNG is ~1 MB, as JPEG ~100 KB.
 *
 * Layouts (./data.ts picks one):
 *  - backdrop: shows, seasons, episodes. The backdrop (an episode's still
 *    when it has one) full-bleed under a dark gradient; the show title large
 *    bottom-left, "Season 2" / "S2E9 · Title" under it; a season's poster on
 *    the right.
 *  - portrait: a TMDB person: their photo on the left, the name.
 *  - avatar: a profile: the avatar in a large circle, the name, "@handle".
 *    With posters (./profilePosters.ts: favorites, then recent watches) the
 *    same layout sits on a quiet backdrop: a faint gradient of the posters'
 *    colours and the posters themselves, small, dim and scattered, under
 *    a scrim that is darkest behind the avatar and text. No posters: the
 *    plain dark card.
 * Every card has the small tvlog mark (icon + wordmark) top-left and no
 * tagline. A missing photo just leaves the dark background.
 *
 * One font: Arimo Bold (assets/og/fonts, OFL, metric-compatible with Arial,
 * which the app's UI uses), subset to Latin/Greek/Cyrillic, 88 KB. Glyphs
 * outside it (CJK, emoji) are dropped from the text rather than drawn as
 * boxes.
 */
import fs from "node:fs";
import path from "node:path";
import type { CSSProperties, ReactNode } from "react";
import { ImageResponse } from "next/og";
import { decodePng } from "./png";
import { encodeJpeg } from "./jpeg";
import { backdropColors, backdropTone, tileColor, type Rgb } from "./tint";
import type { CardLayout } from "./data";
import type { PreviewText } from "./meta";

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;
export const JPEG_QUALITY = 82;

const BG = "#0a0a0a";
const FG = "#ededed";
const MUTED = "#c8c8c8";

let assets: { font: Buffer; mark: string } | null = null;

/** The font and the mark, read once (traced into the build: next.config.ts). */
function loadAssets(): { font: Buffer; mark: string } {
  if (assets) return assets;
  const root = process.cwd();
  const font = fs.readFileSync(path.join(root, "assets/og/fonts/Arimo-Bold-subset.ttf"));
  // The app icon without its background square, cropped to the drawing
  // (the same crop as components/TvlogMark.tsx).
  const svg = fs
    .readFileSync(path.join(root, "assets/icon/tvlog-icon.svg"), "utf8")
    .replace(/<rect width="1024" height="1024"[^>]*\/>/, "")
    .replace(/viewBox="0 0 1024 1024" width="1024" height="1024"/, 'viewBox="130 90 712 790" width="712" height="790"');
  const mark = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  assets = { font, mark };
  return assets;
}

// Characters the subset font has: Basic Latin through Latin Extended-B,
// combining marks, Greek, Cyrillic, general punctuation, € and ™.
const UNSUPPORTED = /[^ -~ -ɏ̀-ͯͰ-ϿЀ-ӿ -⁯€™]/gu;

/** Text the font can draw, whitespace tidied, cut to `max` characters with "…". */
export function drawable(text: string, max: number): string {
  const s = text.replace(UNSUPPORTED, "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.·\-–—]+$/, "")}…`;
}

/** Title size by length: short titles big, long ones still on two lines at most. */
export function headingSize(text: string, layout: CardLayout): number {
  const n = text.length;
  const wide = layout === "backdrop";
  if (n <= 12) return wide ? 104 : 84;
  if (n <= 20) return wide ? 88 : 72;
  if (n <= 32) return wide ? 72 : 60;
  return wide ? 60 : 50;
}

function Mark({ src, onPhoto }: { src: string; onPhoto: boolean }) {
  return (
    <div
      style={{
        position: "absolute",
        top: 40,
        left: 56,
        display: "flex",
        alignItems: "center",
        opacity: onPhoto ? 0.95 : 0.85,
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
      <img src={src} width={40} height={44} />
      <div style={{ marginLeft: 10, fontSize: 32, color: FG, letterSpacing: -0.5 }}>tvlog</div>
    </div>
  );
}

function Lines({ text, layout, maxWidth }: { text: PreviewText; layout: CardLayout; maxWidth: number }) {
  const heading = drawable(text.heading, 60);
  const sub = text.subheading ? drawable(text.subheading, layout === "backdrop" ? 56 : 44) : "";
  const size = headingSize(heading, layout);
  return (
    <div style={{ display: "flex", flexDirection: "column", maxWidth }}>
      <div
        style={{
          fontSize: size,
          lineHeight: 1.04,
          color: "#ffffff",
          letterSpacing: size > 80 ? -2 : -1,
          // (satori rejects an undefined style value: only set when used)
          ...(layout === "backdrop" ? { textShadow: "0 2px 16px rgba(0,0,0,0.45)" } : {}),
          // At most two lines.
          display: "block",
          lineClamp: 2,
        }}
      >
        {heading}
      </div>
      {sub ? (
        <div style={{ fontSize: layout === "backdrop" ? 44 : 38, color: MUTED, marginTop: 14, lineHeight: 1.15, display: "block", lineClamp: 1 }}>
          {sub}
        </div>
      ) : null}
    </div>
  );
}

export interface CardInput {
  layout: CardLayout;
  text: PreviewText;
  /** The "note" layout's own parts (./data.ts PreviewData.note). */
  note?: { text: string; authorName: string; line: string; episodeTitle: string | null };
  /** The author's avatar (data: URI) for the "note" layout, or null. */
  avatar?: string | null;
  /** data: URIs (./remoteImage.ts), or null. */
  photo: string | null;
  poster: string | null;
  /** A profile card's backdrop posters (data: URIs, small), favorites first. */
  backdrop?: string[];
}

function Backdrop({ input, mark }: { input: CardInput; mark: string }) {
  const { photo, poster } = input;
  return (
    <div style={{ width: CARD_WIDTH, height: CARD_HEIGHT, display: "flex", position: "relative", background: BG }}>
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
        <img src={photo} width={CARD_WIDTH} height={675} style={{ position: "absolute", top: -22, left: 0, objectFit: "cover" }} />
      ) : (
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: CARD_WIDTH,
            height: CARD_HEIGHT,
            backgroundImage: "linear-gradient(135deg, #1c1c1c 0%, #0a0a0a 70%)",
          }}
        />
      )}
      {photo ? (
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: CARD_WIDTH,
            height: CARD_HEIGHT,
            backgroundImage:
              "linear-gradient(to top, rgba(10,10,10,0.94) 0%, rgba(10,10,10,0.78) 30%, rgba(10,10,10,0.25) 62%, rgba(10,10,10,0.05) 80%, rgba(10,10,10,0.45) 100%)",
          }}
        />
      ) : null}
      <Mark src={mark} onPhoto={Boolean(photo)} />
      <div
        style={{
          position: "absolute",
          left: 56,
          right: 56,
          bottom: 52,
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "space-between",
        }}
      >
        <Lines text={input.text} layout="backdrop" maxWidth={poster ? 820 : 1088} />
        {poster ? (
          // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
          <img
            src={poster}
            width={200}
            height={300}
            style={{ borderRadius: 12, objectFit: "cover", boxShadow: "0 12px 40px rgba(0,0,0,0.6)", border: "2px solid rgba(255,255,255,0.15)" }}
          />
        ) : null}
      </div>
    </div>
  );
}

function Portrait({ input, mark }: { input: CardInput; mark: string }) {
  const { photo } = input;
  const round = input.layout === "avatar";
  const initial = [...drawable(input.text.heading, 60)][0]?.toUpperCase() ?? "";
  const side = round ? 300 : 0;
  return (
    <div
      style={{
        width: CARD_WIDTH,
        height: CARD_HEIGHT,
        display: "flex",
        alignItems: "center",
        position: "relative",
        ...(input.backdrop?.length ? {} : { backgroundImage: "linear-gradient(135deg, #1a1a1a 0%, #0a0a0a 65%)" }),
      }}
    >
      <Mark src={mark} onPhoto={Boolean(input.backdrop?.length)} />
      {round ? (
        <div style={{ display: "flex", marginLeft: 110, width: side, height: side }}>
          {photo ? (
            // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
            <img src={photo} width={side} height={side} style={{ borderRadius: side / 2, objectFit: "cover", border: "4px solid #262626" }} />
          ) : (
            <div
              style={{
                width: side,
                height: side,
                borderRadius: side / 2,
                background: "#262626",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 140,
                color: "#8a8a8a",
              }}
            >
              {initial}
            </div>
          )}
        </div>
      ) : (
        <div style={{ display: "flex", marginLeft: 110, width: 280, height: 420, borderRadius: 16, background: "#262626", overflow: "hidden" }}>
          {photo ? (
            // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
            <img src={photo} width={280} height={420} style={{ objectFit: "cover" }} />
          ) : (
            <div style={{ width: 280, height: 420, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 140, color: "#8a8a8a" }}>
              {initial}
            </div>
          )}
        </div>
      )}
      <div style={{ display: "flex", marginLeft: 64, width: 1200 - 110 - 300 - 64 - 72 }}>
        <Lines text={input.text} layout={input.layout} maxWidth={1200 - 110 - 300 - 64 - 72} />
      </div>
    </div>
  );
}


/** How much of a note the card draws: about four lines, word boundary, "…". */
export const NOTE_CARD_CHARS = 270;

function NoteCard({ input, mark }: { input: CardInput; mark: string }) {
  const { photo, avatar } = input;
  const n = input.note!;
  const line = drawable(n.line, 70);
  const title = n.episodeTitle ? drawable(n.episodeTitle, 60) : "";
  const text = drawable(n.text, NOTE_CARD_CHARS);
  const author = drawable(n.authorName, 40);
  const initial = [...author][0]?.toUpperCase() ?? "";
  return (
    <div style={{ width: CARD_WIDTH, height: CARD_HEIGHT, display: "flex", position: "relative", background: BG }}>
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
        <img src={photo} width={CARD_WIDTH} height={675} style={{ position: "absolute", top: -22, left: 0, objectFit: "cover" }} />
      ) : (
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: CARD_WIDTH,
            height: CARD_HEIGHT,
            backgroundImage: "linear-gradient(135deg, #1c1c1c 0%, #0a0a0a 70%)",
          }}
        />
      )}
      {photo ? (
        // The note page's header: the art fading into the page's dark
        // background, here deeper so four lines of text stay readable.
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: CARD_WIDTH,
            height: CARD_HEIGHT,
            backgroundImage:
              "linear-gradient(to top, rgba(10,10,10,0.97) 0%, rgba(10,10,10,0.9) 45%, rgba(10,10,10,0.55) 72%, rgba(10,10,10,0.35) 100%)",
          }}
        />
      ) : null}
      <Mark src={mark} onPhoto={Boolean(photo)} />
      <div style={{ position: "absolute", left: 56, right: 56, bottom: 46, display: "flex", flexDirection: "column" }}>
        {line ? <div style={{ fontSize: 28, color: "#a3a3a3", display: "block", lineClamp: 1 }}>{line}</div> : null}
        {title ? (
          <div style={{ fontSize: 44, color: "#ffffff", marginTop: 8, lineHeight: 1.1, letterSpacing: -0.5, display: "block", lineClamp: 1 }}>
            {title}
          </div>
        ) : null}
        <div style={{ fontSize: 34, color: FG, marginTop: 22, lineHeight: 1.32, display: "block", lineClamp: 4 }}>{text}</div>
        <div style={{ display: "flex", alignItems: "center", marginTop: 26 }}>
          {avatar ? (
            // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
            <img src={avatar} width={48} height={48} style={{ borderRadius: 24, objectFit: "cover" }} />
          ) : (
            <div
              style={{
                width: 48,
                height: 48,
                borderRadius: 24,
                background: "#262626",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 24,
                color: "#a3a3a3",
              }}
            >
              {initial}
            </div>
          )}
          <div style={{ marginLeft: 14, fontSize: 28, color: MUTED }}>{author}</div>
        </div>
      </div>
    </div>
  );
}

/**
 * Each poster's colour: the posters drawn tiny (16x24) by the same renderer
 * and averaged, weighted toward saturated, bright pixels so a poster's
 * colour wins over its black borders and grey type. Deterministic.
 */
export async function posterColors(images: string[], font: Buffer): Promise<Rgb[]> {
  if (!images.length) return [];
  const W = 16;
  const H = 24;
  const res = new ImageResponse(
    <div style={{ display: "flex", width: W * images.length, height: H, background: "#000" }}>
      {images.map((src, i) => (
        // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
        <img key={i} src={src} width={W} height={H} style={{ objectFit: "cover" }} />
      ))}
    </div>,
    { width: W * images.length, height: H, fonts: [{ name: "Arimo", data: font, weight: 700, style: "normal" }] },
  );
  const img = decodePng(new Uint8Array(await res.arrayBuffer()));
  return images.map((_, i) => tileColor(img.data, img.width, i * W, (i + 1) * W, H));
}

function Layer({ children, style }: { children?: ReactNode; style?: CSSProperties }) {
  return (
    <div style={{ position: "absolute", top: 0, left: 0, width: CARD_WIDTH, height: CARD_HEIGHT, display: "flex", ...style }}>
      {children}
    </div>
  );
}

/** Where a small backdrop poster goes: its left, top, width (2:3) and tilt. */
interface Slot {
  x: number;
  y: number;
  w: number;
  rot: number;
}

// A loose scatter around the edges, sizes varied, slightly tilted;
// hand-placed (fixed, so a card is the same for the same posters) clear of
// the mark, the avatar and the name. Favorites take the first slots.
const SLOTS: Slot[] = [
  { x: 250, y: 18, w: 72, rot: -6 },
  { x: 420, y: -36, w: 96, rot: 4 },
  { x: 600, y: 30, w: 64, rot: -3 },
  { x: 760, y: -20, w: 88, rot: 7 },
  { x: 930, y: 40, w: 70, rot: -5 },
  { x: 1080, y: -10, w: 100, rot: 3 },
  { x: 1110, y: 190, w: 76, rot: -7 },
  { x: 1050, y: 400, w: 90, rot: 5 },
  { x: 880, y: 470, w: 72, rot: -4 },
  { x: 690, y: 500, w: 98, rot: 6 },
  { x: 500, y: 460, w: 66, rot: -6 },
  { x: 330, y: 520, w: 86, rot: 3 },
  { x: 120, y: 500, w: 74, rot: -5 },
  { x: -24, y: 380, w: 92, rot: 6 },
];
// The order slots are filled in, so a handful of posters still spreads
// round the card (favorites first: the top right, then the bottom, ...).
const SLOT_SPREAD = [5, 9, 1, 12, 7, 3, 11, 0, 8, 4, 13, 6, 2, 10];

/**
 * The profile card's backdrop, under the unchanged avatar layout: a faint
 * gradient of the posters' colours, the posters small and dim in their
 * slots (favorites first; each once, or twice when there are only a few),
 * then a
 * scrim darkest behind the avatar and the text.
 */
function PosterBackdrop({ images, colors }: { images: string[]; colors: Rgb[] | null }) {
  const tones = colors?.length ? backdropColors(colors).map((c) => backdropTone(c, 0.3, 0.6)) : null;
  const stops = tones ? (tones.length === 1 ? [tones[0], BG] : tones) : null;
  // Each poster once; only a handful (under seven) fill twice their number
  // of slots, spread round the card, so the card doesn't look empty.
  const n = images.length;
  const slots = SLOT_SPREAD.slice(0, Math.min(SLOTS.length, n >= 7 ? n : n * 2)).map((i) => SLOTS[i]);
  return (
    <>
      <Layer
        style={
          stops
            ? { backgroundImage: `linear-gradient(120deg, ${stops.map((t, i) => `${t} ${Math.round((i / (stops.length - 1)) * 100)}%`).join(", ")})` }
            : { background: BG }
        }
      />
      <Layer>
        {slots.map((slot, i) => (
          // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
          <img
            key={i}
            src={images[(i + Math.floor(i / n)) % n]}
            width={slot.w}
            height={Math.round(slot.w * 1.5)}
            style={{
              position: "absolute",
              left: slot.x,
              top: slot.y,
              borderRadius: 6,
              objectFit: "cover",
              opacity: 0.45,
              ...(slot.rot ? { transform: `rotate(${slot.rot}deg)` } : {}),
            }}
          />
        ))}
      </Layer>
      <Layer
        style={{
          backgroundImage:
            "radial-gradient(circle at 40% 50%, rgba(10,10,10,0.8) 0%, rgba(10,10,10,0.72) 25%, rgba(10,10,10,0.55) 50%, rgba(10,10,10,0.42) 75%, rgba(10,10,10,0.38) 100%)",
        }}
      />
    </>
  );
}

/** The card as JPEG bytes. Throws on a render failure. */
export async function renderCard(cardInput: CardInput): Promise<Uint8Array> {
  const { font, mark } = loadAssets();
  // A profile's tinted backdrop; when it can't be had, the dark card.
  const images = cardInput.layout === "avatar" ? (cardInput.backdrop ?? []) : [];
  const colors = images.length ? await posterColors(images, font).catch(() => null) : null;
  const backdrop = images.length ? <PosterBackdrop images={images} colors={colors} /> : null;
  const input = backdrop ? cardInput : { ...cardInput, backdrop: [] };
  const element =
    input.layout === "backdrop" ? (
      <Backdrop input={input} mark={mark} />
    ) : input.layout === "note" && input.note ? (
      <NoteCard input={input} mark={mark} />
    ) : (
      <Portrait input={input} mark={mark} />
    );
  const res = new ImageResponse(
    <div style={{ display: "flex", fontFamily: "Arimo", width: CARD_WIDTH, height: CARD_HEIGHT, position: "relative", background: BG }}>
      {backdrop}
      {element}
    </div>,
    {
      width: CARD_WIDTH,
      height: CARD_HEIGHT,
      fonts: [{ name: "Arimo", data: font, weight: 700, style: "normal" }],
    },
  );
  const png = new Uint8Array(await res.arrayBuffer());
  return encodeJpeg(decodePng(png), JPEG_QUALITY);
}
