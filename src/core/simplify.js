/**
 * Polyline utilities. A polyline is a Float32Array of interleaved x,y values.
 */

/** Total length of a polyline. */
export function polylineLength(pts) {
  let len = 0;
  for (let i = 2; i < pts.length; i += 2) {
    const dx = pts[i] - pts[i - 2];
    const dy = pts[i + 1] - pts[i - 1];
    len += Math.sqrt(dx * dx + dy * dy);
  }
  return len;
}

/** True when the first and last points coincide. */
export function isClosed(pts) {
  const n = pts.length;
  return n >= 8 && Math.abs(pts[0] - pts[n - 2]) < 1e-3 && Math.abs(pts[1] - pts[n - 1]) < 1e-3;
}

/** Same polyline, walked backwards. */
export function reversePolyline(pts) {
  const n = pts.length >> 1;
  const out = new Float32Array(pts.length);
  for (let i = 0; i < n; i++) {
    out[2 * i] = pts[2 * (n - 1 - i)];
    out[2 * i + 1] = pts[2 * (n - 1 - i) + 1];
  }
  return out;
}

/**
 * Rotate a closed polyline so it starts and ends at vertex `startIdx`.
 * Non-closed polylines are returned unchanged.
 */
export function rotateClosedPolyline(pts, startIdx) {
  const n = pts.length >> 1;
  if (!isClosed(pts) || startIdx <= 0 || startIdx >= n - 1) return pts;
  const m = n - 1;
  const out = new Float32Array(pts.length);
  for (let k = 0; k < m; k++) {
    const i = (startIdx + k) % m;
    out[2 * k] = pts[2 * i];
    out[2 * k + 1] = pts[2 * i + 1];
  }
  out[2 * m] = out[0];
  out[2 * m + 1] = out[1];
  return out;
}

/**
 * Ramer-Douglas-Peucker simplification (iterative, so very long strokes cannot
 * overflow the call stack). Keeps every point farther than `epsilon` from the chord.
 * Closed loops are split at their farthest vertex from vertex 0 so loops never collapse
 * into degenerate zero-length pairs.
 */
export function simplifyRDP(pts, epsilon) {
  const n = pts.length >> 1;
  if (n <= 2 || epsilon <= 0) return pts;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const eps2 = epsilon * epsilon;
  const stack = [];
  if (isClosed(pts) && n >= 4) {
    // Split closed loops at the farthest point from the seam so the two halves simplify cleanly.
    const ax = pts[0], ay = pts[1];
    let far = 1;
    let farD = -1;
    for (let i = 1; i < n - 1; i++) {
      const dx = pts[2 * i] - ax;
      const dy = pts[2 * i + 1] - ay;
      const d2 = dx * dx + dy * dy;
      if (d2 > farD) {
        farD = d2;
        far = i;
      }
    }
    keep[far] = 1;
    stack.push(0, far, far, n - 1);
  } else {
    stack.push(0, n - 1);
  }
  while (stack.length) {
    const b = stack.pop();
    const a = stack.pop();
    const ax = pts[2 * a], ay = pts[2 * a + 1];
    const dx = pts[2 * b] - ax, dy = pts[2 * b + 1] - ay;
    const len2 = dx * dx + dy * dy;
    let maxD = 0;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const px = pts[2 * i] - ax;
      const py = pts[2 * i + 1] - ay;
      let d2;
      if (len2 === 0) {
        d2 = px * px + py * py;
      } else {
        let t = (px * dx + py * dy) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = px - t * dx;
        const ey = py - t * dy;
        d2 = ex * ex + ey * ey;
      }
      if (d2 > maxD) {
        maxD = d2;
        idx = i;
      }
    }
    if (idx > 0 && maxD > eps2) {
      keep[idx] = 1;
      stack.push(a, idx, idx, b);
    }
  }
  let count = 0;
  for (let i = 0; i < n; i++) count += keep[i];
  const out = new Float32Array(count * 2);
  for (let i = 0, o = 0; i < n; i++) {
    if (!keep[i]) continue;
    out[o++] = pts[2 * i];
    out[o++] = pts[2 * i + 1];
  }
  return out;
}

/**
 * Taubin smoothing (+lambda / -mu): removes pixel staircase noise without shrinking
 * closed loops (eyes, circles, letters) like naive Laplacian smoothing does.
 */
export function smoothPolyline(pts, passes = 1) {
  const n = pts.length >> 1;
  if (n < 3 || passes <= 0) return pts;
  const closed = isClosed(pts);
  let cur = Float32Array.from(pts);
  let next = new Float32Array(pts.length);
  const from = closed ? 0 : 1;
  const to = closed ? n - 1 : n - 1;
  const step = (w) => {
    next.set(cur);
    for (let i = from; i < to; i++) {
      const a = i === 0 ? n - 2 : i - 1;
      const c = i + 1;
      const avgX = 0.5 * (cur[2 * a] + cur[2 * c]);
      const avgY = 0.5 * (cur[2 * a + 1] + cur[2 * c + 1]);
      next[2 * i] = cur[2 * i] + w * (avgX - cur[2 * i]);
      next[2 * i + 1] = cur[2 * i + 1] + w * (avgY - cur[2 * i + 1]);
    }
    if (closed) {
      next[2 * (n - 1)] = next[0];
      next[2 * (n - 1) + 1] = next[1];
    }
    const swap = cur;
    cur = next;
    next = swap;
  };
  for (let pass = 0; pass < passes; pass++) {
    step(0.5);
    step(-0.53);
  }
  return cur;
}

/**
 * Re-sample a polyline at (nearly) constant spacing. The first and last points are always
 * kept (never collapsing short polylines to 1 point).
 */
export function resamplePolyline(pts, spacing) {
  const n = pts.length >> 1;
  if (n < 2 || spacing <= 0) return pts;
  const out = [pts[0], pts[1]];
  let carry = 0;
  let px = pts[0];
  let py = pts[1];
  for (let i = 1; i < n; i++) {
    const x = pts[2 * i];
    const y = pts[2 * i + 1];
    const dx = x - px;
    const dy = y - py;
    const seg = Math.sqrt(dx * dx + dy * dy);
    if (seg > 0) {
      let pos = spacing - carry;
      while (pos <= seg) {
        const t = pos / seg;
        out.push(px + dx * t, py + dy * t);
        pos += spacing;
      }
      carry = seg - (pos - spacing);
    }
    px = x;
    py = y;
  }
  const lx = pts[2 * (n - 1)];
  const ly = pts[2 * (n - 1) + 1];
  const m = out.length;
  if (m === 2 || Math.hypot(out[m - 2] - lx, out[m - 1] - ly) > spacing * 0.3) {
    out.push(lx, ly);
  } else {
    out[m - 2] = lx;
    out[m - 1] = ly;
  }
  return Float32Array.from(out);
}

/** Angle (radians) by which the path turns at b when walking a -> b -> c. */
function turnAngle(ax, ay, bx, by, cx, cy) {
  const ux = bx - ax, uy = by - ay;
  const vx = cx - bx, vy = cy - by;
  const lu = Math.sqrt(ux * ux + uy * uy);
  const lv = Math.sqrt(vx * vx + vy * vy);
  if (lu === 0 || lv === 0) return 0;
  const cos = (ux * vx + uy * vy) / (lu * lv);
  return Math.acos(cos > 1 ? 1 : cos < -1 ? -1 : cos);
}

/** Typed-array Chaikin corner cutting on an open polyline; both end points are preserved. */
export function chaikinOpen(pts, iterations = 1) {
  let cur = pts;
  for (let it = 0; it < iterations; it++) {
    const m = cur.length >> 1;
    if (m < 3) break;
    const out = new Float32Array((2 * m - 2) * 2);
    let o = 0;
    out[o++] = cur[0];
    out[o++] = cur[1];
    for (let i = 0; i < m - 1; i++) {
      const ax = cur[2 * i], ay = cur[2 * i + 1];
      const bx = cur[2 * i + 2], by = cur[2 * i + 3];
      if (i > 0) {
        out[o++] = 0.75 * ax + 0.25 * bx;
        out[o++] = 0.75 * ay + 0.25 * by;
      }
      if (i < m - 2) {
        out[o++] = 0.25 * ax + 0.75 * bx;
        out[o++] = 0.25 * ay + 0.75 * by;
      }
    }
    out[o++] = cur[2 * (m - 1)];
    out[o++] = cur[2 * (m - 1) + 1];
    cur = out;
  }
  return cur instanceof Float32Array ? cur : Float32Array.from(cur);
}

/** Typed-array Chaikin corner cutting on a closed loop (first point repeated at the end). */
function chaikinClosed(pts, iterations = 1) {
  let cur = pts;
  for (let it = 0; it < iterations; it++) {
    const m = cur.length >> 1;
    if (m < 4) break;
    const out = new Float32Array(((m - 1) * 2 + 1) * 2);
    let o = 0;
    for (let i = 0; i < m - 1; i++) {
      const ax = cur[2 * i], ay = cur[2 * i + 1];
      const bx = cur[2 * i + 2], by = cur[2 * i + 3];
      out[o++] = 0.75 * ax + 0.25 * bx;
      out[o++] = 0.75 * ay + 0.25 * by;
      out[o++] = 0.25 * ax + 0.75 * bx;
      out[o++] = 0.25 * ay + 0.75 * by;
    }
    out[o++] = out[0];
    out[o++] = out[1];
    cur = out;
  }
  return cur instanceof Float32Array ? cur : Float32Array.from(cur);
}

/**
 * Round gentle curves (Chaikin corner cutting) while keeping genuine sharp corners.
 * @param {Float32Array} pts
 * @param {number} [iterations]
 * @param {number} [cornerDeg] turns sharper than this stay as corners
 */
export function smoothKeepCorners(pts, iterations = 2, cornerDeg = 35) {
  const n = pts.length >> 1;
  if (n < 3 || iterations <= 0) return pts;
  const closed = isClosed(pts);
  const thr = (cornerDeg * Math.PI) / 180;
  const m = closed ? n - 1 : n;
  const corner = new Uint8Array(m);
  const from = closed ? 0 : 1;
  const to = closed ? m : m - 1;
  let hasCorner = false;
  for (let i = from; i < to; i++) {
    const a = closed ? (i + m - 1) % m : i - 1;
    const c = closed ? (i + 1) % m : i + 1;
    if (turnAngle(pts[2 * a], pts[2 * a + 1], pts[2 * i], pts[2 * i + 1], pts[2 * c], pts[2 * c + 1]) > thr) {
      corner[i] = 1;
      hasCorner = true;
    }
  }

  if (!hasCorner) {
    return closed ? chaikinClosed(pts, iterations) : chaikinOpen(pts, iterations);
  }

  let start = 0;
  if (closed) start = corner.indexOf(1);
  const count = closed ? m + 1 : m;
  const result = [];
  let run = [];
  for (let k = 0; k < count; k++) {
    const i = closed ? (start + k) % m : k;
    run.push(pts[2 * i], pts[2 * i + 1]);
    const atEnd = k === count - 1;
    if (atEnd || (k > 0 && corner[i])) {
      const smooth = chaikinOpen(run, iterations);
      for (let q = result.length ? 2 : 0; q < smooth.length; q++) result.push(smooth[q]);
      run = [pts[2 * i], pts[2 * i + 1]];
    }
  }
  return Float32Array.from(result);
}
