/**
 * Lightweight String Art layout helpers (nail coordinates & sequence extraction).
 * Kept separate from `core/stringArt.js` so the main UI bundle never pulls in the
 * heavy greedy line-search solver when Web Workers are used.
 */

/**
 * Nail coordinates on a circle or on the edge of a square, clockwise from the top
 * (circle: top centre; square: top-left corner).
 * @param {'circle'|'square'} shape
 * @param {number} count
 * @param {number} size   width/height of the (square) coordinate space
 * @param {number} margin free space around the nails
 * @returns {{xs: Float32Array, ys: Float32Array}}
 */
export function nailPositions(shape, count, size, margin) {
  const n = Math.max(0, Math.floor(count));
  const xs = new Float32Array(n);
  const ys = new Float32Array(n);
  if (n === 0) return { xs, ys };
  const safeMargin = Math.min(Math.max(0, margin), size * 0.49);
  if (shape === 'square') {
    const side = Math.max(1e-3, size - 2 * safeMargin);
    for (let i = 0; i < n; i++) {
      const s = (i / n) * 4 * side;
      const edge = Math.min(3, Math.floor(s / side));
      const t = s - edge * side;
      if (edge === 0) { xs[i] = safeMargin + t; ys[i] = safeMargin; }
      else if (edge === 1) { xs[i] = safeMargin + side; ys[i] = safeMargin + t; }
      else if (edge === 2) { xs[i] = safeMargin + side - t; ys[i] = safeMargin + side; }
      else { xs[i] = safeMargin; ys[i] = safeMargin + side - t; }
    }
  } else {
    const r = Math.max(1e-3, size / 2 - safeMargin);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 - Math.PI / 2;
      xs[i] = size / 2 + Math.cos(a) * r;
      ys[i] = size / 2 + Math.sin(a) * r;
    }
  }
  return { xs, ys };
}

/**
 * For a square frame, return which side (0..3) nail `i` sits on, or -1 if it sits exactly
 * on a corner (corners are allowed to connect to adjacent sides).
 */
export function squareNailSide(i, count) {
  const pos = (i / count) * 4;
  const edge = Math.floor(pos);
  const frac = pos - edge;
  if (frac < 1e-6 || frac > 1 - 1e-6) return -1;
  return edge & 3;
}

/**
 * Per-thread nail sequences from the interleaved line list: [[0, 147, 32, ...], ...].
 * Each thread starts at the nail its first line leaves from.
 */
export function threadSequences(lineTriples, count, threadCount) {
  const seqs = Array.from({ length: threadCount }, () => []);
  for (let k = 0; k < count; k++) {
    const c = lineTriples[3 * k];
    const from = lineTriples[3 * k + 1];
    const to = lineTriples[3 * k + 2];
    if (seqs[c].length === 0) seqs[c].push(from);
    seqs[c].push(to);
  }
  return seqs;
}
