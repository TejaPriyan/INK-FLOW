/**
 * Edge pixels -> ordered polylines.
 *
 * Strategy:
 *   1. Remove redundant 2x2 L-elbow pixels (keeps 8-connectivity strictly intact while
 *      eliminating diagonal stair-step detours).
 *   2. Start walking from endpoints first (open strokes end to end), then from remaining
 *      pixels (closed loops, bridge segments, junction leftovers).
 *   3. Track a smoothed EMA tangent so angled strokes glide straight through crossings.
 *   4. Attach both ends of bridge strokes to neighbouring junctions (without hairpins).
 */

// 8-neighbourhood: the four axis-aligned neighbours first, then the diagonals.
const DX = [-1, 1, 0, 0, -1, 1, -1, 1];
const DY = [0, 0, -1, 1, -1, -1, 1, 1];
const UX = DX.map((dx, k) => dx / Math.hypot(dx, DY[k]));
const UY = DY.map((dy, k) => dy / Math.hypot(DX[k], dy));

/**
 * Remove redundant 2x2 corner-elbow pixels that sit strictly between two 8-adjacent
 * neighbours while having no other edge neighbours on the opposite side.
 * Preserves exact 8-connectivity and endpoints.
 */
function thinElbows(mask, W, w, h) {
  for (let y = 1; y <= h; y++) {
    const row = y * W;
    for (let x = 1; x <= w; x++) {
      const p = row + x;
      if (!mask[p]) continue;
      const n = mask[p - W], s = mask[p + W], l = mask[p - 1], r = mask[p + 1];
      const nw = mask[p - W - 1], ne = mask[p - W + 1], sw = mask[p + W - 1], se = mask[p + W + 1];
      const removable =
        (n && r && !s && !l && !sw) ||
        (r && s && !l && !n && !nw) ||
        (s && l && !n && !r && !ne) ||
        (l && n && !r && !s && !se);
      if (removable) mask[p] = 0;
    }
  }
}

/**
 * @param {Uint8Array} edges   w*h mask, non-zero = edge pixel (ideally 1px thin)
 * @param {number} w
 * @param {number} h
 * @param {{minPixels?: number}} [opts] drop paths shorter than this many pixels
 * @returns {Float32Array[]} polylines as interleaved x,y pixel-centre coordinates
 */
export function tracePaths(edges, w, h, { minPixels = 3 } = {}) {
  const W = w + 2; // one pixel of padding removes every bounds check below
  const H = h + 2;
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < h; y++) {
    const src = y * w;
    const dst = (y + 1) * W + 1;
    for (let x = 0; x < w; x++) if (edges[src + x]) mask[dst + x] = 1;
  }
  thinElbows(mask, W, w, h);

  const visited = new Uint8Array(W * H);
  const OFF = [-1, 1, -W, W, -W - 1, -W + 1, W - 1, W + 1];

  const degree = (p) => {
    let c = 0;
    for (let k = 0; k < 8; k++) c += mask[p + OFF[k]];
    return c;
  };

  /** Attach an endpoint `cur` to a nearby already-visited junction without hairpinning backwards. */
  const findJunction = (cur, prev, prev2, ux, uy, hasDir) => {
    let bestQ = -1;
    let bestScore = hasDir ? -0.35 : -Infinity; // reject backward U-turn hairpins
    for (let k = 0; k < 8; k++) {
      const q = cur + OFF[k];
      if (!mask[q] || !visited[q] || q === prev || q === prev2) continue;
      const score = (hasDir ? UX[k] * ux + UY[k] * uy : 0) + (k < 4 ? 0.015 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestQ = q;
      }
    }
    return bestQ;
  };

  /** Follow unvisited edge pixels starting next to `start`, pushing them onto `out`. */
  const walk = (start, out, initUx = 0, initUy = 0, initHasDir = false) => {
    let cur = start;
    let prev = start;
    let prev2 = -1;
    let ux = initUx;
    let uy = initUy;
    let hasDir = initHasDir;
    for (;;) {
      let best = -1;
      let bestScore = -Infinity;
      for (let k = 0; k < 8; k++) {
        const q = cur + OFF[k];
        if (!mask[q] || visited[q]) continue;
        let score = hasDir ? UX[k] * ux + UY[k] * uy : 0;
        if (k < 4) score += 0.015; // gentle tie-break towards axis-aligned steps
        if (score > bestScore) {
          bestScore = score;
          best = k;
        }
      }
      if (best < 0) break;
      const q = cur + OFF[best];
      visited[q] = 1;
      out.push(q);
      prev2 = prev;
      prev = cur;
      cur = q;
      if (hasDir) {
        // Exponential moving average tangent stays steady across angled crossings.
        const nx = ux * 0.65 + UX[best] * 0.35;
        const ny = uy * 0.65 + UY[best] * 0.35;
        const m = Math.hypot(nx, ny) || 1;
        ux = nx / m;
        uy = ny / m;
      } else {
        ux = UX[best];
        uy = UY[best];
        hasDir = true;
      }
    }
    // Dead end: attach to an already traced neighbour (closes loops, joins T/H bridges).
    if (out.length >= 1) {
      const q = findJunction(cur, prev, prev2, ux, uy, hasDir);
      if (q >= 0) out.push(q);
    }
  };

  const paths = [];
  const emit = (indices) => {
    if (indices.length < minPixels) return;
    const pts = new Float32Array(indices.length * 2);
    for (let i = 0; i < indices.length; i++) {
      const p = indices[i];
      pts[2 * i] = (p % W) - 1 + 0.5;
      pts[2 * i + 1] = Math.floor(p / W) - 1 + 0.5;
    }
    paths.push(pts);
  };

  // Pass 1: open strokes, started from their endpoints.
  for (let y = 1; y <= h; y++) {
    for (let x = 1; x <= w; x++) {
      const p = y * W + x;
      if (!mask[p] || visited[p] || degree(p) > 1) continue;
      visited[p] = 1;
      const rest = [];
      walk(p, rest);
      emit([p, ...rest]);
    }
  }

  // Pass 2: whatever remains (closed loops, bridge segments, tangled junctions).
  for (let y = 1; y <= h; y++) {
    for (let x = 1; x <= w; x++) {
      const p = y * W + x;
      if (!mask[p] || visited[p]) continue;
      visited[p] = 1;
      const forward = [];
      const backward = [];
      walk(p, forward);
      // Seed backward direction opposite the first forward step so bridge segments attach cleanly.
      let backUx = 0;
      let backUy = 0;
      let backHasDir = false;
      if (forward.length > 0) {
        const f0 = forward[0];
        const dx = (p % W) - (f0 % W);
        const dy = Math.floor(p / W) - Math.floor(f0 / W);
        const m = Math.hypot(dx, dy);
        if (m > 0) {
          backUx = dx / m;
          backUy = dy / m;
          backHasDir = true;
        }
      }
      walk(p, backward, backUx, backUy, backHasDir);
      // If `p` itself sat directly adjacent to an already-traced junction (H-bridge start)
      // and `forward` did not already close back onto `p`, attach `p` to that junction.
      const closedOntoStart = forward.length > 0 && forward[forward.length - 1] === p;
      if (!closedOntoStart && backward.length === 0 && forward.length > 0) {
        const q = findJunction(p, forward[0], forward[1] ?? -1, backUx, backUy, backHasDir);
        if (q >= 0 && q !== forward[forward.length - 1]) backward.push(q);
      }
      backward.reverse();
      emit([...backward, p, ...forward]);
    }
  }
  return paths;
}
