/**
 * Canny edge detection, written from scratch.
 *
 *   gray -> Gaussian blur -> Scharr/Sobel gradients -> interpolated NMS -> hysteresis
 *
 * Each step is exported separately so callers can report progress between steps
 * (see modes/sketch.js); `canny()` chains them for convenience and for tests.
 */
import { gaussianBlur } from './blur.js';
import { percentile } from './grayscale.js';

/**
 * 3x3 rotationally isotropic Scharr gradient operator (normalised to Sobel 3x3 scale,
 * so existing thresholds remain consistent) with clamped borders and fast interior loop.
 * Pass `{ needMag: false }` when only (gx, gy) are needed (e.g. Painter mode).
 * @returns {{gx: Float32Array, gy: Float32Array, mag: Float32Array|null}}
 */
export function sobel(gray, w, h, { needMag = true } = {}) {
  const n = w * h;
  const gx = new Float32Array(n);
  const gy = new Float32Array(n);
  const mag = needMag ? new Float32Array(n) : null;
  if (w <= 0 || h <= 0) return { gx, gy, mag };

  // Scharr weights [3, 10, 3] scaled by 0.25 -> [0.75, 2.5, 0.75] (sum = 4, matching Sobel).
  if (w >= 3 && h >= 3) {
    // Fast branchless interior pass
    for (let y = 1; y < h - 1; y++) {
      const rowU = (y - 1) * w;
      const rowC = y * w;
      const rowD = (y + 1) * w;
      for (let x = 1; x < w - 1; x++) {
        const a = gray[rowU + x - 1], b = gray[rowU + x], c = gray[rowU + x + 1];
        const d = gray[rowC + x - 1], f = gray[rowC + x + 1];
        const g = gray[rowD + x - 1], hh = gray[rowD + x], ii = gray[rowD + x + 1];
        const sx = 0.75 * (c + ii - a - g) + 2.5 * (f - d);
        const sy = 0.75 * (g + ii - a - c) + 2.5 * (hh - b);
        const idx = rowC + x;
        gx[idx] = sx;
        gy[idx] = sy;
        if (mag) mag[idx] = Math.sqrt(sx * sx + sy * sy);
      }
    }
  }

  // Border pixels (clamped edges)
  const borderPixel = (x, y) => {
    const rowU = (y > 0 ? y - 1 : 0) * w;
    const rowC = y * w;
    const rowD = (y < h - 1 ? y + 1 : h - 1) * w;
    const xl = x > 0 ? x - 1 : 0;
    const xr = x < w - 1 ? x + 1 : w - 1;
    const a = gray[rowU + xl], b = gray[rowU + x], c = gray[rowU + xr];
    const d = gray[rowC + xl], f = gray[rowC + xr];
    const g = gray[rowD + xl], hh = gray[rowD + x], ii = gray[rowD + xr];
    const sx = 0.75 * (c + ii - a - g) + 2.5 * (f - d);
    const sy = 0.75 * (g + ii - a - c) + 2.5 * (hh - b);
    const idx = rowC + x;
    gx[idx] = sx;
    gy[idx] = sy;
    if (mag) mag[idx] = Math.sqrt(sx * sx + sy * sy);
  };

  for (let x = 0; x < w; x++) {
    borderPixel(x, 0);
    if (h > 1) borderPixel(x, h - 1);
  }
  for (let y = 1; y < h - 1; y++) {
    borderPixel(0, y);
    if (w > 1) borderPixel(w - 1, y);
  }
  return { gx, gy, mag };
}

/**
 * Bilinearly interpolated non-maximum suppression along the exact gradient direction.
 * Eliminates 45-degree directional staircasing and produces cleaner 1px ridges on curves.
 */
export function nonMaxSuppression(gx, gy, mag, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const m = mag[i];
      if (m <= 0) continue;
      const vx = gx[i];
      const vy = gy[i];
      const ax = vx < 0 ? -vx : vx;
      const ay = vy < 0 ? -vy : vy;
      let m1;
      let m2;
      if (ax >= ay) {
        const t = ay / ax;
        const sy = (vx >= 0) === (vy >= 0) ? w : -w;
        m1 = mag[i + 1] * (1 - t) + mag[i + 1 + sy] * t;
        m2 = mag[i - 1] * (1 - t) + mag[i - 1 - sy] * t;
      } else {
        const t = ax / ay;
        const sx = (vx >= 0) === (vy >= 0) ? 1 : -1;
        m1 = mag[i + w] * (1 - t) + mag[i + w + sx] * t;
        m2 = mag[i - w] * (1 - t) + mag[i - w - sx] * t;
      }
      // ">=" on one side and ">" on the other keeps a single pixel along flat ridges
      if (m >= m1 && m > m2) out[i] = m;
    }
  }
  return out;
}

/**
 * Double-threshold hysteresis: strong pixels (>= high) seed an 8-connected flood
 * that keeps every connected weak pixel (>= low). Bounds-checked so non-zero border
 * pixels can never wrap horizontally across rows.
 * @returns {Uint8Array} 1 where an edge pixel survives
 */
export function hysteresis(nms, w, h, low, high) {
  const n = w * h;
  const edges = new Uint8Array(n);
  const stack = new Int32Array(n);
  const lowT = Math.max(low, 1e-6);
  for (let i = 0; i < n; i++) {
    if (edges[i] || nms[i] < high || nms[i] <= 0) continue;
    edges[i] = 1;
    let sp = 0;
    stack[sp++] = i;
    while (sp > 0) {
      const p = stack[--sp];
      const px = p % w;
      const py = (p - px) / w;
      const y0 = py > 0 ? py - 1 : 0;
      const y1 = py < h - 1 ? py + 1 : h - 1;
      const x0 = px > 0 ? px - 1 : 0;
      const x1 = px < w - 1 ? px + 1 : w - 1;
      for (let ny = y0; ny <= y1; ny++) {
        const row = ny * w;
        for (let nx = x0; nx <= x1; nx++) {
          const q = row + nx;
          if (!edges[q] && nms[q] >= lowT) {
            edges[q] = 1;
            stack[sp++] = q;
          }
        }
      }
    }
  }
  return edges;
}

/**
 * Map the user-facing "edge threshold" (0..1, higher = fewer edges) to hysteresis
 * thresholds. Uses the 99th percentile of magnitude (or 90th of non-zero NMS ridges
 * when `nms` is provided so sparse line art keeps crisp thresholds without flooding noise).
 */
export function cannyThresholds(mag, level, nms = null) {
  const pMag = percentile(mag, 0.99);
  const pNms = nms ? percentile(nms, 0.75, { nonZeroOnly: true }) * 0.5 : 0;
  const ref = Math.max(pMag, pNms, 120);
  const t = Math.pow(Math.min(1, Math.max(0, level)), 1.3);
  const high = ref * (0.06 + 0.62 * t);
  return { low: high * 0.4, high, ref };
}

/**
 * Convenience wrapper chaining all Canny stages.
 * @param {Float32Array} gray
 * @param {{sigma?: number, level?: number}} [opts] level = edge threshold 0..1
 */
export function canny(gray, w, h, { sigma = 1.4, level = 0.4 } = {}) {
  const blurred = gaussianBlur(gray, w, h, sigma);
  const { gx, gy, mag } = sobel(blurred, w, h);
  const nms = nonMaxSuppression(gx, gy, mag, w, h);
  const { low, high } = cannyThresholds(mag, level, nms);
  const edges = hysteresis(nms, w, h, low, high);
  return { edges, mag, nms, low, high };
}
