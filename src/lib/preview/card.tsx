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
 *  - profile: a profile with posters (./profilePosters.ts): the avatar,
 *    name and "@handle" in a row under the mark, up to five posters (their
 *    favorites, else what they watched lately) along the bottom.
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
import { ImageResponse } from "next/og";
import { decodePng } from "./png";
import { encodeJpeg } from "./jpeg";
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
  /** The "profile" layout's posters (data: URIs), in order. */
  posters?: string[];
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
        backgroundImage: "linear-gradient(135deg, #1a1a1a 0%, #0a0a0a 65%)",
      }}
    >
      <Mark src={mark} onPhoto={false} />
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

// Five posters span the card between its 56px margins.
export const PROFILE_POSTER_W = 200;
export const PROFILE_POSTER_H = 300;
const PROFILE_POSTER_GAP = 22;
const PROFILE_AVATAR = 120;

function ProfileAvatar({ photo, side, initial }: { photo: string | null; side: number; initial: string }) {
  return photo ? (
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
    <img src={photo} width={side} height={side} style={{ borderRadius: side / 2, objectFit: "cover", border: "3px solid #262626" }} />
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
        fontSize: Math.round(side / 2),
        color: "#8a8a8a",
      }}
    >
      {initial}
    </div>
  );
}

function PosterImg({ src, w, h, first, gap }: { src: string; w: number; h: number; first: boolean; gap: number }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
    <img
      src={src}
      width={w}
      height={h}
      style={{
        marginLeft: first ? 0 : gap,
        borderRadius: 12,
        objectFit: "cover",
        boxShadow: "0 12px 40px rgba(0,0,0,0.6)",
        border: "2px solid rgba(255,255,255,0.15)",
      }}
    />
  );
}

// Up to three posters: side by side on the right, the person on the left
// (one or two larger).
function sidePoster(n: number): { w: number; h: number } {
  return n <= 2 ? { w: 240, h: 360 } : { w: PROFILE_POSTER_W, h: PROFILE_POSTER_H };
}

function ProfileCard({ input, mark }: { input: CardInput; mark: string }) {
  const { photo } = input;
  const posters = (input.posters ?? []).slice(0, 5);
  const name = drawable(input.text.heading, 60);
  const sub = input.text.subheading ? drawable(input.text.subheading, 50) : "";
  const initial = [...name][0]?.toUpperCase() ?? "";
  const bg = {
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
    display: "flex",
    position: "relative" as const,
    backgroundImage: "linear-gradient(135deg, #1a1a1a 0%, #0a0a0a 65%)",
  };
  if (posters.length <= 3) {
    const { w, h } = sidePoster(posters.length);
    const postersWidth = posters.length * w + (posters.length - 1) * PROFILE_POSTER_GAP;
    const colWidth = CARD_WIDTH - 56 - postersWidth - 56 - 56;
    const size = colWidth < 450 ? (name.length <= 10 ? 60 : 46) : name.length <= 14 ? 64 : name.length <= 24 ? 56 : 48;
    return (
      <div style={bg}>
        <Mark src={mark} onPhoto={false} />
        <div style={{ position: "absolute", left: 56, top: 120, bottom: 56, width: colWidth, display: "flex", flexDirection: "column", justifyContent: "center" }}>
          <ProfileAvatar photo={photo} side={140} initial={initial} />
          <div style={{ fontSize: size, lineHeight: 1.06, color: "#ffffff", letterSpacing: -1, marginTop: 28, display: "block", lineClamp: 2 }}>{name}</div>
          {sub ? (
            // The handle is the point (their domain): smaller and on two lines rather than cut.
            <div
              style={{
                fontSize: colWidth < 450 ? 30 : 34,
                color: MUTED,
                marginTop: 10,
                lineHeight: 1.15,
                wordBreak: "break-all",
                display: "block",
                lineClamp: 2,
              }}
            >
              {sub}
            </div>
          ) : null}
        </div>
        <div style={{ position: "absolute", right: 56, top: (CARD_HEIGHT - h) / 2 + 20, display: "flex" }}>
          {posters.map((src, i) => (
            <PosterImg key={i} src={src} w={w} h={h} first={i === 0} gap={PROFILE_POSTER_GAP} />
          ))}
        </div>
      </div>
    );
  }
  const side = PROFILE_AVATAR;
  const textWidth = CARD_WIDTH - 56 - side - 32 - 56;
  return (
    <div style={bg}>
      <Mark src={mark} onPhoto={false} />
      <div style={{ position: "absolute", top: 104, left: 56, right: 56, display: "flex", alignItems: "center" }}>
        <ProfileAvatar photo={photo} side={side} initial={initial} />
        <div style={{ display: "flex", flexDirection: "column", marginLeft: 32, width: textWidth }}>
          <div style={{ fontSize: 62, lineHeight: 1.06, color: "#ffffff", letterSpacing: -1, display: "block", lineClamp: 1 }}>{name}</div>
          {sub ? <div style={{ fontSize: 36, color: MUTED, marginTop: 8, lineHeight: 1.15, display: "block", lineClamp: 1 }}>{sub}</div> : null}
        </div>
      </div>
      <div style={{ position: "absolute", left: 56, bottom: 56, display: "flex" }}>
        {posters.map((src, i) => (
          <PosterImg key={i} src={src} w={PROFILE_POSTER_W} h={PROFILE_POSTER_H} first={i === 0} gap={PROFILE_POSTER_GAP} />
        ))}
      </div>
    </div>
  );
}

/** The card as JPEG bytes. Throws on a render failure. */
export async function renderCard(input: CardInput): Promise<Uint8Array> {
  const { font, mark } = loadAssets();
  const element =
    input.layout === "backdrop" ? (
      <Backdrop input={input} mark={mark} />
    ) : input.layout === "note" && input.note ? (
      <NoteCard input={input} mark={mark} />
    ) : input.layout === "profile" && input.posters?.length ? (
      <ProfileCard input={input} mark={mark} />
    ) : (
      <Portrait input={input} mark={mark} />
    );
  const res = new ImageResponse(
    <div style={{ display: "flex", fontFamily: "Arimo", width: CARD_WIDTH, height: CARD_HEIGHT }}>{element}</div>,
    {
      width: CARD_WIDTH,
      height: CARD_HEIGHT,
      fonts: [{ name: "Arimo", data: font, weight: 700, style: "normal" }],
    },
  );
  const png = new Uint8Array(await res.arrayBuffer());
  return encodeJpeg(decodePng(png), JPEG_QUALITY);
}
