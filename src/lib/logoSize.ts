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
 *
 * A compact logo that is a heavy, solid light shape (Peep Show's white eye:
 * box.weight ~0.5) looks bigger than a wordmark of the same area, so its
 * target area (and minimum width) shrinks with its weight: none at 0.3 or
 * less, 1.5x the excess above it, at most 40% (heavyFactor). Only compact
 * logos: the reduction fades out between a content aspect of 2 and 3, so
 * wide wordmarks are never touched.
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

/** How much of the target area a logo keeps for its weight (1 = all). Pure. */
export function heavyFactor(aspect: number, weight: number | undefined): number {
  if (!weight || weight <= 0.3) return 1;
  const compact = Math.min(1, Math.max(0, 3 - aspect));
  return 1 - compact * Math.min(0.4, 1.5 * (weight - 0.3));
}

export function logoLayout(
  aspectRatio: number,
  box: { x: number; y: number; w: number; h: number; weight?: number } | undefined,
  sizing: LogoSizing,
): LogoLayout {
  const b = box ?? { x: 0, y: 0, w: 1, h: 1 };
  const a = (aspectRatio * b.w) / b.h; // the content's width / height
  const f = heavyFactor(a, box?.weight);
  const s = f === 1 ? sizing : { ...sizing, area: sizing.area * f, minW: sizing.minW * f };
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
