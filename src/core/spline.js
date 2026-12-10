/**
 * Centripetal Catmull-Rom splines.
 *
 * A Catmull-Rom spline passes through every control point. The centripetal variant
 * (knot spacing = distance^0.5) never loops or overshoots, even when neighbouring points
 * are very unevenly spaced, which is exactly what a travelling-salesman path through
 * stipple dots looks like. Each segment is evaluated with the Barry-Goldman pyramid.
 */

/**
 * Smooth an open polyline through its points.
 * @param {Float32Array} points interleaved x,y control points
 * @param {{smoothness?: number, spacing?: number, alpha?: number}} [options]
 *   smoothness  0 = straight segments, 1 = full Catmull-Rom curve (values in between blend)
 *   spacing     approximate distance between output points (clamped >= 0.25)
 *   alpha       knot parametrisation: 0 uniform, 0.5 centripetal, 1 chordal
 * @returns {Float32Array} dense polyline (first and last control points are kept)
 */
export function catmullRom(points, { smoothness = 1, spacing = 2, alpha = 0.5 } = {}) {
  const n = points.length >> 1;
  if (n < 2) return Float32Array.from(points);
  const s = Math.min(1, Math.max(0, smoothness));
  const stepSpacing = spacing > 0 ? Math.max(0.25, spacing) : 2;
  const segCount = n - 1;

  // Precompute segment lengths once (avoids 3x redundant Math.hypot and lets us allocate exact Float32Array).
  const segLens = new Float32Array(segCount);
  const stepsArr = new Int32Array(segCount);
  let totalVerts = 1;
  for (let i = 0; i < segCount; i++) {
    const dx = points[2 * i + 2] - points[2 * i];
    const dy = points[2 * i + 3] - points[2 * i + 1];
    const len = Math.sqrt(dx * dx + dy * dy);
    segLens[i] = len;
    if (len < 1e-9) continue;
    const steps = s < 0.001 ? 1 : Math.max(1, Math.ceil(len / stepSpacing));
    stepsArr[i] = steps;
    totalVerts += steps;
  }

  const out = new Float32Array(totalVerts * 2);
  let o = 0;
  out[o++] = points[0];
  out[o++] = points[1];

  const knot = alpha === 0.5
    ? (d) => Math.sqrt(d > 1e-6 ? d : 1e-6)
    : alpha === 1
      ? (d) => (d > 1e-6 ? d : 1e-6)
      : (d) => Math.pow(d > 1e-6 ? d : 1e-6, alpha);

  // Precompute knot increments for all segments + reflected phantom end segments.
  const firstLen = segLens[0];
  const lastLen = segLens[segCount - 1];
  const knots = new Float32Array(segCount);
  for (let i = 0; i < segCount; i++) knots[i] = knot(segLens[i]);
  const knotStart = knot(firstLen);
  const knotEnd = knot(lastLen);

  for (let i = 0; i < segCount; i++) {
    const steps = stepsArr[i];
    if (steps === 0) continue;
    const x1 = points[2 * i], y1 = points[2 * i + 1];
    const x2 = points[2 * i + 2], y2 = points[2 * i + 3];
    if (s < 0.001 || steps === 1) {
      out[o++] = x2;
      out[o++] = y2;
      continue;
    }
    const x0 = i === 0 ? 2 * points[0] - points[2] : points[2 * i - 2];
    const y0 = i === 0 ? 2 * points[1] - points[3] : points[2 * i - 1];
    const x3 = i + 2 >= n ? 2 * points[2 * n - 2] - points[2 * n - 4] : points[2 * i + 4];
    const y3 = i + 2 >= n ? 2 * points[2 * n - 1] - points[2 * n - 3] : points[2 * i + 5];

    const dt01 = i === 0 ? knotStart : knots[i - 1];
    const dt12 = knots[i];
    const dt23 = i + 1 >= segCount ? knotEnd : knots[i + 1];
    const t1 = dt01;
    const t2 = t1 + dt12;
    const t3 = t2 + dt23;

    // Hoist reciprocals out of the inner k loop
    const inv01 = 1 / dt01;
    const inv12 = 1 / dt12;
    const inv23 = 1 / dt23;
    const inv02 = 1 / t2;
    const inv13 = 1 / (t3 - t1);
    const invSteps = 1 / steps;
    const dx01 = x1 - x0, dy01 = y1 - y0;
    const dx12 = x2 - x1, dy12 = y2 - y1;
    const dx23 = x3 - x2, dy23 = y3 - y2;

    for (let k = 1; k < steps; k++) {
      const f12 = k * invSteps;
      const t = t1 + dt12 * f12;
      const f01 = t * inv01;
      const f23 = (t - t2) * inv23;
      const a1x = x0 + dx01 * f01, a1y = y0 + dy01 * f01;
      const a2x = x1 + dx12 * f12, a2y = y1 + dy12 * f12;
      const a3x = x2 + dx23 * f23, a3y = y2 + dy23 * f23;
      const g02 = t * inv02;
      const g13 = (t - t1) * inv13;
      const b1x = a1x + (a2x - a1x) * g02, b1y = a1y + (a2y - a1y) * g02;
      const b2x = a2x + (a3x - a2x) * g13, b2y = a2y + (a3y - a2y) * g13;
      const cx = b1x + (b2x - b1x) * f12;
      const cy = b1y + (b2y - b1y) * f12;
      out[o++] = a2x + (cx - a2x) * s;
      out[o++] = a2y + (cy - a2y) * s;
    }
    out[o++] = x2;
    out[o++] = y2;
  }
  return o === out.length ? out : out.subarray(0, o);
}
