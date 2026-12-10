/**
 * Upgraded String Art solver:
 *   - Models multiplicative alpha compositing (`cur += (1 - cur) * opacity`) matching
 *     Canvas 2D `source-over` and physical thread occlusion (fixes shadow under-darkening).
 *   - Diagonal step weighting removes Bresenham's 1/sqrt(2) diagonal bias.
 *   - Per-thread cached best candidate gives an immediate 3x speedup on CMY/RGB palettes.
 *   - Incremental pixel stride eliminates `y * S + x` multiplications in the hot loop.
 *   - Skips collinear same-edge chords on square frames.
 *   - Supports incremental continuation (`resume`) when the user increases `lines`.
 */
import { nailPositions, squareNailSide, threadSequences } from './stringLayout.js';
import { stage } from './job.js';

export { nailPositions, threadSequences };

const lerp = (a, b, t) => a + (b - a) * t;

/**
 * Exact squared-error reduction for one multiplicative thread step along a Bresenham chord,
 * weighted by Euclidean step length per pixel so 45-degree diagonals have equal tonal weight
 * to axis-aligned lines:
 *   delta_i = (1 - cur_i) * opacity
 *   reduction_i = (target_i - cur_i)^2 - (target_i - cur_i - delta_i)^2
 *               = delta_i * (2 * (target_i - cur_i) - delta_i)
 *   score = (euclidLen / pixelCount) * sum_i reduction_i
 */
function lineScore(target, cur, S, x0, y0, x1, y1, opacity) {
  const dx = x1 > x0 ? x1 - x0 : x0 - x1;
  const dy = y1 > y0 ? y1 - y0 : y0 - y1;
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? S : -S;
  let err = dx - dy;
  let idx = y0 * S + x0;
  const endIdx = y1 * S + x1;
  let sum = 0;
  let count = 0;
  for (;;) {
    const c = cur[idx];
    const delta = (1 - c) * opacity;
    const rem = target[idx] - c;
    sum += delta * (2 * rem - delta);
    count++;
    if (idx === endIdx) break;
    const e2 = err << 1;
    if (e2 > -dy) { err -= dy; idx += sx; }
    if (e2 < dx) { err += dx; idx += sy; }
  }
  if (count === 0) return 0;
  // Normalize by pixel-to-Euclidean density (1.0 on axis, ~1.414 on 45-deg diagonals)
  const euclid = Math.sqrt(dx * dx + dy * dy) + 1;
  return sum * (euclid / count);
}

/** Apply one multiplicative thread chord onto `cur`. */
function lineApply(cur, S, x0, y0, x1, y1, opacity) {
  const dx = x1 > x0 ? x1 - x0 : x0 - x1;
  const dy = y1 > y0 ? y1 - y0 : y0 - y1;
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? S : -S;
  let err = dx - dy;
  let idx = y0 * S + x0;
  const endIdx = y1 * S + x1;
  for (;;) {
    const c = cur[idx];
    const next = c + (1 - c) * opacity;
    cur[idx] = next > 1 ? 1 : next;
    if (idx === endIdx) return;
    const e2 = err << 1;
    if (e2 > -dy) { err -= dy; idx += sx; }
    if (e2 < dx) { err += dx; idx += sy; }
  }
}

/** Find the best next nail for thread `c` from its current nail `a`. */
function bestForThread(target, cur, u, S, N, px, py, a, opacity, minGap, sides) {
  const ax = px[a];
  const ay = py[a];
  const rowU = a * N;
  const sideA = sides ? sides[a] : -1;
  let bestScore = 0;
  let bestNail = -1;
  for (let b = 0; b < N; b++) {
    if (b === a || u[rowU + b]) continue;
    let gap = a > b ? a - b : b - a;
    if (gap > N - gap) gap = N - gap;
    if (gap < minGap) continue;
    // On square frames, never waste thread tracing straight along the frame perimeter.
    if (sideA >= 0 && sides[b] === sideA) continue;
    const score = lineScore(target, cur, S, ax, ay, px[b], py[b], opacity);
    if (score > bestScore) {
      bestScore = score;
      bestNail = b;
    }
  }
  return { score: bestScore, nail: bestNail };
}

function initSolverState({ targets, size, nailsX, nailsY, shape: problemShape }, { lines, opacity, minGap = 3, shape = problemShape || 'circle', mutateTargets = false, resume = null }) {
  const S = size;
  const N = nailsX.length;
  const T = targets.length;
  const maxLines = Math.max(0, Math.floor(lines));
  const px = Int32Array.from(nailsX, (v) => Math.min(S - 1, Math.max(0, Math.round(v))));
  const py = Int32Array.from(nailsY, (v) => Math.min(S - 1, Math.max(0, Math.round(v))));
  const sides = shape === 'square' ? Int8Array.from({ length: N }, (_, i) => squareNailSide(i, N)) : null;

  const rs = resume ? (resume.state || resume) : null;
  const targetMaps = mutateTargets ? targets : targets.map((t) => Float32Array.from(t));
  const cur = rs && rs.cur ? rs.cur.map((c) => Float32Array.from(c)) : targets.map(() => new Float32Array(S * S));
  const used = rs && rs.used ? rs.used.map((u) => Uint8Array.from(u)) : targets.map(() => new Uint8Array(N * N));
  const current = rs && rs.current ? Int32Array.from(rs.current) : Int32Array.from({ length: T }, (_, c) => Math.floor((c * N) / Math.max(1, T)));

  const out = new Int32Array(maxLines * 3);
  let count = 0;
  if (resume && resume.lines && resume.count > 0) {
    const keep = Math.min(resume.count, maxLines);
    out.set(resume.lines.subarray(0, keep * 3), 0);
    count = keep;
  }

  // Per-thread cached best candidate: only the winning thread rescans on the next step (3x faster CMY/RGB).
  const cachedScore = new Float64Array(T);
  const cachedNail = new Int32Array(T).fill(-1);
  if (opacity > 0 && count < maxLines && N > 1) {
    for (let c = 0; c < T; c++) {
      const best = bestForThread(targetMaps[c], cur[c], used[c], S, N, px, py, current[c], opacity, minGap, sides);
      cachedScore[c] = best.score;
      cachedNail[c] = best.nail;
    }
  }

  return {
    S, N, T, maxLines, opacity, minGap, px, py, sides,
    targetMaps, cur, used, current, out, count, cachedScore, cachedNail,
    exhausted: false,
  };
}

function stepSolver(st) {
  const { T, N, S, px, py, sides, targetMaps, cur, used, current, out, opacity, minGap, cachedScore, cachedNail } = st;
  let bestScore = 0;
  let bestThread = -1;
  let bestNail = -1;
  for (let c = 0; c < T; c++) {
    if (cachedNail[c] >= 0 && cachedScore[c] > bestScore) {
      bestScore = cachedScore[c];
      bestThread = c;
      bestNail = cachedNail[c];
    }
  }
  if (bestThread < 0) {
    st.exhausted = true;
    return false;
  }
  const a = current[bestThread];
  lineApply(cur[bestThread], S, px[a], py[a], px[bestNail], py[bestNail], opacity);
  used[bestThread][a * N + bestNail] = 1;
  used[bestThread][bestNail * N + a] = 1;
  out[3 * st.count] = bestThread;
  out[3 * st.count + 1] = a;
  out[3 * st.count + 2] = bestNail;
  st.count++;
  current[bestThread] = bestNail;

  // Rescan ONLY the thread whose canvas changed (other threads are untouched!).
  const next = bestForThread(targetMaps[bestThread], cur[bestThread], used[bestThread], S, N, px, py, bestNail, opacity, minGap, sides);
  cachedScore[bestThread] = next.score;
  cachedNail[bestThread] = next.nail;
  return true;
}

/**
 * Synchronous String Art solver (used inside `string.worker.js` and unit tests).
 * @returns {{lines: Int32Array, count: number, exhausted: boolean, state?: object}}
 */
export function solveStringArt(problem, options, onProgress = () => {}) {
  const { lines, opacity, keepState = false } = options;
  if (!(lines > 0) || !(opacity > 0) || !problem.targets.length || problem.nailsX.length < 2) {
    onProgress(1, 'Done');
    return { lines: new Int32Array(0), count: 0, exhausted: true };
  }
  const st = initSolverState(problem, options);
  const startCount = st.count;
  const todo = Math.max(1, st.maxLines - startCount);

  onProgress(0, 'Winding the thread');
  while (st.count < st.maxLines) {
    if (!stepSolver(st)) break;
    const done = st.count - startCount;
    if (done % 40 === 0) onProgress(lerp(0, 0.98, done / todo), 'Winding the thread');
  }
  onProgress(1, 'Done');
  const result = {
    lines: st.out.slice(0, st.count * 3),
    count: st.count,
    exhausted: st.exhausted,
  };
  if (keepState) {
    result.state = {
      cur: st.cur,
      used: st.used,
      current: st.current,
      targets: st.targetMaps,
    };
  }
  return result;
}

/** Cooperative, cancellable version for main-thread fallback when Web Workers are unavailable. */
export async function solveStringArtAsync(problem, options, ctx = {}) {
  const { lines, opacity, keepState = false } = options;
  if (!(lines > 0) || !(opacity > 0) || !problem.targets.length || problem.nailsX.length < 2) {
    await stage(ctx, 1, 'Done');
    return { lines: new Int32Array(0), count: 0, exhausted: true };
  }
  const st = initSolverState(problem, options);
  const startCount = st.count;
  const todo = Math.max(1, st.maxLines - startCount);
  await stage(ctx, 0, 'Winding the thread');
  let lastYield = performance.now();
  while (st.count < st.maxLines) {
    if (!stepSolver(st)) break;
    const done = st.count - startCount;
    if ((done & 15) === 0 && performance.now() - lastYield >= 14) {
      await stage(ctx, lerp(0, 0.98, done / todo), 'Winding the thread');
      lastYield = performance.now();
    }
  }
  await stage(ctx, 1, 'Done');
  const result = {
    lines: st.out.slice(0, st.count * 3),
    count: st.count,
    exhausted: st.exhausted,
  };
  if (keepState) {
    result.state = {
      cur: st.cur,
      used: st.used,
      current: st.current,
      targets: st.targetMaps,
    };
  }
  return result;
}
