/**
 * The profile card's backdrop colours (pure; ./card.tsx draws them): which
 * of the posters' colours to use, and how to quieten each one so the card
 * stays dark and the text legible. Relative imports only (none), for
 * scripts/profile-preview-check.ts.
 */

export type Rgb = [number, number, number];

/** Saturation of a colour (0 grey … 1 pure). */
export function saturation([r, g, b]: Rgb): number {
  const max = Math.max(r, g, b);
  return max ? (max - Math.min(r, g, b)) / max : 0;
}

/** The colours a backdrop uses: greys dropped when anything has colour, in order. */
export function backdropColors(colors: Rgb[]): Rgb[] {
  const colourful = colors.filter((c) => saturation(c) >= 0.18);
  return colourful.length ? colourful : colors;
}

/** A colour quietened for the backdrop: its hue, saturation capped, brightness set. */
export function backdropTone([r, g, b]: Rgb, brightness = 0.5, maxSat = 0.7): string {
  const max = Math.max(r, g, b, 1);
  const min = Math.min(r, g, b);
  const sat = Math.min(((max - min) / max) * 1.5, maxSat);
  const scale = (c: number) => {
    // Rebuild the channel at the capped saturation and the target brightness.
    const rel = max === min ? 1 : (c - min) / (max - min);
    const v = brightness * 255;
    return Math.round(v * (1 - sat) + v * sat * rel);
  };
  return `rgb(${scale(r)},${scale(g)},${scale(b)})`;
}


/**
 * One tile's colour in an RGBA image (columns x0..x1, rows 0..h): the mean,
 * weighted toward saturated, bright pixels so a poster's colour wins over
 * its black borders and grey type.
 */
export function tileColor(data: Uint8Array, width: number, x0: number, x1: number, h: number): Rgb {
  let r = 0;
  let g = 0;
  let b = 0;
  let wsum = 0;
  for (let y = 0; y < h; y++) {
    for (let x = x0; x < x1; x++) {
      const o = (y * width + x) * 4;
      const pr = data[o];
      const pg = data[o + 1];
      const pb = data[o + 2];
      const max = Math.max(pr, pg, pb);
      const sat = max ? (max - Math.min(pr, pg, pb)) / max : 0;
      const w = 0.05 + sat * sat * (max / 255);
      r += pr * w;
      g += pg * w;
      b += pb * w;
      wsum += w;
    }
  }
  return wsum ? [r / wsum, g / wsum, b / wsum] : [0, 0, 0];
}
