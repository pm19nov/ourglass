/**
 * Photo glass: a soft accent colour taken from the photo on screen, for headings and labels.
 *
 * The display reads the photo's small blurred copy into a 16×16 canvas once per photo and passes the pixels here.
 * Colourful pixels count more than grey ones, so a sunset gives warm orange rather than the brown of its average.
 * The result is always a light pastel (readable on the dark glass); a grey photo gives null (keep the neutral accent).
 */

/** Below this weighted saturation the photo is treated as grey. */
const MIN_SATURATION = 0.12;

export function accentFromPixels(rgba: ArrayLike<number>): string | null {
  let x = 0;
  let y = 0;
  let weight = 0;
  let count = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const r = rgba[i]! / 255;
    const g = rgba[i + 1]! / 255;
    const b = rgba[i + 2]! / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    count++;
    // Near-black and near-white pixels say little about the photo's colour.
    if (max < 0.08 || chroma < 0.02) continue;
    let hue: number;
    if (max === r) hue = ((g - b) / chroma) % 6;
    else if (max === g) hue = (b - r) / chroma + 2;
    else hue = (r - g) / chroma + 4;
    const angle = (hue * Math.PI) / 3;
    // Hue is an angle: average it as a vector, weighted by how colourful the pixel is.
    x += Math.cos(angle) * chroma;
    y += Math.sin(angle) * chroma;
    weight += chroma;
  }
  if (count === 0 || weight / count < MIN_SATURATION) return null;
  const degrees = Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
  return `hsl(${degrees} 75% 80%)`;
}
