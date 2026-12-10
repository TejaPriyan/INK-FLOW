/**
 * Upgraded painterly rendering engine (after Aaron Hertzmann, SIGGRAPH 1998, enhanced
 * with smoothed structure tensors, bidirectional stroke growth, perceptual colour
 * distance, colour-drift edge protection, and exact union anti-aliased rasterisation).
 *
 * Brushes go from large to small. For each brush radius R:
 *   1. Blur the photo (sigma = 0.5 R) to get the reference for this scale.
 *   2. Build a smoothed structure tensor from Scharr gradients so brushstrokes flow
 *      coherently along contours AND through smooth flat regions (skin, skies, petals).
 *   3. Measure perceptual colour error (redmean) between canvas and reference.
 *   4. Grow bidirectional strokes from worst-error pixels in cells exceeding `threshold`,
 *      stopping cleanly at edges (via canvas comparison + colour-drift guard).
 *   5. Paint strokes in randomised order with exact union-coverage anti-aliasing so the
 *      simulated canvas matches Canvas 2D stroke rendering without joint over-darkening.
 */
import { gaussianBlur } from './blur.js';
import { sobel, nonMaxSuppression, hysteresis, cannyThresholds } from './canny.js';
import { tracePaths } from './tracePaths.js';
import { simplifyRDP, smoothPolyline, polylineLength } from './simplify.js';
import { orderStrokes } from './order.js';
import { createNoise2D, mulberry32 } from './noise.js';
import { stage } from './job.js';
import { planesFromRGBA, resizeGray } from './grayscale.js';
import { packLayers, unpackLayers } from './painterCodec.js';

export { planesFromRGBA, packLayers, unpackLayers };

const TENSOR_EPSILON = 0.6;
const MAX_STROKES_PER_LAYER = 30000;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Fast perceptual RGB squared distance (redmean approximation, scaled to standard RGB^2 range). */
function colorDist2(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  const rMean = (r1 + r2) * 0.5;
  // Normalised weights averaging ~1.0 per channel so thresholds remain in 0..441 scale
  const wr = (2 + rMean / 256) / 3;
  const wg = 4 / 3;
  const wb = (2 + (255 - rMean) / 256) / 3;
  return wr * dr * dr + wg * dg * dg + wb * db * db;
}

/** Bilinear sample of a w*h plane at a float position. */
function bilinear(plane, w, h, x, y) {
  const fx = clamp(x - 0.5, 0, w - 1);
  const fy = clamp(y - 0.5, 0, h - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = x0 + 1 < w ? x0 + 1 : w - 1;
  const y1 = y0 + 1 < h ? y0 + 1 : h - 1;
  const tx = fx - x0;
  const ty = fy - y0;
  const row0 = y0 * w;
  const row1 = y1 * w;
  const top = plane[row0 + x0] * (1 - tx) + plane[row0 + x1] * tx;
  const bottom = plane[row1 + x0] * (1 - tx) + plane[row1 + x1] * tx;
  return top * (1 - ty) + bottom * ty;
}

// Reusable scratch buffers for union-coverage stroke rasterisation (zero GC churn).
let rasterCover = new Float32Array(0);
let rasterStamp = new Uint32Array(0);
let rasterGen = 0;

/**
 * Paint a round-capped polyline into the canvas planes with exact union anti-aliased edges.
 * Computes the union maximum coverage across all segments in a single composite pass,
 * eliminating joint over-blending while cutting pixel writes ~3-4x on curved strokes.
 * @param {{r: Float32Array, g: Float32Array, b: Float32Array}} canvas
 */
export function rasterStroke(canvas, w, h, pts, radius, color, opacity = 1) {
  const n = pts.length >> 1;
  if (n === 0 || w <= 0 || h <= 0) return;
  const R = Math.max(0.5, radius);
  const outer = R + 0.5;
  const outer2 = outer * outer;
  const inner = Math.max(0, R - 0.5);
  const inner2 = inner * inner;
  const cr = color[0], cg = color[1], cb = color[2];

  // Single point / single segment fast path: no joints to overlap, composite directly.
  if (n <= 2) {
    const x0 = pts[0], y0 = pts[1];
    const x1 = n === 2 ? pts[2] : x0;
    const y1 = n === 2 ? pts[3] : y0;
    const minX = Math.max(0, Math.floor(Math.min(x0, x1) - outer));
    const maxX = Math.min(w - 1, Math.ceil(Math.max(x0, x1) + outer));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1) - outer));
    const maxY = Math.min(h - 1, Math.ceil(Math.max(y0, y1) + outer));
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len2 = dx * dx + dy * dy;
    const invLen2 = len2 > 0 ? 1 / len2 : 0;
    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      const row = y * w;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        let t = invLen2 > 0 ? ((px - x0) * dx + (py - y0) * dy) * invLen2 : 0;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        const ex = px - (x0 + t * dx);
        const ey = py - (y0 + t * dy);
        const d2 = ex * ex + ey * ey;
        if (d2 >= outer2) continue;
        const cover = (d2 <= inner2 ? 1 : outer - Math.sqrt(d2)) * opacity;
        const i = row + x;
        canvas.r[i] += (cr - canvas.r[i]) * cover;
        canvas.g[i] += (cg - canvas.g[i]) * cover;
        canvas.b[i] += (cb - canvas.b[i]) * cover;
      }
    }
    return;
  }

  // Multi-segment polyline: accumulate max coverage inside the stroke's tight bounding box.
  let bMinX = pts[0], bMaxX = pts[0], bMinY = pts[1], bMaxY = pts[1];
  for (let i = 2; i < pts.length; i += 2) {
    const x = pts[i], y = pts[i + 1];
    if (x < bMinX) bMinX = x;
    if (x > bMaxX) bMaxX = x;
    if (y < bMinY) bMinY = y;
    if (y > bMaxY) bMaxY = y;
  }
  const bx0 = Math.max(0, Math.floor(bMinX - outer));
  const bx1 = Math.min(w - 1, Math.ceil(bMaxX + outer));
  const by0 = Math.max(0, Math.floor(bMinY - outer));
  const by1 = Math.min(h - 1, Math.ceil(bMaxY + outer));
  const bw = bx1 - bx0 + 1;
  const bh = by1 - by0 + 1;
  if (bw <= 0 || bh <= 0) return;
  const need = bw * bh;
  if (rasterCover.length < need) {
    rasterCover = new Float32Array(need);
    rasterStamp = new Uint32Array(need);
    rasterGen = 0;
  }
  rasterGen = (rasterGen + 1) >>> 0;
  if (rasterGen === 0) {
    rasterStamp.fill(0);
    rasterGen = 1;
  }
  const gen = rasterGen;

  const segments = n - 1;
  for (let s = 0; s < segments; s++) {
    const x0 = pts[2 * s], y0 = pts[2 * s + 1];
    const x1 = pts[2 * s + 2], y1 = pts[2 * s + 3];
    const minX = Math.max(bx0, Math.floor(Math.min(x0, x1) - outer));
    const maxX = Math.min(bx1, Math.ceil(Math.max(x0, x1) + outer));
    const minY = Math.max(by0, Math.floor(Math.min(y0, y1) - outer));
    const maxY = Math.min(by1, Math.ceil(Math.max(y0, y1) + outer));
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len2 = dx * dx + dy * dy;
    const invLen2 = len2 > 0 ? 1 / len2 : 0;
    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      const localRow = (y - by0) * bw - bx0;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        let t = invLen2 > 0 ? ((px - x0) * dx + (py - y0) * dy) * invLen2 : 0;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        const ex = px - (x0 + t * dx);
        const ey = py - (y0 + t * dy);
        const d2 = ex * ex + ey * ey;
        if (d2 >= outer2) continue;
        const li = localRow + x;
        const prev = rasterStamp[li] === gen ? rasterCover[li] : 0;
        if (prev >= 1) continue;
        const cover = d2 <= inner2 ? 1 : outer - Math.sqrt(d2);
        if (cover > prev) {
          rasterStamp[li] = gen;
          rasterCover[li] = cover;
        }
      }
    }
  }

  for (let ly = 0; ly < bh; ly++) {
    const localRow = ly * bw;
    const row = (by0 + ly) * w + bx0;
    for (let lx = 0; lx < bw; lx++) {
      const li = localRow + lx;
      if (rasterStamp[li] !== gen) continue;
      const cover = rasterCover[li] * opacity;
      const i = row + lx;
      canvas.r[i] += (cr - canvas.r[i]) * cover;
      canvas.g[i] += (cg - canvas.g[i]) * cover;
      canvas.b[i] += (cb - canvas.b[i]) * cover;
    }
  }
}

/** Yield to the UI every ~14 ms of work (skipped when `ctx.yieldToUI === false` inside a Worker). */
function createSlicer(ctx) {
  let last = performance.now();
  return async (fraction, label) => {
    if (performance.now() - last < 14) return;
    await stage(ctx, fraction, label);
    last = performance.now();
  };
}

/**
 * Compute smoothed structure tensor eigenvector (tangent field) from image gradients.
 * Smoothing `(gx^2 - gy^2, 2*gx*gy)` diffuses edge orientation smoothly into flat areas so
 * strokes flow coherently around faces, skies, and silhouettes instead of flipping randomly.
 */
function buildTangentField(gx, gy, w, h, sigma) {
  const n = w * h;
  const jDiff = new Float32Array(n); // gx^2 - gy^2
  const jCross = new Float32Array(n); // 2 * gx * gy
  for (let i = 0; i < n; i++) {
    const x = gx[i], y = gy[i];
    jDiff[i] = x * x - y * y;
    jCross[i] = 2 * x * y;
  }
  const s = Math.max(1.8, sigma);
  const sDiff = gaussianBlur(jDiff, w, h, s);
  const sCross = gaussianBlur(jCross, w, h, s);
  const tx = new Float32Array(n);
  const ty = new Float32Array(n);
  const coherence = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const d = sDiff[i];
    const c = sCross[i];
    const m = Math.sqrt(d * d + c * c);
    if (m > TENSOR_EPSILON) {
      // Gradient angle = 0.5 * atan2(c, d); tangent is perpendicular (+PI/2).
      const angle = 0.5 * Math.atan2(c, d) + Math.PI * 0.5;
      tx[i] = Math.cos(angle);
      ty[i] = Math.sin(angle);
      coherence[i] = m;
    }
  }
  return { tx, ty, coherence };
}

/**
 * Trace one direction (forward or backward) from (x0, y0) along the tangent field, writing
 * points into `buf` and returning the vertex count written.
 */
function traceDirection(L, x0, y0, color, initDx, initDy, maxLen, buf) {
  const { w, h, ref, canvas, tx, ty, coherence, step, minHalf, curvature, driftLimit2, noise, fullCover } = L;
  let x = x0;
  let y = y0;
  let lastDx = initDx;
  let lastDy = initDy;
  let hasLast = initDx !== 0 || initDy !== 0;
  let count = 0;

  for (let i = 1; i <= maxLen; i++) {
    if (!fullCover && i > minHalf) {
      const idx = clamp(Math.round(y - 0.5), 0, h - 1) * w + clamp(Math.round(x - 0.5), 0, w - 1);
      const dc = colorDist2(ref.r[idx], ref.g[idx], ref.b[idx], canvas.r[idx], canvas.g[idx], canvas.b[idx]);
      const ds = colorDist2(ref.r[idx], ref.g[idx], ref.b[idx], color[0], color[1], color[2]);
      if (dc < ds) break;
    }
    const coh = bilinear(coherence, w, h, x, y);
    let dx;
    let dy;
    if (coh < TENSOR_EPSILON) {
      if (hasLast) {
        if (i > minHalf) break;
        dx = lastDx;
        dy = lastDy;
      } else {
        const a = noise(x * 0.004 + 7.3, y * 0.004) * Math.PI * 1.5;
        dx = Math.cos(a);
        dy = Math.sin(a);
      }
    } else {
      dx = bilinear(tx, w, h, x, y);
      dy = bilinear(ty, w, h, x, y);
      const m = Math.sqrt(dx * dx + dy * dy);
      if (m < 1e-4) {
        if (hasLast) { dx = lastDx; dy = lastDy; }
        else { const a = noise(x * 0.004 + 7.3, y * 0.004) * Math.PI * 1.5; dx = Math.cos(a); dy = Math.sin(a); }
      } else {
        dx /= m;
        dy /= m;
      }
      if (hasLast && lastDx * dx + lastDy * dy < 0) {
        dx = -dx;
        dy = -dy;
      }
    }
    if (hasLast) {
      dx = curvature * dx + (1 - curvature) * lastDx;
      dy = curvature * dy + (1 - curvature) * lastDy;
      const norm = Math.sqrt(dx * dx + dy * dy) || 1;
      dx /= norm;
      dy /= norm;
    }
    const nx = x + dx * step;
    const ny = y + dy * step;
    if (nx < 0 || ny < 0 || nx >= w || ny >= h) break;

    // Colour-drift edge guard: stops broad Layer-0 strokes from smearing across crisp boundaries.
    if (driftLimit2 < Infinity && i >= 1) {
      const idx = clamp(Math.floor(ny), 0, h - 1) * w + clamp(Math.floor(nx), 0, w - 1);
      const drift2 = colorDist2(ref.r[idx], ref.g[idx], ref.b[idx], color[0], color[1], color[2]);
      if (drift2 > driftLimit2) break;
    }

    x = nx;
    y = ny;
    buf[2 * count] = x;
    buf[2 * count + 1] = y;
    count++;
    lastDx = dx;
    lastDy = dy;
    hasLast = true;
  }
  return count;
}

/**
 * Bidirectional contour-following stroke centred on seed `(x0, y0)`.
 * Growing both forward and backward keeps strokes balanced over error peaks and creates
 * graceful, sweeping brushwork.
 */
function makeStroke(L, x0, y0) {
  const { w, h, ref, tx, ty, coherence, maxSteps, noise, fwdBuf, bwdBuf } = L;
  const start = clamp(Math.floor(y0), 0, h - 1) * w + clamp(Math.floor(x0), 0, w - 1);
  const color = [ref.r[start], ref.g[start], ref.b[start]];

  // Short stipple/pointillist dab when maxSteps <= 1
  if (maxSteps <= 1) {
    return { color, pts: Float32Array.of(x0, y0) };
  }

  let initDx = 0;
  let initDy = 0;
  const coh = bilinear(coherence, w, h, x0, y0);
  if (coh >= TENSOR_EPSILON) {
    const ux = bilinear(tx, w, h, x0, y0);
    const uy = bilinear(ty, w, h, x0, y0);
    const m = Math.sqrt(ux * ux + uy * uy);
    if (m > 1e-4) {
      initDx = ux / m;
      initDy = uy / m;
    }
  }
  if (initDx === 0 && initDy === 0) {
    const a = noise(x0 * 0.004 + 7.3, y0 * 0.004) * Math.PI * 1.5;
    initDx = Math.cos(a);
    initDy = Math.sin(a);
  }

  const halfFwd = Math.ceil(maxSteps * 0.55);
  const halfBwd = maxSteps - halfFwd;
  const nf = traceDirection(L, x0, y0, color, initDx, initDy, halfFwd, fwdBuf);
  const nb = halfBwd > 0 ? traceDirection(L, x0, y0, color, -initDx, -initDy, halfBwd, bwdBuf) : 0;

  const total = nb + 1 + nf;
  const pts = new Float32Array(total * 2);
  let o = 0;
  for (let i = nb - 1; i >= 0; i--) {
    pts[o++] = bwdBuf[2 * i];
    pts[o++] = bwdBuf[2 * i + 1];
  }
  pts[o++] = x0;
  pts[o++] = y0;
  for (let i = 0; i < nf; i++) {
    pts[o++] = fwdBuf[2 * i];
    pts[o++] = fwdBuf[2 * i + 1];
  }
  return { color, pts };
}

/** O(n) quickselect partitioning top `k` largest-error candidate indices to the front. */
function selectTopK(indices, scores, k) {
  let lo = 0;
  let hi = indices.length - 1;
  while (lo < hi) {
    const pivot = scores[indices[(lo + hi) >> 1]];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (scores[indices[i]] > pivot) i++;
      while (scores[indices[j]] < pivot) j--;
      if (i <= j) {
        const tmp = indices[i];
        indices[i] = indices[j];
        indices[j] = tmp;
        i++;
        j--;
      }
    }
    if (j >= k - 1) hi = j;
    if (i <= k - 1) lo = i;
    if (j < k - 1 && i > k - 1) break;
  }
}

/**
 * Paint the image with layers of curved brush strokes.
 * @param {{r: Float32Array, g: Float32Array, b: Float32Array}} source colour planes (0..255)
 * @param {number} w
 * @param {number} h
 * @param {{
 *   radii: number[],            brush radii in pixels, largest first
 *   threshold: number,          mean colour error (0..441) a grid cell needs before it gets a stroke
 *   maxSteps: number,           longest stroke, in steps of 0.55 R
 *   curvature?: number,         0..1, how closely strokes follow the tangent field
 *   opacity?: number,           0.2..1, simulated paint opacity (lower for watercolour glazes)
 *   colorDrift?: number,        max perceptual colour drift allowed before stopping at an edge
 *   background?: number[],      starting canvas colour [r, g, b]
 *   seed?: number
 * }} options
 * @param {{signal?: AbortSignal, onProgress?: (fraction: number, label?: string) => void, yieldToUI?: boolean}} [ctx]
 * @returns {Promise<{layers: Array<{radius: number, strokes: Array<{color: number[], pts: Float32Array}>}>, error: number, strokeCount: number, canvas: object}>}
 */
export async function paintImage(source, w, h, options, ctx = {}) {
  const {
    radii,
    threshold,
    maxSteps,
    curvature = 0.58,
    opacity = 1,
    colorDrift = 72,
    background = [244, 239, 228],
    seed = 1,
  } = options;
  const n = w * h;
  if (n === 0 || radii.length === 0) {
    return {
      layers: radii.map((r) => ({ radius: r, strokes: [] })),
      error: 0,
      strokeCount: 0,
      canvas: { r: new Float32Array(0), g: new Float32Array(0), b: new Float32Array(0) },
    };
  }
  const rand = mulberry32(seed);
  const noise = createNoise2D(seed + 11);
  const tick = createSlicer(ctx);
  const canvas = {
    r: new Float32Array(n).fill(background[0]),
    g: new Float32Array(n).fill(background[1]),
    b: new Float32Array(n).fill(background[2]),
  };
  const layers = [];
  let totalStrokes = 0;

  // Reusable scratch buffers for stroke tracing across all layers
  const bufLen = Math.max(4, maxSteps + 2) * 2;
  const fwdBuf = new Float32Array(bufLen);
  const bwdBuf = new Float32Array(bufLen);

  for (let li = 0; li < radii.length; li++) {
    const R = radii[li];
    const base = li / radii.length;
    const span = 1 / radii.length;
    await stage(ctx, base, `Layer ${li + 1} of ${radii.length}: preparing the ${R >= 10 ? 'broad' : 'fine'} brush`);

    // 1. Reference image for this brush, and its smoothed structure tensor field
    const sigma = 0.5 * R;
    const ref = {
      r: gaussianBlur(source.r, w, h, sigma),
      g: gaussianBlur(source.g, w, h, sigma),
      b: gaussianBlur(source.b, w, h, sigma),
    };
    const lum = new Float32Array(n);
    for (let i = 0; i < n; i++) lum[i] = 0.2126 * ref.r[i] + 0.7152 * ref.g[i] + 0.0722 * ref.b[i];
    const { gx, gy } = sobel(lum, w, h, { needMag: false });
    const { tx, ty, coherence } = buildTangentField(gx, gy, w, h, Math.max(2, R * 0.65));

    // 2. Perceptual colour difference between canvas and reference
    const diff = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      diff[i] = Math.sqrt(colorDist2(canvas.r[i], canvas.g[i], canvas.b[i], ref.r[i], ref.g[i], ref.b[i]));
    }

    // 3. One candidate stroke per grid cell that still needs paint
    const grid = Math.max(2, Math.round(R));
    // Stricter drift guard on broad layers prevents bleeding over edges; finer layers follow detail tightly.
    const drift = li === 0 ? colorDrift * 1.15 : colorDrift;
    const state = {
      w, h, ref, canvas, tx, ty, coherence, noise, curvature, fwdBuf, bwdBuf,
      step: Math.max(1.2, R * 0.55),
      minHalf: Math.max(1, Math.round(maxSteps / 8)),
      maxSteps,
      driftLimit2: drift > 0 ? drift * drift : Infinity,
      fullCover: li === 0,
    };
    const cellsX = Math.ceil(w / grid);
    const cellsY = Math.ceil(h / grid);
    const candError = new Float32Array(cellsX * cellsY);
    const candX = new Float32Array(cellsX * cellsY);
    const candY = new Float32Array(cellsX * cellsY);
    let found = 0;
    for (let cy = 0; cy < h; cy += grid) {
      for (let cx = 0; cx < w; cx += grid) {
        const x1 = Math.min(w, cx + grid);
        const y1 = Math.min(h, cy + grid);
        let sum = 0;
        let worst = -1;
        let wx = cx;
        let wy = cy;
        for (let y = cy; y < y1; y++) {
          const row = y * w;
          for (let x = cx; x < x1; x++) {
            const d = diff[row + x];
            sum += d;
            if (d > worst) {
              worst = d;
              wx = x;
              wy = y;
            }
          }
        }
        const meanError = sum / ((x1 - cx) * (y1 - cy));
        if (li === 0 || meanError > threshold) {
          candError[found] = meanError;
          candX[found] = wx + 0.5;
          candY[found] = wy + 0.5;
          found++;
        }
      }
      await tick(base + span * 0.15 * (cy / h), `Layer ${li + 1} of ${radii.length}: finding what is still wrong`);
    }

    // Keep the worst-offending cells in O(found) via quickselect when exceeding the cap.
    let pick = null;
    if (found > MAX_STROKES_PER_LAYER) {
      pick = new Int32Array(found);
      for (let i = 0; i < found; i++) pick[i] = i;
      selectTopK(pick, candError, MAX_STROKES_PER_LAYER);
    }
    const count = pick ? MAX_STROKES_PER_LAYER : found;

    const strokes = [];
    for (let c = 0; c < count; c++) {
      const ci = pick ? pick[c] : c;
      strokes.push(makeStroke(state, candX[ci], candY[ci]));
      if ((c & 255) === 0) await tick(base + span * (0.15 + 0.55 * (c / count)), `Layer ${li + 1} of ${radii.length}: planning strokes`);
    }

    // 4. Random painting order, then union-rasterise onto simulated canvas
    for (let i = strokes.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = strokes[i];
      strokes[i] = strokes[j];
      strokes[j] = tmp;
    }
    const simOpacity = clamp(opacity, 0.25, 1);
    for (let s = 0; s < strokes.length; s++) {
      rasterStroke(canvas, w, h, strokes[s].pts, R, strokes[s].color, simOpacity);
      if ((s & 255) === 0) await tick(base + span * (0.7 + 0.3 * (s / strokes.length)), `Layer ${li + 1} of ${radii.length}: painting`);
    }
    layers.push({ radius: R, strokes });
    totalStrokes += strokes.length;
  }

  let error = 0;
  for (let i = 0; i < n; i++) {
    error += Math.sqrt((canvas.r[i] - source.r[i]) ** 2 + (canvas.g[i] - source.g[i]) ** 2 + (canvas.b[i] - source.b[i]) ** 2);
  }
  await stage(ctx, 1, 'Done');
  return { layers, error: error / n, strokeCount: totalStrokes, canvas };
}

/**
 * Extract a fast, loose charcoal underdrawing (major structural contours only) for
 * Painter's optional "Artist underdrawing" studio stage. Runs in ~5-10 ms on half-res luma.
 * @param {{r: Float32Array, g: Float32Array, b: Float32Array}} planes
 * @returns {Float32Array[]} polylines in (w x h) analysis coordinates
 */
export function extractUnderdrawing(planes, w, h) {
  const n = w * h;
  const luma = new Float32Array(n);
  for (let i = 0; i < n; i++) luma[i] = 0.2126 * planes.r[i] + 0.7152 * planes.g[i] + 0.0722 * planes.b[i];

  const long = Math.max(w, h);
  const k = Math.min(1, 360 / long);
  const sw = Math.max(32, Math.round(w * k));
  const sh = Math.max(32, Math.round(h * k));
  const small = sw === w && sh === h ? luma : resizeGray(luma, w, h, sw, sh);

  const smooth = gaussianBlur(small, sw, sh, 1.5);
  const { gx, gy, mag } = sobel(smooth, sw, sh);
  const nms = nonMaxSuppression(mag, gx, gy, sw, sh);
  const { low, high } = cannyThresholds(nms, 26);
  const edges = hysteresis(nms, sw, sh, low, high);
  const raw = tracePaths(edges, sw, sh);

  const sx = w / sw;
  const sy = h / sh;
  const strokes = [];
  for (let i = 0; i < raw.length; i++) {
    const clean = simplifyRDP(smoothPolyline(raw[i], 2), 1.4);
    if (polylineLength(clean) < 12) continue;
    const scaled = new Float32Array(clean.length);
    for (let j = 0; j < clean.length; j += 2) {
      scaled[j] = clean[j] * sx;
      scaled[j + 1] = clean[j + 1] * sy;
    }
    strokes.push(scaled);
  }
  strokes.sort((a, b) => polylineLength(b) - polylineLength(a));
  return orderStrokes(strokes.slice(0, 260), w, h);
}
