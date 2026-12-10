/**
 * Travelling salesman heuristics for thousands of points, in plain typed arrays.
 *
 *   buildNeighbors      K nearest neighbours of every point (uniform grid, supports any coords)
 *   nearestNeighborTour greedy start tour, checking neighbours first then compact tail scan
 *   TwoOpt              2-opt local search with cached neighbour distances & don't-look queue
 *   orOptPass           1-node relocation pass that removes remaining short zig-zags
 *   openPath            turn the closed tour into an open path by cutting its longest edge
 */

/** Counting-sort points into a uniform grid (CSR layout), handling arbitrary/negative coords. */
function buildGrid(xs, ys, n) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = xs[i], y = ys[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX)) minX = minY = maxX = maxY = 0;
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const cell = Math.max(1, Math.sqrt((spanX * spanY) / Math.max(1, n)) * 1.4);
  const invCell = 1 / cell;
  const gw = Math.floor((maxX - minX) * invCell) + 1;
  const gh = Math.floor((maxY - minY) * invCell) + 1;
  const start = new Int32Array(gw * gh + 1);
  const cellOf = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    let cx = Math.floor((xs[i] - minX) * invCell);
    let cy = Math.floor((ys[i] - minY) * invCell);
    if (cx < 0) cx = 0; else if (cx >= gw) cx = gw - 1;
    if (cy < 0) cy = 0; else if (cy >= gh) cy = gh - 1;
    const c = cy * gw + cx;
    cellOf[i] = c;
    start[c + 1]++;
  }
  for (let c = 0; c < gw * gh; c++) start[c + 1] += start[c];
  const fill = start.slice(0, gw * gh);
  const items = new Int32Array(n);
  for (let i = 0; i < n; i++) items[fill[cellOf[i]]++] = i;
  return { cell, invCell, minX, minY, gw, gh, start, items, cellOf };
}

/** Internal builder that can share an already-constructed grid and also return exact distances. */
function buildNeighborsInternal(xs, ys, K, g, outDists = null) {
  const n = xs.length;
  const k = Math.min(K, n - 1);
  const result = new Int32Array(n * K).fill(-1);
  if (k <= 0) return result;
  const bestD = new Float64Array(k);
  const bestI = new Int32Array(k);
  const maxR = Math.max(g.gw, g.gh);
  for (let i = 0; i < n; i++) {
    bestD.fill(Infinity);
    bestI.fill(-1);
    const xi = xs[i], yi = ys[i];
    const cx = Math.min(g.gw - 1, Math.max(0, Math.floor((xi - g.minX) * g.invCell)));
    const cy = Math.min(g.gh - 1, Math.max(0, Math.floor((yi - g.minY) * g.invCell)));
    for (let r = 0; r <= maxR; r++) {
      const y0 = cy - r;
      const y1 = cy + r;
      const gy0 = Math.max(0, y0);
      const gy1 = Math.min(g.gh - 1, y1);
      for (let gy = gy0; gy <= gy1; gy++) {
        const edgeRow = gy === y0 || gy === y1;
        const step = edgeRow ? 1 : Math.max(1, 2 * r);
        for (let gx = cx - r; gx <= cx + r; gx += step) {
          if (gx < 0 || gx >= g.gw) continue;
          const c = gy * g.gw + gx;
          for (let q = g.start[c]; q < g.start[c + 1]; q++) {
            const j = g.items[q];
            if (j === i) continue;
            const dx = xs[j] - xi;
            const dy = ys[j] - yi;
            const d = dx * dx + dy * dy;
            if (d < bestD[k - 1]) {
              let p = k - 1;
              while (p > 0 && bestD[p - 1] > d) {
                bestD[p] = bestD[p - 1];
                bestI[p] = bestI[p - 1];
                p--;
              }
              bestD[p] = d;
              bestI[p] = j;
            }
          }
        }
      }
      const bound = r * g.cell;
      if (bestI[k - 1] >= 0 && bestD[k - 1] <= bound * bound) break;
    }
    const base = i * K;
    for (let q = 0; q < k; q++) {
      result[base + q] = bestI[q];
      if (outDists) outDists[base + q] = Math.sqrt(bestD[q]);
    }
  }
  return result;
}

/**
 * K nearest neighbours of every point, sorted by distance.
 * @returns {Int32Array} n*K indices (-1 padding when fewer than K other points exist)
 */
export function buildNeighbors(xs, ys, K = 8) {
  const n = xs.length;
  if (n === 0 || K <= 0) return new Int32Array(n * Math.max(0, K)).fill(-1);
  const g = buildGrid(xs, ys, n);
  return buildNeighborsInternal(xs, ys, K, g);
}

/**
 * Greedy nearest-neighbour tour starting at `start`.
 * When `neighbors` + `K` + `grid` are supplied (from `solveTSP`), checks the sorted
 * neighbour list first (O(1) hit ~90% of steps) and switches to a compact remaining list
 * for the final 128 cities.
 */
export function nearestNeighborTour(xs, ys, start = 0, ctx = null) {
  const n = xs.length;
  const tour = new Int32Array(n);
  if (n === 0) return tour;
  const g = (ctx && ctx.grid) || buildGrid(xs, ys, n);
  const nb = ctx && ctx.neighbors;
  const K = (ctx && ctx.K) || 0;
  const visited = new Uint8Array(n);
  const live = new Int32Array(g.gw * g.gh);
  for (let c = 0; c < g.gw * g.gh; c++) live[c] = g.start[c + 1] - g.start[c];

  const take = (i) => {
    visited[i] = 1;
    live[g.cellOf[i]]--;
  };
  let cur = Math.min(n - 1, Math.max(0, start | 0));
  take(cur);
  tour[0] = cur;
  let remList = null;

  for (let step = 1; step < n; step++) {
    let best = -1;
    // Fast path 1: first unvisited entry in the sorted K-nearest list is guaranteed closest!
    if (nb && K > 0) {
      const base = cur * K;
      for (let q = 0; q < K; q++) {
        const j = nb[base + q];
        if (j < 0) break;
        if (!visited[j]) {
          best = j;
          break;
        }
      }
    }

    // Fast path 2: when few cities remain, scan the compact remaining list directly.
    if (best < 0 && n - step <= 128) {
      if (!remList) {
        remList = [];
        for (let i = 0; i < n; i++) if (!visited[i]) remList.push(i);
      }
      const x0 = xs[cur], y0 = ys[cur];
      let bestD = Infinity;
      for (let k = remList.length - 1; k >= 0; k--) {
        const j = remList[k];
        if (visited[j]) {
          remList[k] = remList[remList.length - 1];
          remList.pop();
          continue;
        }
        const dx = xs[j] - x0;
        const dy = ys[j] - y0;
        const d = dx * dx + dy * dy;
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      }
    }

    // General grid ring search
    if (best < 0) {
      const x0 = xs[cur], y0 = ys[cur];
      const cx = Math.min(g.gw - 1, Math.max(0, Math.floor((x0 - g.minX) * g.invCell)));
      const cy = Math.min(g.gh - 1, Math.max(0, Math.floor((y0 - g.minY) * g.invCell)));
      let bestD = Infinity;
      const maxR = Math.max(g.gw, g.gh);
      for (let r = 0; r <= maxR; r++) {
        const y0r = cy - r;
        const y1r = cy + r;
        const gy0 = Math.max(0, y0r);
        const gy1 = Math.min(g.gh - 1, y1r);
        for (let gy = gy0; gy <= gy1; gy++) {
          const edgeRow = gy === y0r || gy === y1r;
          const stride = edgeRow ? 1 : Math.max(1, 2 * r);
          for (let gx = cx - r; gx <= cx + r; gx += stride) {
            if (gx < 0 || gx >= g.gw) continue;
            const c = gy * g.gw + gx;
            if (live[c] === 0) continue;
            for (let q = g.start[c]; q < g.start[c + 1]; q++) {
              const j = g.items[q];
              if (visited[j]) continue;
              const dx = xs[j] - x0;
              const dy = ys[j] - y0;
              const d = dx * dx + dy * dy;
              if (d < bestD) {
                bestD = d;
                best = j;
              }
            }
          }
        }
        const bound = r * g.cell;
        if (best >= 0 && bestD <= bound * bound) break;
      }
    }

    // Safety fallback for NaN/degenerate coordinates
    if (best < 0) {
      for (let i = 0; i < n; i++) if (!visited[i]) { best = i; break; }
    }
    take(best);
    tour[step] = best;
    cur = best;
  }
  return tour;
}

/** Length of the closed tour. */
export function tourLength(xs, ys, tour) {
  const n = tour.length;
  let len = 0;
  for (let i = 0; i < n; i++) {
    const a = tour[i];
    const b = tour[(i + 1) % n];
    const dx = xs[a] - xs[b];
    const dy = ys[a] - ys[b];
    len += Math.sqrt(dx * dx + dy * dy);
  }
  return len;
}

/** 2-opt local search over neighbour lists, resumable in slices. */
export class TwoOpt {
  /**
   * @param {Float32Array} xs
   * @param {Float32Array} ys
   * @param {Int32Array} tour initial closed tour (modified in place)
   * @param {Int32Array} neighbors from buildNeighbors()
   * @param {number} K neighbours per city in `neighbors`
   * @param {Float32Array|null} [nbDist] optional precomputed distances to each neighbour
   */
  constructor(xs, ys, tour, neighbors, K, nbDist = null) {
    this.xs = xs;
    this.ys = ys;
    this.tour = tour;
    this.nb = neighbors;
    this.nbDist = nbDist;
    this.K = K;
    const n = tour.length;
    this.n = n;
    this.pos = new Int32Array(n);
    for (let i = 0; i < n; i++) this.pos[tour[i]] = i;
    this.queue = new Int32Array(n);
    this.inQueue = new Uint8Array(n).fill(1);
    this.head = 0;
    this.count = n;
    for (let i = 0; i < n; i++) this.queue[i] = tour[i];
    this.processed = 0;
    this.moves = 0;
    this.done = n < 4; // 4-city tours can have crossings and benefit from 2-opt
    this.peak = 0;
  }

  dist(a, b) {
    const dx = this.xs[a] - this.xs[b];
    const dy = this.ys[a] - this.ys[b];
    return Math.sqrt(dx * dx + dy * dy);
  }

  succ(c) {
    const p = this.pos[c] + 1;
    return this.tour[p === this.n ? 0 : p];
  }

  pred(c) {
    const p = this.pos[c] - 1;
    return this.tour[p < 0 ? this.n - 1 : p];
  }

  /** Reverse the tour positions i..j (inclusive, walking forward), or the complement if shorter. */
  reversePath(i, j) {
    const n = this.n;
    let len = j - i;
    if (len < 0) len += n;
    len += 1;
    if (len * 2 > n) {
      const ni = j + 1 === n ? 0 : j + 1;
      const nj = i === 0 ? n - 1 : i - 1;
      i = ni;
      j = nj;
      len = n - len;
    }
    const { tour, pos } = this;
    for (let s = len >> 1; s > 0; s--) {
      const ca = tour[i];
      const cb = tour[j];
      tour[i] = cb;
      pos[cb] = i;
      tour[j] = ca;
      pos[ca] = j;
      if (++i === n) i = 0;
      if (--j < 0) j = n - 1;
    }
  }

  push(c) {
    if (this.inQueue[c]) return;
    this.inQueue[c] = 1;
    let tail = this.head + this.count;
    if (tail >= this.n) tail -= this.n;
    this.queue[tail] = c;
    this.count++;
  }

  /** Try to find and apply one improving 2-opt move around city a. */
  improve(a) {
    const { nb, nbDist, K, xs, ys } = this;
    const ax = xs[a], ay = ys[a];
    const base = a * K;
    for (let dir = 0; dir < 2; dir++) {
      const b = dir === 0 ? this.succ(a) : this.pred(a);
      const bx = xs[b], by = ys[b];
      const dab = Math.sqrt((ax - bx) * (ax - bx) + (ay - by) * (ay - by));
      for (let k = 0; k < K; k++) {
        const c = nb[base + k];
        if (c < 0) break;
        const dac = nbDist ? nbDist[base + k] : Math.sqrt((ax - xs[c]) * (ax - xs[c]) + (ay - ys[c]) * (ay - ys[c]));
        if (dac >= dab) break; // neighbours are sorted: nothing closer remains
        const d = dir === 0 ? this.succ(c) : this.pred(c);
        if (c === b || d === a) continue;
        const dxcd = xs[c] - xs[d], dycd = ys[c] - ys[d];
        const dxbd = bx - xs[d], dybd = by - ys[d];
        const delta = dab + Math.sqrt(dxcd * dxcd + dycd * dycd) - dac - Math.sqrt(dxbd * dxbd + dybd * dybd);
        if (delta > 1e-6) {
          if (dir === 0) this.reversePath(this.pos[b], this.pos[c]);
          else this.reversePath(this.pos[a], this.pos[d]);
          this.moves++;
          this.push(a);
          this.push(b);
          this.push(c);
          this.push(d);
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Work for about `budgetMs` (or up to `maxSteps` queue pops when `maxSteps > 0`).
   * Returns true once no improving move is left.
   */
  run(budgetMs = 30, maxSteps = 0) {
    if (this.done) return true;
    const deadline = maxSteps > 0 ? Infinity : performance.now() + budgetMs;
    let steps = 0;
    while (this.count > 0) {
      const a = this.queue[this.head];
      this.head = this.head + 1 === this.n ? 0 : this.head + 1;
      this.count--;
      this.inQueue[a] = 0;
      while (this.improve(a)) { /* keep improving around a */ }
      this.processed++;
      steps++;
      if (maxSteps > 0 && steps >= maxSteps) return false;
      if (maxSteps <= 0 && (this.processed & 127) === 0 && performance.now() > deadline) return false;
    }
    this.done = true;
    return true;
  }

  /** Rough 0..1 progress (monotonic): how much of the initial queue has drained. */
  progress() {
    if (this.done) return 1;
    this.peak = Math.max(this.peak, 1 - this.count / this.n);
    return Math.min(0.98, this.peak);
  }
}

/**
 * Single-pass Or-opt (1-city relocation) over neighbour lists: lifts a single dot out of
 * a zig-zag and inserts it between two adjacent dots along a nearby edge.
 */
function orOptPass(solver) {
  const { xs, ys, tour, pos, nb, K, n } = solver;
  if (n < 5) return 0;
  const dist = (u, v) => {
    const dx = xs[u] - xs[v];
    const dy = ys[u] - ys[v];
    return Math.sqrt(dx * dx + dy * dy);
  };
  let moved = 0;
  for (let i = 0; i < n; i++) {
    const b = tour[i];
    const a = tour[i === 0 ? n - 1 : i - 1];
    const c = tour[i + 1 === n ? 0 : i + 1];
    const removeGain = dist(a, b) + dist(b, c) - dist(a, c);
    if (removeGain <= 1e-6) continue;
    const base = b * K;
    for (let k = 0; k < K; k++) {
      const u = nb[base + k];
      if (u < 0) break;
      if (u === a || u === c) continue;
      const pu = pos[u];
      const v = tour[pu + 1 === n ? 0 : pu + 1];
      if (v === b || v === a) continue;
      const insertCost = dist(u, b) + dist(b, v) - dist(u, v);
      if (removeGain - insertCost > 1e-5) {
        // Relocate b from position i to immediately after position pu.
        const pi = pos[b];
        if (pi < pu) {
          for (let p = pi; p < pu; p++) {
            const city = tour[p + 1];
            tour[p] = city;
            pos[city] = p;
          }
          tour[pu] = b;
          pos[b] = pu;
        } else {
          const target = pu + 1;
          for (let p = pi; p > target; p--) {
            const city = tour[p - 1];
            tour[p] = city;
            pos[city] = p;
          }
          tour[target] = b;
          pos[b] = target;
        }
        moved++;
        break;
      }
    }
  }
  return moved;
}

/**
 * Cut the closed tour at its longest edge, giving an open path that avoids the worst jump.
 * @returns {Int32Array} visiting order
 */
export function openPath(xs, ys, tour) {
  const n = tour.length;
  if (n < 3) return Int32Array.from(tour);
  let worst = 0;
  let worstLen = -1;
  for (let i = 0; i < n; i++) {
    const a = tour[i];
    const b = tour[(i + 1) % n];
    const dx = xs[a] - xs[b];
    const dy = ys[a] - ys[b];
    const len = dx * dx + dy * dy;
    if (len > worstLen) {
      worstLen = len;
      worst = i;
    }
  }
  const out = new Int32Array(n);
  for (let k = 0; k < n; k++) out[k] = tour[(worst + 1 + k) % n];
  return out;
}

/** Length of an open path. */
export function pathLength(xs, ys, order) {
  let len = 0;
  for (let i = 1; i < order.length; i++) {
    const dx = xs[order[i]] - xs[order[i - 1]];
    const dy = ys[order[i]] - ys[order[i - 1]];
    len += Math.sqrt(dx * dx + dy * dy);
  }
  return len;
}

/**
 * Full deterministic pipeline: single grid -> neighbours + dists -> neighbour-first NN ->
 * 2-opt (deterministic work budget) -> Or-opt polish -> open path.
 * @param {(fraction: number, label: string) => void} [onProgress]
 */
export function solveTSP(xs, ys, { K = 16, maxSteps = 0, onProgress } = {}) {
  const n = xs.length;
  if (n < 3) return { order: Int32Array.from({ length: n }, (_, i) => i), moves: 0 };
  if (onProgress) onProgress(0, 'Finding neighbours');
  const k = Math.min(K, n - 1);
  const grid = buildGrid(xs, ys, n);
  const nbDist = new Float32Array(n * K);
  const neighbors = buildNeighborsInternal(xs, ys, K, grid, nbDist);

  if (onProgress) onProgress(0.2, 'Planning a first route');
  const tour = nearestNeighborTour(xs, ys, 0, { grid, neighbors, K });

  if (onProgress) onProgress(0.35, 'Untangling the route');
  const solver = new TwoOpt(xs, ys, tour, neighbors, K, nbDist);
  // Deterministic step cap ensures identical inputs always yield the exact same tour on any CPU.
  const stepCap = maxSteps > 0 ? maxSteps : Math.max(20000, n * 16);
  const chunk = Math.max(512, Math.min(4096, Math.ceil(n / 6)));
  while (!solver.run(0, chunk)) {
    if (onProgress) onProgress(0.35 + 0.56 * solver.progress(), 'Untangling the route');
    if (solver.processed >= stepCap) break;
  }

  // Light Or-opt pass to clean up remaining short zig-zags
  if (n >= 5 && n <= 30000) {
    if (onProgress) onProgress(0.93, 'Polishing sharp bends');
    const relocations = orOptPass(solver);
    if (relocations > 0) {
      // Re-run a quick 2-opt cleanup around the relocated cities
      for (let i = 0; i < n; i++) solver.push(i);
      solver.done = false;
      solver.run(0, Math.max(2048, n * 2));
    }
  }

  if (onProgress) onProgress(0.97, 'Cutting the longest jump');
  return { order: openPath(xs, ys, solver.tour), moves: solver.moves, neighborsPerCity: k };
}
