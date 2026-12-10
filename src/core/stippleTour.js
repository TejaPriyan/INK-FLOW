/**
 * The whole One-Line pipeline in one function, so a Web Worker (or, where workers are
 * unavailable, the main thread) can run it as a single job:
 *   density map -> weighted Lloyd stippling -> deterministic TSP path through the dots.
 */
import { mulberry32 } from './noise.js';
import { stipple, lloyd, makeSampler } from './stipple.js';
import { solveTSP } from './tsp.js';
import { stage } from './job.js';

/**
 * Synchronous entry point (ideal inside `tsp.worker.js` and unit tests).
 * @param {{density: Float32Array, width: number, height: number}} map
 * @param {{count: number, iterations?: number, seed?: number, K?: number}} options
 * @param {(fraction: number, label: string) => void} [onProgress]
 * @returns {{xy: Float32Array, order: Int32Array}}
 */
export function solveStippleTour({ density, width, height }, { count, iterations = 14, seed = 1, K = 16 }, onProgress = () => {}) {
  const rand = mulberry32(seed);
  onProgress(0, 'Placing dots');
  const xy = stipple(density, width, height, count, {
    iterations,
    rand,
    onProgress: (f) => onProgress(0.02 + 0.5 * f, 'Spreading dots evenly'),
  });
  const n = xy.length >> 1;
  if (n === 0) return { xy, order: new Int32Array(0) };

  const xs = new Float32Array(n);
  const ys = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = xy[2 * i];
    ys[i] = xy[2 * i + 1];
  }
  const { order } = solveTSP(xs, ys, {
    K,
    onProgress: (f, label) => onProgress(0.55 + 0.44 * f, label),
  });
  onProgress(1, 'Done');
  return { xy, order };
}

/**
 * Cooperative, cancellable version for main-thread fallback when Web Workers are unavailable.
 */
export async function solveStippleTourAsync({ density, width, height }, { count, iterations = 14, seed = 1, K = 16 }, ctx = {}) {
  const rand = mulberry32(seed);
  await stage(ctx, 0, 'Placing dots');
  const sampler = makeSampler(density, width, height, rand);
  if (!(sampler.total > 0) || count <= 0) return { xy: new Float32Array(0), order: new Int32Array(0) };
  const xy = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) sampler.sample(xy, 2 * i);

  for (let it = 0; it < iterations; it++) {
    await stage(ctx, 0.02 + 0.5 * (it / iterations), 'Spreading dots evenly');
    lloyd(xy, density, width, height, { iterations: 1, rand, sampler });
  }
  const n = xy.length >> 1;
  const xs = new Float32Array(n);
  const ys = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = xy[2 * i];
    ys[i] = xy[2 * i + 1];
  }
  await stage(ctx, 0.55, 'Untangling the route');
  const { order } = solveTSP(xs, ys, {
    K,
    onProgress: (f, label) => ctx.onProgress && ctx.onProgress(0.55 + 0.44 * f, label),
  });
  await stage(ctx, 1, 'Done');
  return { xy, order };
}
