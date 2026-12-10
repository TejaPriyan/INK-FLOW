/**
 * Artist Portrait synthesis engine: turns any photograph into a multi-stage fine-art
 * pen/graphite portrait drawing with:
 *   1. Light structural guide contours (blocked in first like a real sketch artist)
 *   2. Crisp feature outlines & flowing hair/eyelash contours
 *   3. Adaptive 3-tier tonal hatching (Classic Cross-Hatch, Form-Following Contour Hatch,
 *      or Parallel Engraving) leaving highlights pure clean paper white
 *   4. Deep core-shadow dark accents drawn last for dramatic portrait focus
 *   5. Optional white chalk highlight strokes for toned kraft paper
 *
 * Pure typed-array math (zero DOM) — runs in `portrait.worker.js` or cooperatively on the main thread.
 */
import { stage } from './job.js';
import { gaussianBlur } from './blur.js';
import { percentile } from './grayscale.js';
import { sobel, nonMaxSuppression, hysteresis, cannyThresholds } from './canny.js';
import { tracePaths } from './tracePaths.js';
import { simplifyRDP, smoothPolyline, smoothKeepCorners, polylineLength } from './simplify.js';
import { orderStrokes } from './order.js';
import { createNoise2D, mulberry32 } from './noise.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;

/** Bilinear sample of a Float32Array image clamped to bounds. */
function sampleBilinear(field, w, h, x, y) {
  const cx = clamp(x, 0, w - 1.001);
  const cy = clamp(y, 0, h - 1.001);
  const x0 = cx | 0;
  const y0 = cy | 0;
  const fx = cx - x0;
  const fy = cy - y0;
  const r0 = y0 * w + x0;
  const r1 = r0 + w;
  const top = field[r0] + (field[r0 + 1] - field[r0]) * fx;
  const bot = field[r1] + (field[r1 + 1] - field[r1]) * fx;
  return top + (bot - top) * fy;
}

/**
 * Portrait luminance-to-darkness mapping:
 *   - Auto-levels gently between p2 and p98 so portraits always have rich blacks & crisp whites
 *   - Protects the brightest highlight band (stays 0.0 -> pure paper white!)
 *   - Returns `darkness` (0 = pure white paper, 1 = deepest shadow) and `highlight` mask
 */
function buildPortraitTones(gray, w, h, contrastAmt) {
  const n = w * h;
  const lo = percentile(gray, 0.02);
  const hi = percentile(gray, 0.985);
  const span = hi - lo;

  const darkness = new Float32Array(n);
  const highlight = new Float32Array(n);
  // Nearly blank image (very low dynamic range)
  if (span < 4 && lo > 235) return { darkness, highlight, blank: true };

  const invSpan = span > 1 ? 1 / span : 1 / 255;
  // Contrast 0..100 -> gamma 1.35 (airy/delicate) down to 0.72 (dramatic chiaroscuro)
  const cNorm = clamp(contrastAmt / 100, 0, 1);
  const gamma = lerp(1.38, 0.72, cNorm);
  // Paper-white highlight knee: pixels brighter than `whiteCut` stay completely unhatched
  const whiteCut = lerp(0.86, 0.76, cNorm);

  for (let i = 0; i < n; i++) {
    const normLum = clamp((gray[i] - lo) * invSpan, 0, 1);
    if (normLum >= whiteCut) {
      darkness[i] = 0;
      highlight[i] = clamp((normLum - whiteCut) / Math.max(0.05, 1 - whiteCut), 0, 1);
    } else {
      const d = clamp(1 - normLum / whiteCut, 0, 1);
      darkness[i] = Math.pow(d, gamma);
    }
  }
  return { darkness, highlight, blank: false };
}

/** Smoothed structure tensor giving dominant tangent direction (tx, ty) and coherence. */
function buildFlowField(gray, w, h) {
  const { gx, gy } = sobel(gray, w, h, { needMag: false });
  const n = w * h;
  const jxx = new Float32Array(n);
  const jxy = new Float32Array(n);
  const jyy = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = gx[i], y = gy[i];
    jxx[i] = x * x;
    jxy[i] = x * y;
    jyy[i] = y * y;
  }
  const sigma = Math.max(2.2, Math.min(w, h) * 0.006);
  const sxx = gaussianBlur(jxx, w, h, sigma);
  const sxy = gaussianBlur(jxy, w, h, sigma);
  const syy = gaussianBlur(jyy, w, h, sigma);

  const tx = new Float32Array(n);
  const ty = new Float32Array(n);
  const coh = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = sxx[i], b = sxy[i], c = syy[i];
    const diff = a - c;
    const disc = Math.sqrt(diff * diff + 4 * b * b);
    const trace = a + c;
    if (disc < 1e-5) {
      // Smooth fallback diagonal angle on flat zones
      tx[i] = 0.7071;
      ty[i] = -0.7071;
      coh[i] = 0;
    } else {
      const ang = 0.5 * Math.atan2(2 * b, diff) + Math.PI * 0.5;
      tx[i] = Math.cos(ang);
      ty[i] = Math.sin(ang);
      coh[i] = trace > 1e-5 ? disc / trace : 0;
    }
  }
  return { tx, ty, coh };
}

/** Average darkness along a polyline (used to sort delicate vs bold dark accent outlines). */
function strokeDarkness(pts, darkness, w, h) {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < pts.length; i += 2) {
    const x = clamp(Math.round(pts[i]), 0, w - 1);
    const y = clamp(Math.round(pts[i + 1]), 0, h - 1);
    sum += darkness[y * w + x];
    count++;
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Generate organic hand-drawn parallel hatch strokes at `angleRad` wherever `field >= thresh`.
 * Includes subtle wrist-curve bending, feathered length variation, and natural flick breaks
 * (just like real pen-and-ink cross-hatching rather than rigid computer scanlines).
 */
function generateParallelHatch(field, w, h, {
  angleRad,
  spacing,
  threshold,
  secondaryThreshold = 1.1,
  maxRun = 72,
  minLen = 6,
  curveAmp = 1.4,
  seed = 1,
}) {
  const rand = mulberry32(seed);
  const noise = createNoise2D(seed + 17);
  const dx = Math.cos(angleRad);
  const dy = Math.sin(angleRad);
  // Perpendicular stepping direction
  const nx = -dy;
  const ny = dx;

  const cx = w * 0.5;
  const cy = h * 0.5;
  const diag = Math.hypot(w, h) * 0.54;
  const halfStep = spacing * 0.5;
  const strokes = [];

  // Iterate at half-spacing: even lines are primary hatches, odd lines fill in darker cores!
  let lineIdx = 0;
  for (let perp = -diag; perp <= diag; perp += halfStep, lineIdx++) {
    const isSubLine = (lineIdx & 1) === 1;
    const lineThresh = isSubLine ? secondaryThreshold : threshold;
    if (lineThresh >= 1) continue;

    // Slight organic spacing wobble per line so parallel lines feel hand-guided
    const perpJitter = (rand() - 0.5) * spacing * 0.24;
    const pOff = perp + perpJitter;
    const ox = cx + nx * pOff;
    const oy = cy + ny * pOff;

    // Intersect ray (ox + t*dx, oy + t*dy) with bounding box [0, w-1] x [0, h-1]
    let tMin = -diag;
    let tMax = diag;
    if (Math.abs(dx) > 1e-6) {
      const tx0 = (1 - ox) / dx;
      const tx1 = (w - 2 - ox) / dx;
      tMin = Math.max(tMin, Math.min(tx0, tx1));
      tMax = Math.min(tMax, Math.max(tx0, tx1));
    } else if (ox < 1 || ox > w - 2) {
      continue;
    }
    if (Math.abs(dy) > 1e-6) {
      const ty0 = (1 - oy) / dy;
      const ty1 = (h - 2 - oy) / dy;
      tMin = Math.max(tMin, Math.min(ty0, ty1));
      tMax = Math.min(tMax, Math.max(ty0, ty1));
    } else if (oy < 1 || oy > h - 2) {
      continue;
    }
    if (tMax - tMin < minLen) continue;

    const step = 2.4;
    let inStroke = false;
    let segStart = 0;
    let runLimit = maxRun * (0.65 + rand() * 0.7);
    const buf = [];

    const flush = () => {
      if (buf.length >= 4) {
        // Check actual length
        const fx = buf[0], fy = buf[1];
        const lx = buf[buf.length - 2], ly = buf[buf.length - 1];
        if (Math.hypot(lx - fx, ly - fy) >= minLen) {
          // Slight natural wrist flick curvature across the segment
          const nPts = buf.length >> 1;
          const arch = (rand() - 0.5) * 2 * curveAmp;
          const pts = new Float32Array(buf.length);
          for (let k = 0; k < nPts; k++) {
            const u = nPts > 1 ? k / (nPts - 1) : 0;
            const bow = Math.sin(u * Math.PI) * arch;
            pts[2 * k] = clamp(buf[2 * k] + nx * bow, 0, w - 1);
            pts[2 * k + 1] = clamp(buf[2 * k + 1] + ny * bow, 0, h - 1);
          }
          strokes.push(pts);
        }
      }
      buf.length = 0;
      inStroke = false;
    };

    for (let t = tMin; t <= tMax; t += step) {
      const x = ox + dx * t;
      const y = oy + dy * t;
      const val = sampleBilinear(field, w, h, x, y);
      // Organic feathered threshold edge using low-frequency noise
      const feather = noise(x * 0.045, y * 0.045) * 0.045;
      const active = val >= lineThresh + feather;

      if (active) {
        if (!inStroke) {
          inStroke = true;
          segStart = t;
          runLimit = maxRun * (0.6 + rand() * 0.75);
        }
        const wobble = noise(x * 0.03 + lineIdx * 0.17, y * 0.03) * 0.9;
        buf.push(x + nx * wobble, y + ny * wobble);

        // Break very long continuous runs into overlapping natural artist wrist flicks
        if (t - segStart >= runLimit) {
          flush();
          // Step back slightly for natural overlapping hatch rhythm
          t -= Math.min(step * 1.5, 4);
        }
      } else if (inStroke) {
        flush();
      }
    }
    if (inStroke) flush();
  }
  return strokes;
}

/**
 * Form-following sculptural hatching: traces curved streamlines along (or perpendicular to)
 * the portrait's smoothed structure tensor so shading wraps organically around cheekbones,
 * brow, nose, and hair!
 */
function generateContourHatch(field, tx, ty, w, h, {
  spacing,
  threshold,
  perpendicular = false,
  maxSteps = 26,
  minLen = 7,
  seed = 1,
}) {
  const rand = mulberry32(seed);
  const stepLen = Math.max(2.2, spacing * 0.65);
  const occCell = Math.max(2, Math.floor(spacing * 0.78));
  const ow = Math.ceil(w / occCell);
  const oh = Math.ceil(h / occCell);
  const occ = new Uint8Array(ow * oh);

  const strokes = [];
  const seeds = [];
  const jitter = spacing * 0.42;
  for (let y = spacing * 0.5; y < h - 1; y += spacing) {
    for (let x = spacing * 0.5; x < w - 1; x += spacing) {
      const sx = clamp(x + (rand() - 0.5) * jitter, 1, w - 2);
      const sy = clamp(y + (rand() - 0.5) * jitter, 1, h - 2);
      if (sampleBilinear(field, w, h, sx, sy) >= threshold) {
        seeds.push([sx, sy, sampleBilinear(field, w, h, sx, sy)]);
      }
    }
  }
  // Seed darkest regions first so contour strokes wrap cleanly around core forms
  seeds.sort((a, b) => b[2] - a[2]);

  const isOccupied = (x, y) => {
    const cx = clamp((x / occCell) | 0, 0, ow - 1);
    const cy = clamp((y / occCell) | 0, 0, oh - 1);
    return occ[cy * ow + cx] !== 0;
  };
  const markOccupied = (x, y) => {
    const cx = clamp((x / occCell) | 0, 0, ow - 1);
    const cy = clamp((y / occCell) | 0, 0, oh - 1);
    occ[cy * ow + cx] = 1;
  };

  const traceDir = (sx, sy, sign) => {
    const out = [];
    let x = sx, y = sy;
    let prevDx = 0, prevDy = 0;
    const half = Math.ceil(maxSteps * 0.5);
    for (let s = 0; s < half; s++) {
      const ix = clamp(x | 0, 0, w - 1);
      const iy = clamp(y | 0, 0, h - 1);
      const idx = iy * w + ix;
      let vx = perpendicular ? -ty[idx] : tx[idx];
      let vy = perpendicular ? tx[idx] : ty[idx];
      if (s === 0) {
        vx *= sign;
        vy *= sign;
      } else if (vx * prevDx + vy * prevDy < 0) {
        vx = -vx;
        vy = -vy;
      }
      if (s > 0) {
        vx = prevDx * 0.35 + vx * 0.65;
        vy = prevDy * 0.35 + vy * 0.65;
        const m = Math.hypot(vx, vy) || 1;
        vx /= m;
        vy /= m;
      }
      const nx = x + vx * stepLen;
      const ny = y + vy * stepLen;
      if (nx < 1 || nx >= w - 1 || ny < 1 || ny >= h - 1) break;
      if (sampleBilinear(field, w, h, nx, ny) < threshold * 0.86) break;
      if (s >= 2 && isOccupied(nx, ny)) break;
      out.push(nx, ny);
      prevDx = vx;
      prevDy = vy;
      x = nx;
      y = ny;
    }
    return out;
  };

  for (let i = 0; i < seeds.length; i++) {
    const [sx, sy] = seeds[i];
    if (isOccupied(sx, sy)) continue;
    const fwd = traceDir(sx, sy, 1);
    const bwd = traceDir(sx, sy, -1);
    const nBwd = bwd.length >> 1;
    const nFwd = fwd.length >> 1;
    const total = nBwd + 1 + nFwd;
    if (total < 3) continue;

    const pts = new Float32Array(total * 2);
    let o = 0;
    for (let k = nBwd - 1; k >= 0; k--) {
      pts[o++] = bwd[2 * k];
      pts[o++] = bwd[2 * k + 1];
    }
    pts[o++] = sx;
    pts[o++] = sy;
    for (let k = 0; k < nFwd; k++) {
      pts[o++] = fwd[2 * k];
      pts[o++] = fwd[2 * k + 1];
    }
    if (polylineLength(pts) < minLen) continue;
    for (let k = 0; k < pts.length; k += 2) markOccupied(pts[k], pts[k + 1]);
    strokes.push(pts);
  }
  return strokes;
}

/**
 * Artist-style spatial ordering: groups hatch strokes into local face/region patches
 * (starting near the upper-centre face where portraitists work first) and orders strokes
 * smoothly inside each patch so watching playback feels deeply human!
 */
function orderArtistPatches(strokes, w, h, cols = 5, rows = 5) {
  if (strokes.length <= 2) return strokes;
  const buckets = Array.from({ length: cols * rows }, () => []);
  for (let i = 0; i < strokes.length; i++) {
    const pts = strokes[i];
    const mid = (pts.length >> 2) * 2;
    const bx = clamp(Math.floor((pts[mid] / w) * cols), 0, cols - 1);
    const by = clamp(Math.floor((pts[mid + 1] / h) * rows), 0, rows - 1);
    buckets[by * cols + bx].push(pts);
  }
  // Visit patches expanding outward from portrait centre-top (eyes/nose -> cheeks -> hair/neck)
  const focusX = (cols - 1) * 0.5;
  const focusY = (rows - 1) * 0.36;
  const patchOrder = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (buckets[idx].length > 0) {
        patchOrder.push({ idx, dist: Math.hypot(c - focusX, (r - focusY) * 1.15) });
      }
    }
  }
  patchOrder.sort((a, b) => a.dist - b.dist);

  const out = [];
  for (const { idx } of patchOrder) {
    const ordered = orderStrokes(buckets[idx], w, h);
    for (let i = 0; i < ordered.length; i++) out.push(ordered[i]);
  }
  return out;
}

/** Keep at most `maxCount` strokes, preferring longer strokes when capping extreme detail. */
function capStrokes(strokes, maxCount) {
  if (strokes.length <= maxCount) return strokes;
  return strokes
    .map((s) => ({ s, len: polylineLength(s) }))
    .sort((a, b) => b.len - a.len)
    .slice(0, maxCount)
    .map((e) => e.s);
}

/**
 * Main Portrait Artist analysis pipeline.
 * @param {Float32Array} gray grayscale image (0..255)
 * @param {number} w
 * @param {number} h
 * @param {{
 *   detail?: number,       // 0..100 contour richness
 *   shading?: number,      // 0..100 hatching density (0 = contours only, 100 = lush cross-hatching)
 *   contrast?: number,     // 0..100 tonal contrast & paper-white highlight crispness
 *   hatchStyle?: 'crosshatch'|'contour'|'parallel',
 *   seed?: number,
 * }} [options]
 * @param {object} [ctx]
 */
export async function analyzePortrait(gray, w, h, options = {}, ctx = {}) {
  const {
    detail = 60,
    shading = 68,
    contrast = 58,
    hatchStyle = 'crosshatch',
    seed = 7,
  } = options;

  await stage(ctx, 0.06, 'Studying light and shadow');
  const { darkness, highlight, blank } = buildPortraitTones(gray, w, h, contrast);
  if (blank) {
    await stage(ctx, 1, 'Done');
    return {
      width: w,
      height: h,
      lightContours: [],
      contours: [],
      hatch1: [],
      hatch2: [],
      hatch3: [],
      darkAccents: [],
      highlights: [],
    };
  }

  const smoothDark = gaussianBlur(darkness, w, h, Math.max(1.2, Math.min(w, h) * 0.0025));
  const dNorm = clamp(detail / 100, 0, 1);
  const sNorm = clamp(shading / 100, 0, 1);

  await stage(ctx, 0.18, 'Mapping facial contours');
  const smoothGray = gaussianBlur(gray, w, h, lerp(1.6, 0.95, dNorm));
  const { gx, gy, mag } = sobel(smoothGray, w, h);
  const nms = nonMaxSuppression(mag, gx, gy, w, h);
  const { low, high } = cannyThresholds(nms, lerp(26, 8, dNorm));
  const edges = hysteresis(nms, w, h, low, high);

  await stage(ctx, 0.34, 'Tracing structural lines');
  const rawContours = tracePaths(edges, w, h);
  const epsilon = lerp(1.15, 0.45, dNorm);
  const minContourLen = lerp(12, 4.5, dNorm);

  const lightContours = [];
  const contours = [];
  const darkAccents = [];
  for (let i = 0; i < rawContours.length; i++) {
    const clean = smoothKeepCorners(simplifyRDP(smoothPolyline(rawContours[i], 2), epsilon), 2, 38);
    const len = polylineLength(clean);
    if (len < minContourLen) continue;
    const avgD = strokeDarkness(clean, darkness, w, h);
    if (avgD >= 0.56 && len >= minContourLen * 1.15) {
      darkAccents.push(clean);
      contours.push(clean);
    } else if (avgD >= 0.24 || len >= minContourLen * 2.2) {
      contours.push(clean);
    } else {
      lightContours.push(clean);
    }
  }

  // Order structural contours artist-style (longest / central facial landmarks first)
  const orderedLight = orderStrokes(capStrokes(lightContours, 900), w, h);
  const orderedContours = orderStrokes(capStrokes(contours, 2400), w, h);
  const orderedAccents = orderStrokes(capStrokes(darkAccents, 1000), w, h);

  let hatch1 = [];
  let hatch2 = [];
  let hatch3 = [];

  if (sNorm > 0.02) {
    // Base hatch spacing relative to image size so 400px and 860px images look equally lush
    const unit = Math.max(w, h) / 600;
    const baseSpacing = lerp(9.5, 4.2, sNorm) * unit;
    const maxRun = Math.max(36, 78 * unit);

    if (hatchStyle === 'contour') {
      await stage(ctx, 0.50, 'Computing form flow');
      const { tx, ty } = buildFlowField(smoothGray, w, h);

      await stage(ctx, 0.62, 'Shading along contours');
      hatch1 = generateContourHatch(smoothDark, tx, ty, w, h, {
        spacing: baseSpacing * 1.05,
        threshold: 0.16,
        perpendicular: false,
        maxSteps: 28,
        minLen: 6 * unit,
        seed: seed + 1,
      });

      await stage(ctx, 0.74, 'Cross-shading shadow planes');
      hatch2 = generateContourHatch(smoothDark, tx, ty, w, h, {
        spacing: baseSpacing * 1.15,
        threshold: 0.39,
        perpendicular: true,
        maxSteps: 22,
        minLen: 5.5 * unit,
        seed: seed + 2,
      });

      await stage(ctx, 0.84, 'Deepening core shadows');
      hatch3 = generateParallelHatch(smoothDark, w, h, {
        angleRad: (-62 * Math.PI) / 180,
        spacing: baseSpacing * 1.05,
        threshold: 0.62,
        secondaryThreshold: 0.78,
        maxRun: maxRun * 0.75,
        minLen: 5 * unit,
        curveAmp: 1.1 * unit,
        seed: seed + 3,
      });
    } else if (hatchStyle === 'parallel') {
      await stage(ctx, 0.56, 'Engraving tonal lines');
      hatch1 = generateParallelHatch(smoothDark, w, h, {
        angleRad: (-42 * Math.PI) / 180,
        spacing: baseSpacing * 1.35,
        threshold: 0.16,
        secondaryThreshold: 0.32,
        maxRun,
        minLen: 6 * unit,
        curveAmp: 0.8 * unit,
        seed: seed + 1,
      });

      await stage(ctx, 0.72, 'Deepening engraving midtones');
      hatch2 = generateParallelHatch(smoothDark, w, h, {
        angleRad: (-42 * Math.PI) / 180,
        spacing: baseSpacing * 0.85,
        threshold: 0.44,
        secondaryThreshold: 0.62,
        maxRun: maxRun * 0.85,
        minLen: 5.5 * unit,
        curveAmp: 0.7 * unit,
        seed: seed + 2,
      });

      await stage(ctx, 0.84, 'Carving core shadows');
      hatch3 = generateParallelHatch(smoothDark, w, h, {
        angleRad: (-42 * Math.PI) / 180,
        spacing: baseSpacing * 0.62,
        threshold: 0.70,
        secondaryThreshold: 0.84,
        maxRun: maxRun * 0.7,
        minLen: 5 * unit,
        curveAmp: 0.5 * unit,
        seed: seed + 3,
      });
    } else {
      // Classic fountain-pen cross-hatching (-42 deg primary, +42 deg cross, -76 deg deep shadow)
      await stage(ctx, 0.54, 'Hatching light midtones');
      hatch1 = generateParallelHatch(smoothDark, w, h, {
        angleRad: (-42 * Math.PI) / 180,
        spacing: baseSpacing * 1.12,
        threshold: 0.16,
        secondaryThreshold: 0.34,
        maxRun,
        minLen: 6 * unit,
        curveAmp: 1.5 * unit,
        seed: seed + 1,
      });

      await stage(ctx, 0.68, 'Cross-hatching shadows');
      hatch2 = generateParallelHatch(smoothDark, w, h, {
        angleRad: (42 * Math.PI) / 180,
        spacing: baseSpacing * 1.18,
        threshold: 0.38,
        secondaryThreshold: 0.58,
        maxRun: maxRun * 0.85,
        minLen: 5.5 * unit,
        curveAmp: 1.4 * unit,
        seed: seed + 2,
      });

      await stage(ctx, 0.80, 'Weaving deep core shadows');
      hatch3 = generateParallelHatch(smoothDark, w, h, {
        angleRad: (-76 * Math.PI) / 180,
        spacing: baseSpacing * 1.05,
        threshold: 0.63,
        secondaryThreshold: 0.80,
        maxRun: maxRun * 0.7,
        minLen: 5 * unit,
        curveAmp: 1.1 * unit,
        seed: seed + 3,
      });
    }

    await stage(ctx, 0.89, 'Ordering artist shading');
    hatch1 = orderArtistPatches(capStrokes(hatch1, 2400), w, h);
    hatch2 = orderArtistPatches(capStrokes(hatch2, 2000), w, h);
    hatch3 = orderArtistPatches(capStrokes(hatch3, 1500), w, h);
  }

  // White chalk highlight strokes (used by Charcoal & Chalk on toned kraft paper)
  const unit = Math.max(w, h) / 600;
  const smoothHi = gaussianBlur(highlight, w, h, Math.max(1.2, unit * 1.5));
  const rawHighlights = generateParallelHatch(smoothHi, w, h, {
    angleRad: (-38 * Math.PI) / 180,
    spacing: 5.8 * unit,
    threshold: 0.34,
    secondaryThreshold: 0.68,
    maxRun: 48 * unit,
    minLen: 5 * unit,
    curveAmp: 1.1 * unit,
    seed: seed + 99,
  });
  const orderedHighlights = orderArtistPatches(capStrokes(rawHighlights, 700), w, h);

  await stage(ctx, 1, 'Done');
  return {
    width: w,
    height: h,
    lightContours: orderedLight,
    contours: orderedContours,
    hatch1,
    hatch2,
    hatch3,
    darkAccents: orderedAccents,
    highlights: orderedHighlights,
  };
}
