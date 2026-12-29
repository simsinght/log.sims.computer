/**
 * How big a show's title logo is drawn on a home tile: by visual area, not
 * by a fixed height, so a compact, squarish logo (Peep Show, Fool Night)
 * reads as well as a wide wordmark (Slow Horses). Pure.
 *
 * The logo's content (its box inside the image, transparent padding
 * trimmed: ShowLogo.box) is sized to about `area` square px at its aspect
 * ratio; capped at `maxH` tall and `maxW` wide (a wide logo is capped by
 * width, as before); then, where the height cap allows, at least `minW`
 * wide. The image is drawn larger than the content box by the padding and
 * shifted so the content sits at the box's bottom-left.
 */
export interface LogoSizing {
  area: number;
  maxH: number;
  maxW: number;
  minW: number;
}

/** Next up's tiles: ~121px of text width beside the check (402pt phone, two per row). */
export const NEXT_UP_LOGO: LogoSizing = { area: 2800, maxH: 46, maxW: 121, minW: 57 };
/** Activity's cards: 146px stills, 8px padding a side. */
export const ACTIVITY_LOGO: LogoSizing = { area: 2200, maxH: 40, maxW: 130, minW: 61 };

export interface LogoLayout {
  // The content box drawn, px.
  w: number;
  h: number;
  // The whole image, px, and how far it is shifted left and up.
  imgW: number;
  imgH: number;
  left: number;
  top: number;
}

export function logoLayout(
  aspectRatio: number,
  box: { x: number; y: number; w: number; h: number } | undefined,
  s: LogoSizing,
): LogoLayout {
  const b = box ?? { x: 0, y: 0, w: 1, h: 1 };
  const a = (aspectRatio * b.w) / b.h; // the content's width / height
  let h = Math.sqrt(s.area / a);
  let w = h * a;
  if (h > s.maxH) {
    h = s.maxH;
    w = h * a;
  }
  if (w > s.maxW) {
    w = s.maxW;
    h = w / a;
  }
  if (w < s.minW && h < s.maxH) {
    w = Math.min(s.minW, s.maxH * a);
    h = w / a;
  }
  const imgW = w / b.w;
  const imgH = h / b.h;
  const r = (v: number) => Math.round(v * 10) / 10;
  return { w: r(w), h: r(h), imgW: r(imgW), imgH: r(imgH), left: r(b.x * imgW), top: r(b.y * imgH) };
}
