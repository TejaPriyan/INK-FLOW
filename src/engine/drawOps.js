/**
 * The Drawing model shared by every mode.
 *
 * A mode never draws anything itself. It returns a plain-data Drawing:
 *
 *   {
 *     width, height,            // drawing space in "design pixels" (long side ~1000-1600)
 *     background: { color, texture?, vignette?, vignetteColor? },
 *     cursor: { color, radius, kind?, hideAfter? } | null,
 *     overlay: { texture, strength, blend? } | null,
 *     styles: Style[],
 *     ops: Op[],                // sorted by t0
 *     duration,                 // ms at 1x speed
 *     meta                      // mode-specific extras (SVG export, nail lists, ...)
 *   }
 */

export function createDrawing({ width, height, background, cursor = null, meta = {} }) {
  return {
    width,
    height,
    background,
    cursor,
    overlay: null,
    styles: [],
    ops: [],
    penOps: [],
    duration: 0,
    meta,
  };
}

/** Register a style and return its index. */
export function addStyle(drawing, style) {
  drawing.styles.push(style);
  return drawing.styles.length - 1;
}

/**
 * Precompute what the renderer needs to draw a polyline partially: cumulative length at
 * every point. Geometry can be cached and shared by many ops (e.g. while only colours change).
 * @param {Float32Array} pts interleaved x,y
 * @returns {{pts: Float32Array, cum: Float32Array, len: number}}
 */
export function strokeGeometry(pts) {
  const n = pts.length >> 1;
  const cum = new Float32Array(n);
  let len = 0;
  for (let i = 1; i < n; i++) {
    const dx = pts[2 * i] - pts[2 * i - 2];
    const dy = pts[2 * i + 1] - pts[2 * i - 1];
    len += Math.sqrt(dx * dx + dy * dy);
    cum[i] = len;
  }
  return { pts, cum, len };
}

/** Append a stroke from ready-made geometry, drawn progressively from t0 to t1 (ms). */
export function addStrokeGeometry(drawing, geometry, style, t0, t1, primary = true) {
  const op = { type: 'stroke', t0, t1, style, pts: geometry.pts, cum: geometry.cum, len: geometry.len, primary };
  drawing.ops.push(op);
  return op;
}

/** Append a stroke that is drawn progressively from t0 to t1 (ms). */
export function addStroke(drawing, pts, style, t0, t1, primary = true) {
  return addStrokeGeometry(drawing, strokeGeometry(pts), style, t0, t1, primary);
}

/**
 * Build reusable zero-copy chunk geometries from one long polyline in a SINGLE pass
 * (avoids allocating a full throwaway `cum` array + copying every chunk via `.slice()`).
 * @returns {{chunks: Array<{pts: Float32Array, cum: Float32Array, len: number}>, totalLen: number}}
 */
export function buildPathChunks(pts, chunkPoints = 96) {
  const n = pts.length >> 1;
  if (n < 2) return { chunks: [], totalLen: 0 };
  const chunks = [];
  let start = 0;
  let totalLen = 0;
  while (start < n - 1) {
    const end = Math.min(n - 1, start + chunkPoints);
    const count = end - start + 1;
    const sub = pts.subarray(2 * start, 2 * end + 2);
    const cum = new Float32Array(count);
    let len = 0;
    for (let i = 1; i < count; i++) {
      const dx = sub[2 * i] - sub[2 * i - 2];
      const dy = sub[2 * i + 1] - sub[2 * i - 1];
      len += Math.sqrt(dx * dx + dy * dy);
      cum[i] = len;
    }
    chunks.push({ pts: sub, cum, len });
    totalLen += len;
    start = end;
  }
  return { chunks, totalLen };
}

/**
 * Append ONE long polyline as a run of short consecutive stroke ops that share their end
 * points (zero-copy subarrays, single-pass geometry).
 * @returns {number} number of ops added
 */
export function addChunkedPath(drawing, pts, style, t0, t1, chunkPoints = 96, prebuilt = null) {
  const built = prebuilt || buildPathChunks(pts, chunkPoints);
  const { chunks, totalLen } = built;
  if (chunks.length === 0) return 0;
  const total = totalLen || 1;
  const span = t1 - t0;
  let travelled = 0;
  for (let i = 0; i < chunks.length; i++) {
    const geometry = chunks[i];
    const a = t0 + (travelled / total) * span;
    travelled += geometry.len;
    const b = i === chunks.length - 1 ? t1 : t0 + (travelled / total) * span;
    addStrokeGeometry(drawing, geometry, style, a, b, true);
  }
  return chunks.length;
}

/** Sort ops by start time (stable), compute the duration and the pen path. */
export function finalizeDrawing(drawing) {
  const ops = drawing.ops;
  let sorted = true;
  let end = 0;
  for (let i = 0; i < ops.length; i++) {
    if (i > 0 && ops[i].t0 < ops[i - 1].t0) sorted = false;
    if (ops[i].t1 > end) end = ops[i].t1;
  }
  if (!sorted) ops.sort((a, b) => a.t0 - b.t0);
  drawing.duration = end;
  drawing.penOps = ops.filter((op) => op.type === 'stroke' && op.primary);
  return drawing;
}

/** Point at a given arc length along a stroke op. */
export function pointAtLength(op, length) {
  const { pts, cum } = op;
  const n = cum.length;
  if (n === 1 || length <= 0) return { x: pts[0], y: pts[1] };
  if (length >= cum[n - 1]) return { x: pts[2 * (n - 1)], y: pts[2 * (n - 1) + 1] };
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= length) lo = mid;
    else hi = mid - 1;
  }
  const seg = cum[lo + 1] - cum[lo];
  const f = seg > 0 ? (length - cum[lo]) / seg : 0;
  const x0 = pts[2 * lo];
  const y0 = pts[2 * lo + 1];
  return { x: x0 + f * (pts[2 * lo + 2] - x0), y: y0 + f * (pts[2 * lo + 3] - y0) };
}

const smoothstep = (f) => f * f * (3 - 2 * f);

/**
 * Where is the pen tip at time t?
 * @returns {{x: number, y: number, down: boolean} | null}
 */
export function penPosition(drawing, t) {
  const s = penState(drawing, t);
  return s ? { x: s.x, y: s.y, down: s.down } : null;
}

/**
 * Pen tip position PLUS live stroke style (`color`, `width`) for artist-tool cursors.
 * @returns {{x: number, y: number, down: boolean, color?: string, width?: number} | null}
 */
export function penState(drawing, t) {
  const pen = drawing.penOps;
  if (!pen || pen.length === 0) return null;
  const styleInfo = (op) => {
    const s = drawing.styles && drawing.styles[op.style];
    return s ? { color: s.color, width: s.width } : {};
  };
  if (t <= pen[0].t0) {
    const p = pointAtLength(pen[0], 0);
    return { x: p.x, y: p.y, down: false, ...styleInfo(pen[0]) };
  }
  let lo = 0;
  let hi = pen.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pen[mid].t0 <= t) lo = mid;
    else hi = mid - 1;
  }
  const op = pen[lo];
  if (t <= op.t1) {
    const span = op.t1 - op.t0;
    const f = span > 0 ? (t - op.t0) / span : 1;
    const p = pointAtLength(op, op.len * f);
    return { x: p.x, y: p.y, down: true, ...styleInfo(op) };
  }
  const end = pointAtLength(op, op.len);
  const next = pen[lo + 1];
  if (!next) return { x: end.x, y: end.y, down: false, ...styleInfo(op) };
  const start = pointAtLength(next, 0);
  const gap = next.t0 - op.t1;
  const f = gap > 0 ? smoothstep(Math.min(1, (t - op.t1) / gap)) : 1;
  return {
    x: end.x + (start.x - end.x) * f,
    y: end.y + (start.y - end.y) * f,
    down: false,
    ...styleInfo(f > 0.5 ? next : op),
  };
}
