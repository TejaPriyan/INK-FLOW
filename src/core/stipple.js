/**
 * Weighted stippling: dots whose density follows the image, spread evenly by
 * over-relaxed Lloyd relaxation on a density-weighted Voronoi diagram.
 *
 *   buildDensity      re-exported from tone.js
 *   makeSampler       draw random positions proportional to the density
 *   lloyd             move every dot toward its weighted Voronoi centroid (over-relaxed)
 *
 * Optimisations:
 *   - single CDF shared between initial placement and relaxation
 *   - hoisted CSR / candidate buffers across iterations (zero per-iteration GC)
 *   - O(1) fast path for blocks with a single candidate dot (precomputed block moments)
 *   - grid cell sized from active (non-zero) density area instead of blank background
 */
import { buildDensity } from './tone.js';
import { mulberry32 } from './noise.js';

export { buildDensity };

/**
 * Sampler that returns random pixel positions with probability proportional to density.
 * @returns {{total: number, sample: (out: Float32Array, offset: number) => void}}
 */
export function makeSampler(density, w, h, rand = mulberry32(1)) {
  const n = w * h;
  const cdf = new Float64Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const v = density[i];
    if (v > 0) total += v;
    cdf[i] = total;
  }
  return {
    total,
    sample(out, offset) {
      if (!(total > 0)) {
        out[offset] = w * 0.5;
        out[offset + 1] = h * 0.5;
        return;
      }
      const target = rand() * total;
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        // `cdf[mid] === 0` guards rand() === 0 so dots never land on leading zero-density pixels.
        if (cdf[mid] < target || cdf[mid] === 0) lo = mid + 1;
        else hi = mid;
      }
      out[offset] = (lo % w) + rand();
      out[offset + 1] = Math.floor(lo / w) + rand();
    },
  };
}

/**
 * One Lloyd iteration helper: assign every weighted pixel to its nearest dot and accumulate
 * per-dot sums of weight, weight*x and weight*y using hoisted scratch buffers.
 */
function accumulate(xy, n, density, w, h, cell, blocks, gw, gh, scratch) {
  const { sumW, sumX, sumY, start, cellOf, fill, items, cand } = scratch;
  const { hasWeight, blockW, blockX, blockY } = blocks;
  sumW.fill(0);
  sumX.fill(0);
  sumY.fill(0);
  start.fill(0);

  const cells = gw * gh;
  const invCell = 1 / cell;
  for (let i = 0; i < n; i++) {
    let cx = Math.floor(xy[2 * i] * invCell);
    let cy = Math.floor(xy[2 * i + 1] * invCell);
    if (cx < 0) cx = 0; else if (cx >= gw) cx = gw - 1;
    if (cy < 0) cy = 0; else if (cy >= gh) cy = gh - 1;
    const c = cy * gw + cx;
    cellOf[i] = c;
    start[c + 1]++;
  }
  for (let c = 0; c < cells; c++) start[c + 1] += start[c];
  for (let c = 0; c < cells; c++) fill[c] = start[c];
  for (let i = 0; i < n; i++) items[fill[cellOf[i]]++] = i;

  const maxRing = Math.max(gw, gh);

  for (let by = 0; by < gh; by++) {
    for (let bx = 0; bx < gw; bx++) {
      const bIdx = by * gw + bx;
      if (!hasWeight[bIdx]) continue;
      const x0 = bx * cell;
      const y0 = by * cell;
      const x1 = Math.min(w, x0 + cell);
      const y1 = Math.min(h, y0 + cell);
      const mx = (x0 + x1) * 0.5;
      const my = (y0 + y1) * 0.5;

      // Distance from the block centre to the nearest dot (squared distance early exit).
      let nearest = Infinity;
      for (let r = 0; r <= maxRing; r++) {
        const gy0 = Math.max(0, by - r);
        const gy1 = Math.min(gh - 1, by + r);
        for (let gy = gy0; gy <= gy1; gy++) {
          const edgeRow = gy === by - r || gy === by + r;
          const stride = edgeRow ? 1 : Math.max(1, 2 * r);
          for (let gx = bx - r; gx <= bx + r; gx += stride) {
            if (gx < 0 || gx >= gw) continue;
            const c = gy * gw + gx;
            for (let q = start[c]; q < start[c + 1]; q++) {
              const j = items[q];
              const dx = xy[2 * j] - mx;
              const dy = xy[2 * j + 1] - my;
              const d2 = dx * dx + dy * dy;
              if (d2 < nearest) nearest = d2;
            }
          }
        }
        const ringBound = r * cell;
        if (nearest <= ringBound * ringBound) break;
      }

      const radius = Math.sqrt(nearest) + 1.4143 * cell;
      const r2 = radius * radius;
      const cx0 = Math.max(0, Math.floor((mx - radius) * invCell));
      const cx1 = Math.min(gw - 1, Math.floor((mx + radius) * invCell));
      const cy0 = Math.max(0, Math.floor((my - radius) * invCell));
      const cy1 = Math.min(gh - 1, Math.floor((my + radius) * invCell));
      let cn = 0;
      for (let gy = cy0; gy <= cy1; gy++) {
        for (let gx = cx0; gx <= cx1; gx++) {
          const c = gy * gw + gx;
          for (let q = start[c]; q < start[c + 1]; q++) {
            const j = items[q];
            const dx = xy[2 * j] - mx;
            const dy = xy[2 * j + 1] - my;
            if (dx * dx + dy * dy <= r2) cand[cn++] = j;
          }
        }
      }
      if (cn === 0) continue;

      // O(1) fast path when a single dot dominates the entire block.
      if (cn === 1) {
        const only = cand[0];
        sumW[only] += blockW[bIdx];
        sumX[only] += blockX[bIdx];
        sumY[only] += blockY[bIdx];
        continue;
      }

      for (let y = y0; y < y1; y++) {
        const row = y * w;
        const py = y + 0.5;
        for (let x = x0; x < x1; x++) {
          const wgt = density[row + x];
          if (wgt <= 0) continue;
          const px = x + 0.5;
          let best = cand[0];
          let bestD = Infinity;
          for (let q = 0; q < cn; q++) {
            const j = cand[q];
            const dx = xy[2 * j] - px;
            const dy = xy[2 * j + 1] - py;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD) {
              bestD = d2;
              best = j;
            }
          }
          sumW[best] += wgt;
          sumX[best] += wgt * px;
          sumY[best] += wgt * py;
        }
      }
    }
  }
}

/**
 * Over-relaxed Lloyd relaxation: moves every dot to (or slightly past, during early
 * iterations) the density-weighted centroid of its Voronoi cell, converging 2-3x tighter
 * in the same iteration budget.
 * @param {Float32Array} xy interleaved dot positions (updated in place)
 * @param {Float32Array} density map from buildDensity()
 * @param {{iterations?: number, rand?: () => number, onProgress?: (f: number) => void, sampler?: ReturnType<typeof makeSampler>}} [options]
 */
export function lloyd(xy, density, w, h, { iterations = 12, rand = mulberry32(1), onProgress, sampler: sharedSampler = null } = {}) {
  const n = xy.length >> 1;
  if (n === 0 || iterations <= 0) return xy;

  let activePixels = 0;
  for (let i = 0; i < density.length; i++) if (density[i] > 0) activePixels++;
  if (activePixels === 0) return xy;

  // Size grid cells from the active (non-zero) area so small subjects on white backgrounds stay fast.
  const cell = Math.max(2, Math.round(Math.sqrt(activePixels / n) * 0.65));
  const gw = Math.ceil(w / cell);
  const gh = Math.ceil(h / cell);
  const cells = gw * gh;
  const hasWeight = new Uint8Array(cells);
  const blockW = new Float64Array(cells);
  const blockX = new Float64Array(cells);
  const blockY = new Float64Array(cells);
  for (let y = 0; y < h; y++) {
    const by = Math.floor(y / cell) * gw;
    const row = y * w;
    const py = y + 0.5;
    for (let x = 0; x < w; x++) {
      const wgt = density[row + x];
      if (wgt > 0) {
        const b = by + Math.floor(x / cell);
        hasWeight[b] = 1;
        blockW[b] += wgt;
        blockX[b] += wgt * (x + 0.5);
        blockY[b] += wgt * py;
      }
    }
  }
  const blocks = { hasWeight, blockW, blockX, blockY };
  const scratch = {
    sumW: new Float64Array(n),
    sumX: new Float64Array(n),
    sumY: new Float64Array(n),
    start: new Int32Array(cells + 1),
    cellOf: new Int32Array(n),
    fill: new Int32Array(cells),
    items: new Int32Array(n),
    cand: new Int32Array(n),
  };
  const sampler = sharedSampler || makeSampler(density, w, h, rand);
  const maxStep = Math.max(cell * 2.5, 4);

  for (let it = 0; it < iterations; it++) {
    accumulate(xy, n, density, w, h, cell, blocks, gw, gh, scratch);
    // Over-relax (omega = 1.45) on early/mid passes; finish with standard Lloyd (omega = 1) to settle smoothly.
    const omega = it < iterations - 2 ? 1.45 : 1.0;
    const allowReseed = it < iterations - 1;
    for (let i = 0; i < n; i++) {
      const sw = scratch.sumW[i];
      if (sw > 1e-9) {
        const cx = scratch.sumX[i] / sw;
        const cy = scratch.sumY[i] / sw;
        if (omega > 1) {
          const ox = xy[2 * i];
          const oy = xy[2 * i + 1];
          const nx = ox + (cx - ox) * omega;
          const ny = oy + (cy - oy) * omega;
          const step2 = (nx - ox) * (nx - ox) + (ny - oy) * (ny - oy);
          if (nx > 0.01 && nx < w - 0.01 && ny > 0.01 && ny < h - 0.01 && step2 <= maxStep * maxStep) {
            xy[2 * i] = nx;
            xy[2 * i + 1] = ny;
          } else {
            xy[2 * i] = cx;
            xy[2 * i + 1] = cy;
          }
        } else {
          xy[2 * i] = cx;
          xy[2 * i + 1] = cy;
        }
      } else if (allowReseed) {
        sampler.sample(xy, 2 * i);
      }
    }
    if (onProgress) onProgress((it + 1) / iterations);
  }
  for (let i = 0; i < n; i++) {
    xy[2 * i] = Math.min(w - 0.01, Math.max(0.01, xy[2 * i]));
    xy[2 * i + 1] = Math.min(h - 0.01, Math.max(0.01, xy[2 * i + 1]));
  }
  return xy;
}

/**
 * Place `count` dots following the density and relax them.
 * @returns {Float32Array} interleaved x,y (empty when the density map is blank)
 */
export function stipple(density, w, h, count, { iterations = 12, rand = mulberry32(1), onProgress } = {}) {
  const sampler = makeSampler(density, w, h, rand);
  if (!(sampler.total > 0) || count <= 0) return new Float32Array(0);
  const xy = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) sampler.sample(xy, 2 * i);
  return lloyd(xy, density, w, h, { iterations, rand, onProgress, sampler });
}
