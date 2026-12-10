/**
 * Tone mapping shared by the stippler and the string-art solver: turns "how much ink does
 * this pixel need" (0..1) into a better-separated 0..1 map.
 * Also hosts `buildDensity()` so modes can build density maps without importing the heavy
 * Lloyd stippler solver into the main bundle.
 */
import { percentile } from './grayscale.js';
import { gaussianBlur } from './blur.js';

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * @param {Float32Array} values 0..1 (modified in place and returned)
 * @param {{contrast?: number, local?: number, cut?: number, mask?: Uint8Array|null}} [options]
 *   contrast  0..100: gamma from 0.7 (flat) to 2.4 (punchy)
 *   local     0..3:   local-contrast boost, pushes pixels away from their blurred surroundings
 *   cut       values below this (after levels) become exactly 0
 *   mask      optional w*h mask (1 = active pixel) so auto-levels ignore masked-out borders
 */
export function enhance(values, w, h, { contrast = 50, local = 1, cut = 0.02, mask = null } = {}) {
  const n = w * h;
  if (local > 0) {
    const blurred = gaussianBlur(values, w, h, Math.max(3, 0.012 * Math.max(w, h)));
    // Softly cap the unsharp delta to prevent harsh white halo moats around dark silhouettes.
    for (let i = 0; i < n; i++) {
      if (mask && !mask[i]) {
        values[i] = 0;
        continue;
      }
      const delta = values[i] - blurred[i];
      const clampedDelta = delta > 0.35 ? 0.35 : delta < -0.35 ? -0.35 : delta;
      values[i] = clamp01(values[i] + local * clampedDelta);
    }
  } else if (mask) {
    for (let i = 0; i < n; i++) if (!mask[i]) values[i] = 0;
  }
  // Auto-levels on the 2nd..98th percentile (within active mask) so foggy photos keep structure.
  const lo = percentile(values, 0.02, { mask });
  const hi = percentile(values, 0.98, { mask });
  const stretch = hi - lo >= 0.08;
  const range = stretch ? hi - lo : 1;
  const base = stretch ? lo : 0;
  const gamma = lerp(0.7, 2.4, clamp01(contrast / 100));
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) {
      values[i] = 0;
      continue;
    }
    const t = clamp01((values[i] - base) / range);
    values[i] = t <= cut ? 0 : Math.pow((t - cut) / (1 - cut), gamma);
  }
  return values;
}

/**
 * Turn a grayscale image (0..255) into a dot-density map in 0..1.
 * @param {{tone?: 'dark'|'light', contrast?: number, local?: number}} [options]
 */
export function buildDensity(gray, w, h, { tone = 'dark', contrast = 50, local = 1 } = {}) {
  const n = w * h;
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = gray[i] / 255;
    d[i] = tone === 'light' ? v : 1 - v;
  }
  return enhance(d, w, h, { contrast, local });
}
